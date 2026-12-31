import { draft_source_format, draft_upgrade_message, DraftUpgradeError, new_draft_identity } from '@shared/content-draft'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { computed, ref, shallowRef, watch } from 'vue'
import { useApi } from './useApi'
import { TrpcApiError } from './useTrpcClient'

beforeEach(() => {
  setActivePinia(createPinia())
  vi.useFakeTimers()
  for (const [name, value] of Object.entries({ computed, ref, shallowRef, watch }))
    vi.stubGlobal(name, value)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function transport(content: object) {
  vi.stubGlobal('useTrpcClient', () => ({ client: { content }, call: <T>(request: Promise<T>) => request, upload: vi.fn() }))
  return useApi().content
}

it('localizes a disconnected draft request and preserves definite HTTP errors', async () => {
  const disconnected = new TrpcApiError('Failed to fetch')
  const removed = new TrpcApiError('云端草稿已删除', 404)
  const mutate = vi.fn().mockRejectedValueOnce(disconnected).mockRejectedValueOnce(removed)
  const content = transport({ getDraft: { mutate } })

  await expect(content.get_draft({ story_id: 7 })).rejects.toMatchObject({ message: '连接中断，已暂停编辑', cause: disconnected })
  await expect(content.get_draft({ story_id: 7 })).rejects.toBe(removed)
})

it('sends the same version on every story snapshot request and preserves empty and deleted drafts', async () => {
  const mutate = vi.fn().mockResolvedValue({ snapshot: { source: '' } })
  const content = transport({ createDraft: { mutate }, getDraft: { mutate }, acquireDraft: { mutate }, commandDraft: { mutate } })
  const id = 'a'.repeat(32)
  const lease = { page_id: id, token: 'c'.repeat(64), epoch: 1 }
  const acquire = { id, page_id: lease.page_id, token: lease.token, expected_epoch: 0 }
  const command = { id, lease, kind: 'sync', seq: 1, source: '' } as const
  await content.create_draft(id)
  await content.get_draft({ id })
  await content.acquire_draft(acquire)
  await expect(content.command_draft(command)).resolves.toEqual({ snapshot: { source: '' } })
  expect(mutate.mock.calls.map(([input]) => input)).toEqual(
    [{ request_id: id }, { id }, acquire, command].map(input => ({ ... input, source_format: draft_source_format })),
  )
  mutate.mockResolvedValueOnce({ snapshot: null })
  await expect(content.command_draft({ id, lease, kind: 'delete', seq: 2 })).resolves.toEqual({ snapshot: null })
})

it('versions every policy editor mutation and reports the same upgrade error as a story', async () => {
  const mutate = vi.fn().mockResolvedValue({})
  const read = { query: vi.fn() }
  const policies = {
    getVersion: read, list: read, item: read, overview: read, stats: read, cancelSchedule: { mutate: vi.fn() },
    editLease: { mutate }, saveDraft: { mutate }, discardDraft: { mutate }, preview: { mutate }, publish: { mutate },
  }
  vi.stubGlobal('useTrpcClient', () => ({ client: { admin: { policies } }, call: <T>(request: Promise<T>) => request }))
  const api = useApi().manage_policies
  const identity = new_draft_identity()
  const edit = { key: 'terms', ... identity }
  const base = { key: edit.key, revision: 1, base_id: null, draft_id: '3', lease: { ... identity, epoch: 1 } }
  const save = { ... base, source: '' }
  const publish = { ... base, publication_hash: 'a'.repeat(64), submission_id: crypto.randomUUID(), reason: '首版', mode: 'renew', effective_at: null } as const
  await api.editLease.mutate(edit)
  await api.saveDraft.mutate(save)
  await api.preview.mutate(save)
  await api.publish.mutate(publish)
  await api.discardDraft.mutate(base)
  expect(mutate.mock.calls.map(([input]) => input)).toEqual(
    [edit, save, save, publish, base].map(input => ({ ... input, source_format: draft_source_format })),
  )
  mutate.mockRejectedValue(new TrpcApiError(draft_upgrade_message, 400))
  await expect(api.saveDraft.mutate(save)).rejects.toBeInstanceOf(DraftUpgradeError)
  await expect(api.preview.mutate(save)).rejects.toBeInstanceOf(DraftUpgradeError)
  await expect(api.publish.mutate(publish)).rejects.toBeInstanceOf(DraftUpgradeError)
})

it('requires a refresh on an outdated snapshot or an editor version rejection', async () => {
  const mutate = vi.fn()
    .mockResolvedValueOnce({ snapshot: { markdown: 'old text' } })
    .mockRejectedValueOnce(new TrpcApiError(draft_upgrade_message, 400))
  const content = transport({ getDraft: { mutate } })
  await expect(content.get_draft({ story_id: 7 })).rejects.toBeInstanceOf(DraftUpgradeError)
  await expect(content.get_draft({ story_id: 7 })).rejects.toBeInstanceOf(DraftUpgradeError)
})
