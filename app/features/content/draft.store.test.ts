import type { ContentDraftSnapshot, DraftCommand, DraftResult } from '@shared/types/content-draft'
import type { ContentReferenceRewriteResult } from '@shared/types/content-reference'
import { replay_story_html_references } from '@shared/content-reference-replay'
import { settings } from '@shared/settings'
import { createPinia, getActivePinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, ref, shallowRef, watch } from 'vue'
import { app_update_work } from '../app-update/work'
import { useContentDraftStore } from './draft.store'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
function head(overrides: Partial<ContentDraftSnapshot> = {}): ContentDraftSnapshot {
  return { id: 'a'.repeat(32), story_id: 7, markdown: 'main', draft_revision: 1, namespace_revision: 0, title_revision: 0,
    published_main_revision: 1, unpublished_changes: false, lease_epoch: 0, occupied: false, owned: false, lease_remaining_ms: 23000,
    updated_at: '2026-10-30T00:00:00Z', channel: 'content_draft:opaque', ... overrides }
}
const stores: ReturnType<typeof useContentDraftStore>[] = []
async function fixture(overrides: Partial<ContentDraftSnapshot> = {}, apply_editor?: (before: string, result: ContentReferenceRewriteResult) => boolean) {
  let snapshot = head(overrides)
  const get = vi.fn(async () => ({ snapshot: { ... snapshot } }))
  const acquire = vi.fn(async (_input: { id: string, expected_epoch: number, page_id: string, token: string }) => {
    snapshot = { ... snapshot, owned: true, occupied: true, lease_epoch: 1 }
    return { snapshot: { ... snapshot } }
  })
  const command = vi.fn(async (input: DraftCommand): Promise<DraftResult> => {
    snapshot = { ... snapshot, ... (input.markdown === undefined ? {} : { markdown: input.markdown, draft_revision: snapshot.draft_revision + 1, unpublished_changes: true }),
      ... (input.kind === 'release' ? { owned: false, occupied: false } : {}), ... (input.kind === 'publish' ? { unpublished_changes: false } : {}) }
    return { snapshot: { ... snapshot }, receipt: { seq: input.seq, kind: input.kind, ok: true } }
  })
  const rewrite = vi.fn(async (_id: number, input: { markdown: string }): Promise<ContentReferenceRewriteResult> => ({ markdown: input.markdown, changes: [], diagnostics: [], namespace_revision: snapshot.namespace_revision, title_revision: snapshot.title_revision,
    base_namespace_revision: snapshot.namespace_revision, base_title_revision: snapshot.title_revision, baseline_unavailable: { namespace: false, title: false } }))
  const store = useContentDraftStore('a'.repeat(32))
  stores.push(store)
  const api = { get, acquire, command, rewrite }
  const owner = store.configure(api, () => true, apply_editor)
  store.set_cycle_trigger(async () => {})
  await store.open({ id: snapshot.id })
  store.set_visible(true)
  await store.cycle()
  return { store, api, owner, head: () => snapshot, change: (value: Partial<ContentDraftSnapshot>) => {
    snapshot = { ... snapshot, ... value }
  } }
}
beforeEach(() => {
  setActivePinia(createPinia())
  vi.useFakeTimers()
  for (const [name, value] of Object.entries({ ref, computed, watch, shallowRef })) {
    vi.stubGlobal(name, value)
  }
  vi.stubGlobal('localStorage', {
    getItem: vi.fn(() => {
      throw new Error('Must not read local drafts')
    }),
    setItem: vi.fn(() => {
      throw new Error('Must not persist drafts')
    }),
    removeItem: vi.fn(() => {
      throw new Error('User owns legacy cleanup')
    }),
  })
})
afterEach(() => {
  for (const store of stores.splice(0)) store.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('shared cloud draft session', () => {
  it('saves local text before a version refresh and stops if recovery text remains', async () => {
    const f = await fixture()
    const reload = vi.fn()
    const work = app_update_work(getActivePinia()!)
    f.store.markdown = 'save this draft before refreshing'
    await expect(work.refresh(1000, reload)).resolves.toBeUndefined()
    expect(f.store.cloud?.markdown).toBe('save this draft before refreshing')
    expect(reload).toHaveBeenCalledOnce()

    reload.mockClear()
    f.store.recovery = 'lost editing access with local text'
    await expect(work.refresh(1000, reload)).resolves.toContain('恢复区')
    expect(reload).not.toHaveBeenCalled()
  })

  describe('flush_changes', () => {
    it('joins an in-flight save and immediately sends the newest text without waiting for the throttle', async () => {
      const f = await fixture()
      const reply = deferred<DraftResult>()
      f.api.command.mockReturnValueOnce(reply.promise)
      f.store.markdown = 'older input'
      const older = f.store.cycle()
      const sent = f.api.command.mock.calls[0]![0]
      f.store.markdown = 'newest input'
      const flushing = f.store.flush_changes(new AbortController().signal)
      expect(f.api.command).toHaveBeenCalledOnce()
      f.change({ markdown: 'older input', draft_revision: 2, unpublished_changes: true })
      reply.resolve({ snapshot: f.head(), receipt: { kind: 'sync', seq: sent.seq, ok: true } })
      await older
      await flushing
      expect(f.api.command.mock.calls.map(([input]) => ({ kind: input.kind, seq: input.seq, markdown: input.markdown }))).toEqual([
        { kind: 'sync', seq: 1, markdown: 'older input' },
        { kind: 'sync', seq: 2, markdown: 'newest input' },
      ])
      expect(f.store.cloud?.markdown).toBe('newest input')
      expect(f.store.unconfirmed_changes).toBe(false)
    })

    it.each(['sent', 'sent plus newer input'])('stops an aborted flush after the old receipt while accepting its late acknowledgement (%s)', async (local) => {
      const f = await fixture()
      const reply = deferred<DraftResult>()
      f.api.command.mockReturnValueOnce(reply.promise)
      f.store.markdown = 'sent'
      const older = f.store.cycle()
      const sent = f.api.command.mock.calls[0]![0]
      f.store.markdown = local
      const controller = new AbortController()
      const flushing = f.store.flush_changes(controller.signal)
      controller.abort()
      f.change({ markdown: 'sent', draft_revision: 2, unpublished_changes: true })
      reply.resolve({ snapshot: f.head(), receipt: { kind: 'sync', seq: sent.seq, ok: true } })
      await older
      await flushing
      expect(f.api.command).toHaveBeenCalledOnce()
      expect(f.store.cloud?.markdown).toBe('sent')
      expect(f.store.markdown).toBe(local)
      expect(f.store.unconfirmed_changes).toBe(local !== 'sent')
      expect(f.store.can_write_now()).toBe(true)
    })

    it('preserves the lease during a flush and releases only after the page is hidden', async () => {
      const f = await fixture()
      const may_write = f.store.capture_write_permit()
      f.store.markdown = 'saved before leaving'
      await f.store.flush_changes(new AbortController().signal)
      expect(f.api.command.mock.calls.map(([input]) => input.kind)).toEqual(['sync'])
      expect(f.store.unconfirmed_changes).toBe(false)
      expect(f.store.cloud?.owned).toBe(true)
      expect(f.store.can_write_now()).toBe(true)
      expect(may_write()).toBe(true)
      f.store.set_visible(false)
      await f.store.cycle()
      expect(f.api.command.mock.calls.map(([input]) => input.kind)).toEqual(['sync', 'release'])
      expect(f.api.command.mock.calls[1]![0].lease).toEqual(f.api.command.mock.calls[0]![0].lease)
      expect(f.store.cloud?.owned).toBe(false)
      expect(f.store.recovery).toBe('')
    })

    it('stops at a required reference review without confirming or resubmitting the blocked text', async () => {
      const f = await fixture()
      f.store.markdown = 'needs reference review'
      f.api.command.mockResolvedValueOnce({ snapshot: f.head(), receipt: { kind: 'sync', seq: 1, ok: false,
        error: 'reference_review_required', review_token: 'e'.repeat(64) } })
      await f.store.flush_changes(new AbortController().signal)
      expect(f.store.review).toEqual({ text: 'needs reference review', token: 'e'.repeat(64) })
      expect(f.store.unconfirmed_changes).toBe(true)
      await f.store.flush_changes(new AbortController().signal)
      expect(f.api.command).toHaveBeenCalledOnce()
      expect(f.api.command.mock.calls[0]![0]).not.toHaveProperty('confirm_reference_history')
      expect(f.store.can_write_now()).toBe(true)
    })

    it('retains an unknown save for an exact retry without releasing the lease', async () => {
      const f = await fixture()
      f.store.markdown = 'keep this input'
      f.api.command.mockRejectedValueOnce(new Error('Save reply lost'))
      await expect(f.store.flush_changes(new AbortController().signal)).rejects.toThrow('Save reply lost')
      const sent = f.api.command.mock.calls[0]![0]
      expect(f.store.markdown).toBe('keep this input')
      expect(f.store.unconfirmed_changes).toBe(true)
      expect(f.store.cloud?.owned).toBe(true)
      await f.store.flush_changes(new AbortController().signal)
      expect(f.api.command.mock.calls[1]![0]).toEqual(sent)
      expect(f.api.command.mock.calls.map(([input]) => input.kind)).toEqual(['sync', 'sync'])
      expect(f.store.unconfirmed_changes).toBe(false)
    })
  })

  it('keeps typing available during reference replay and sends newer edits with their original revision', async () => {
    const f = await fixture()
    const old = '<link-card src="att://a" />'
    const renamed = '<link-card src="att://b" />'
    f.store.markdown = old
    let acknowledge!: () => void
    f.api.command.mockImplementationOnce(input => new Promise((resolve) => {
      acknowledge = () => resolve({ snapshot: { ... f.head(), markdown: renamed, namespace_revision: 1 }, receipt: { seq: input.seq, kind: 'sync', ok: true } })
    }))
    const saving = f.store.cycle()
    f.store.markdown += ' before replay'
    let replay!: () => void
    f.api.rewrite.mockImplementationOnce(() => new Promise((resolve) => {
      replay = () => resolve({ markdown: `${renamed} before replay`, changes: [{ from: 0, to: old.length, insert: renamed }], diagnostics: [],
        namespace_revision: 1, title_revision: 0, base_namespace_revision: 0, base_title_revision: 0, baseline_unavailable: { namespace: false, title: false } })
    }))
    acknowledge()
    await vi.waitFor(() => expect(f.store.reference_pending).toBe(true))
    expect(f.store.writable).toBe(true)
    expect(f.store.can_write_now()).toBe(true)
    f.store.markdown += ' during replay'
    replay()
    await saving
    const latest = `${old} before replay during replay`
    expect(f.store.markdown).toBe(latest)
    expect(f.store.phase).toBe('editing')
    await vi.advanceTimersByTimeAsync(settings.app.content.draft.saveThrottleMs)
    await f.store.cycle()
    expect(f.api.command.mock.calls.at(- 1)?.[0]).toMatchObject({ markdown: latest, base_namespace_revision: 0 })
  })

  it('replays default filename labels in unsaved input after a cloud privacy rename without losing trailing text', async () => {
    const old = '<image-card src="att://docs/photo.png.good">photo.png.good</image-card> <link-card src="att://docs/photo.png.good">说明</link-card>'
    const current = '<image-card src="att://docs/photo.png">photo.png</image-card> <link-card src="att://docs/photo.png">说明</link-card>'
    const f = await fixture({ markdown: old })
    f.store.markdown = `${old}\n尚未上传的文字`
    f.change({ markdown: current, namespace_revision: 1, draft_revision: 2 })
    // The network boundary returns the real server/shared replay result.
    f.api.rewrite.mockImplementationOnce(async (_id, input) => ({
      ... replay_story_html_references(input.markdown, {
        attachments: [{ revision: 1, changes: [{ node_id: 1, from: 'att://docs/photo.png.good', to: 'att://docs/photo.png' }] }],
        titles: [], attachment_targets: [{ id: 1, name: 'docs/photo.png' }], title_targets: [],
      }), namespace_revision: 1, title_revision: 0, base_namespace_revision: 1, base_title_revision: 0, baseline_unavailable: { namespace: false, title: false },
    }))
    await f.store.open({ id: f.head().id })
    expect(f.api.rewrite).toHaveBeenCalledWith(7, expect.objectContaining({ markdown: `${old}\n尚未上传的文字`, base_namespace_revision: 0 }))
    expect(f.store.markdown).toBe(`${current}\n尚未上传的文字`)
    expect(f.store.writable).toBe(true)
  })
  it('recovers a lost acquire response using the same page, token and expected epoch', async () => {
    const f = await fixture()
    f.store.configure(f.api, () => true)
    f.change({ owned: false, occupied: false, lease_epoch: 1 })
    await f.store.open({ id: f.head().id })
    f.api.acquire.mockImplementationOnce(async () => {
      f.change({ occupied: true, lease_epoch: 2 })
      throw new Error('Acquire response lost')
    })
    f.store.set_visible(true)
    await expect(f.store.cycle()).rejects.toThrow('Acquire response lost')
    expect(f.store.message).toBe('Acquire response lost')
    const first = f.api.acquire.mock.calls.at(- 1)
    f.api.acquire.mockImplementationOnce(async () => ({ snapshot: head({ owned: true, occupied: true, lease_epoch: 2 }) }))
    await f.store.cycle()
    expect(f.api.acquire.mock.calls.at(- 1)).toEqual(first)
    expect(f.store.writable).toBe(true)
    expect(f.store.message).toBe('')
  })
  it('keeps trailing input while continuous typing is throttled and refresh notifications cannot bypass N', async () => {
    const f = await fixture()
    f.store.set_cycle_trigger(() => f.store.cycle())
    for (let index = 0; index < 12; index ++) {
      f.store.markdown = `input${index}`
      await f.store.cycle()
      await vi.advanceTimersByTimeAsync(100)
    }
    expect(f.api.command.mock.calls.filter(([input]) => input.markdown !== undefined)).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1000)
    expect(f.api.command.mock.calls.filter(([input]) => input.markdown !== undefined)).toHaveLength(3)
    expect(f.api.command.mock.calls.at(- 1)![0].markdown).toBe('input11')
  })
  it('starts read only, acquires a server lease, and never touches local persistence', async () => {
    const f = await fixture()
    expect(f.store.writable).toBe(true)
    expect(f.api.acquire).toHaveBeenCalledOnce()
    f.store.markdown = 'input'
    await f.store.cycle()
    expect(f.store.markdown).toBe('input')
    expect(localStorage.getItem).not.toHaveBeenCalled()
    expect(localStorage.setItem).not.toHaveBeenCalled()
    expect(localStorage.removeItem).not.toHaveBeenCalled()
  })
  it('keeps ordinary relative links, CRLF and incomplete private tags verbatim during autosave', async () => {
    const f = await fixture()
    const source = '[file](relative.pdf)\r\n<good>unfinished'
    f.store.markdown = source
    await f.store.cycle()
    expect(f.api.command.mock.calls[0]![0].markdown).toBe(source)
  })
  it('only publishes after the latest input has been acknowledged', async () => {
    const f = await fixture()
    f.store.markdown = 'new text'
    await f.store.action('publish')
    expect(f.api.command.mock.calls.map(([input]) => input.kind)).toEqual(['sync', 'publish'])
    expect(f.api.command.mock.calls[1]![0]).toMatchObject({ expected_revision: 2, seq: 2 })
  })
  it.each([false, true])('accepts LF in a successful publish receipt without a raw editor patch (newer input: %s)', async (has_newer_input) => {
    const published = '---\ntitle: 示例\n---\n\n<p>正文</p>\n\n'
    const original = published.replaceAll('\n', '\r\n')
    const apply_editor = vi.fn(() => false)
    const f = await fixture({ markdown: original, unpublished_changes: true }, apply_editor)
    const reply = deferred<DraftResult>()
    f.api.command.mockReturnValueOnce(reply.promise)
    const publishing = f.store.action('publish')
    expect(f.api.command.mock.calls[0]?.[0]).toMatchObject({ kind: 'publish', seq: 1, expected_revision: 1 })
    const newer = published.replace('正文', '未发布的新输入')
    if (has_newer_input)
      f.store.markdown = newer
    f.change({ markdown: published, draft_revision: 2, published_main_revision: 2, unpublished_changes: false })
    reply.resolve({ snapshot: f.head(), receipt: { kind: 'publish', seq: 1, ok: true } })
    expect(await publishing).toBe(true)
    expect(apply_editor).not.toHaveBeenCalled()
    expect(f.store.cloud?.markdown).toBe(published)
    expect(f.store.markdown).toBe(has_newer_input ? newer : published)
    expect(f.store.unconfirmed_changes).toBe(has_newer_input)
  })
  it('discards unsaved input on published draft reset without uploading it again', async () => {
    const restored = 'published main'
    const f = await fixture({ story_id: 7, markdown: 'cloud draft', unpublished_changes: true })
    f.store.set_cycle_trigger(() => f.store.cycle())
    f.store.markdown = 'discard this unsaved input'
    const response = deferred<DraftResult>()
    f.api.command.mockReturnValueOnce(response.promise)
    const resetting = f.store.action('reset', 1)
    expect(f.store.writable).toBe(false)
    expect(f.api.command.mock.calls[0]![0]).toMatchObject({ kind: 'reset', seq: 1, expected_revision: 1 })
    expect(f.api.command.mock.calls[0]![0].markdown).toBeUndefined()
    f.change({ markdown: restored, draft_revision: 2, namespace_revision: 3, title_revision: 4, unpublished_changes: false })
    response.resolve({ snapshot: f.head(), receipt: { kind: 'reset', seq: 1, ok: true } })
    expect(await resetting).toBe(true)
    expect(f.store.markdown).toBe(restored)
    expect(f.store.unconfirmed_changes).toBe(false)
    expect(f.store.unpublished_changes).toBe(false)
    expect(f.api.rewrite).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(settings.app.content.draft.saveThrottleMs)
    await f.store.cycle()
    expect(f.api.command).toHaveBeenCalledTimes(2)
    expect(f.api.command.mock.calls[1]![0]).toMatchObject({ kind: 'sync', seq: 2, base_namespace_revision: 3, base_title_revision: 4 })
    expect(f.api.command.mock.calls[1]![0].markdown).toBeUndefined()
  })
  it('retains local input when reset is rejected because the snapshot changed', async () => {
    const f = await fixture()
    f.store.markdown = 'keep this unsaved input'
    f.api.command.mockResolvedValueOnce({ snapshot: { ... f.head(), markdown: 'new cloud draft', draft_revision: 2 },
      receipt: { kind: 'reset', seq: 1, ok: false, error: 'snapshot_changed' } })
    expect(await f.store.action('reset', 1)).toBe(false)
    expect(f.store.markdown).toBe('keep this unsaved input')
    expect(f.store.dirty).toBe(true)
  })
  it('applies a successful reset receipt after retrying a lost response', async () => {
    const f = await fixture()
    f.store.markdown = 'discard after confirmation'
    f.api.command.mockRejectedValueOnce(new Error('Reset reply lost'))
    await expect(f.store.action('reset')).rejects.toThrow('Reset reply lost')
    expect(f.store.markdown).toBe('discard after confirmation')
    expect(f.store.writable).toBe(false)
    f.api.command.mockResolvedValueOnce({ snapshot: { ... f.head(), draft_revision: 2 }, receipt: { kind: 'reset', seq: 1, ok: true } })
    await f.store.cycle()
    expect(f.api.command.mock.calls[1]![0]).toEqual(f.api.command.mock.calls[0]![0])
    expect(f.store.markdown).toBe('main')
    expect(f.store.dirty).toBe(false)
    await f.store.cycle()
    expect(f.api.command.mock.calls[2]![0].markdown).toBeUndefined()
  })
  it('ignores a reset response from an earlier page session', async () => {
    const f = await fixture()
    f.store.markdown = 'old page input'
    const response = deferred<DraftResult>()
    f.api.command.mockReturnValueOnce(response.promise)
    const resetting = f.store.action('reset')
    f.store.configure(f.api, () => true)
    await f.store.open({ id: f.head().id })
    f.store.markdown = 'new page input'
    response.resolve({ snapshot: { ... f.head(), draft_revision: 2 }, receipt: { kind: 'reset', seq: 1, ok: true } })
    await resetting
    expect(f.store.markdown).toBe('new page input')
    expect(f.store.cloud?.draft_revision).toBe(1)
  })
  it('reports an action complete only from its matching successful receipt', async () => {
    const f = await fixture()
    f.api.command.mockResolvedValueOnce({ snapshot: head({ lease_epoch: 2, occupied: true }), receipt: { seq: 1, kind: 'publish', ok: false, error: 'lease_lost' } })
    expect(await f.store.action('publish')).toBe(false)
    expect(f.store.writable).toBe(false)
  })
  it.each([
    { kind: 'delete' as const, story_id: 7 },
    { kind: 'reset' as const, story_id: null },
  ])('recognizes absence after a committed $kind reply was lost, story=$story_id', async ({ kind, story_id }) => {
    const f = await fixture({ story_id })
    f.api.command.mockRejectedValueOnce(Object.assign(new Error('Draft no longer exists'), { status: 404 }))
    expect(await f.store.action(kind)).toBe(true)
    expect(f.store.cloud).toBeNull()
    expect(f.store.markdown).toBe('')
  })

  it('removes an unpublished draft on discard without uploading local input or recreating a template', async () => {
    const f = await fixture({ story_id: null, unpublished_changes: true })
    f.store.markdown = 'discard this unsaved input'
    f.api.command.mockResolvedValueOnce({ snapshot: null, receipt: { kind: 'reset', seq: 1, ok: true } })
    expect(await f.store.action('reset', 1)).toBe(true)
    expect(f.api.command.mock.calls[0]![0]).toMatchObject({ kind: 'reset', expected_revision: 1 })
    expect(f.api.command.mock.calls[0]![0].markdown).toBeUndefined()
    expect(f.store.removed).toBe(true)
    expect(f.store.cloud).toBeNull()
    expect(f.store.markdown).toBe('')
    await vi.advanceTimersByTimeAsync(settings.app.content.draft.saveThrottleMs)
    await f.store.cycle()
    expect(f.api.command).toHaveBeenCalledOnce()
  })
  it('retains input typed after a save snapshot was sent', async () => {
    const f = await fixture()
    const response = deferred<DraftResult>()
    f.api.command.mockReturnValueOnce(response.promise)
    f.store.markdown = 'sent'
    const pending = f.store.cycle()
    f.store.markdown = 'sent and more'
    response.resolve({ snapshot: head({ owned: true, occupied: true, lease_epoch: 1, markdown: 'sent', draft_revision: 2 }), receipt: { kind: 'sync', seq: 1, ok: true } })
    await pending
    expect(f.store.markdown).toBe('sent and more')
    expect(f.store.dirty).toBe(true)
  })
  it('clears the connection warning after a successful retry of a clean keepalive', async () => {
    const f = await fixture()
    const disconnect = '连接中断，已暂停编辑'
    f.api.command.mockRejectedValueOnce(new Error(disconnect))

    await expect(f.store.cycle()).rejects.toThrow(disconnect)
    const keepalive = f.api.command.mock.calls[0]![0]
    expect(keepalive.kind).toBe('sync')
    expect(keepalive.markdown).toBeUndefined()
    expect(f.store.unconfirmed_changes).toBe(false)
    expect(f.store.writable).toBe(false)
    expect(f.store.message).toBe(disconnect)

    await f.store.cycle()
    expect(f.api.command).toHaveBeenNthCalledWith(2, keepalive)
    expect(f.store.writable).toBe(true)
    expect(f.store.message).toBe('')
  })
  it('retries a lost response with the exact sequence and original payload before new text', async () => {
    const f = await fixture()
    f.api.command.mockRejectedValueOnce(new Error('Response lost'))
    f.store.markdown = 'first'
    await expect(f.store.cycle()).rejects.toThrow('Response lost')
    expect(f.store.writable).toBe(false)
    f.store.markdown = 'first plus newer input'
    await f.store.cycle()
    expect(f.api.command.mock.calls[1]![0]).toEqual(f.api.command.mock.calls[0]![0])
    expect(f.store.markdown).toBe('first plus newer input')
    await vi.advanceTimersByTimeAsync(settings.app.content.draft.saveThrottleMs)
    await f.store.cycle()
    expect(f.api.command.mock.calls[2]![0]).toMatchObject({ seq: 2, markdown: 'first plus newer input' })
  })
  it('blocks old callbacks when the same store is reopened', async () => {
    const f = await fixture()
    const response = deferred<DraftResult>()
    f.api.command.mockReturnValueOnce(response.promise)
    f.store.markdown = 'old input'
    const old = f.store.cycle()
    f.store.configure(f.api, () => true)
    response.resolve({ snapshot: head({ owned: true, markdown: 'old result' }), receipt: { seq: 1, kind: 'sync', ok: true } })
    await old
    expect(f.store.markdown).toBe('')
    expect(f.store.cloud).toBeNull()
    expect(f.store.owns(f.owner)).toBe(false)
  })
  it('moves unconfirmed input to a read only recovery area after takeover', async () => {
    const f = await fixture()
    f.store.markdown = 'unconfirmed'
    f.api.command.mockResolvedValueOnce({ snapshot: head({ markdown: 'other editor', lease_epoch: 2, occupied: true }), receipt: { seq: 1, kind: 'sync', ok: false, error: 'lease_lost' } })
    await f.store.cycle()
    expect(f.store.recovery).toBe('unconfirmed')
    expect(f.store.markdown).toBe('other editor')
    expect(f.store.writable).toBe(false)
    f.store.clear()
    expect(f.store.recovery).toBe('')
  })
  it('preserves a reverted input if editing rights are lost before its pending save resolves', async () => {
    const f = await fixture()
    const response = deferred<DraftResult>()
    f.api.command.mockReturnValueOnce(response.promise)
    f.store.markdown = 'sent'
    const saving = f.store.cycle()
    f.store.markdown = 'main'
    response.resolve({ snapshot: head({ markdown: 'other editor', lease_epoch: 2, occupied: true }), receipt: { seq: 1, kind: 'sync', ok: false, error: 'lease_lost' } })
    await saving
    expect(f.store.recovery).toBe('main')
    expect(f.store.markdown).toBe('other editor')
    expect(f.store.writable).toBe(false)
  })
  it('does not let a late upload insert after the same page acquires a new epoch', async () => {
    const f = await fixture()
    const may_insert = f.store.capture_write_permit()
    expect(may_insert()).toBe(true)
    f.api.command.mockResolvedValueOnce({ snapshot: head({ lease_epoch: 2, occupied: true }), receipt: { seq: 1, kind: 'sync', ok: false, error: 'lease_lost' } })
    await f.store.cycle()
    expect(may_insert()).toBe(false)
    f.change({ lease_epoch: 2, occupied: false, owned: false })
    f.api.acquire.mockResolvedValueOnce({ snapshot: head({ lease_epoch: 3, owned: true, occupied: true }) })
    await f.store.cycle()
    expect(f.store.can_write_now()).toBe(true)
    expect(may_insert()).toBe(false)
    expect(f.store.capture_write_permit()()).toBe(true)
  })
  it('keeps review-required text and its message when a keepalive fails and recovers', async () => {
    const f = await fixture()
    const review = { text: 'needs review', token: 'e'.repeat(64) }
    const review_message = '请先核对引用'
    f.store.markdown = review.text
    f.api.command.mockResolvedValueOnce({ snapshot: head({ owned: true, occupied: true, lease_epoch: 1 }), receipt: {
      seq: 1, kind: 'sync', ok: false, error: 'reference_review_required', review_token: review.token, message: review_message,
    } })
    await f.store.cycle()
    expect(f.store.markdown).toBe(review.text)
    expect(f.store.review).toEqual(review)
    expect(f.store.message).toBe(review_message)

    const disconnect = '连接中断，已暂停编辑'
    f.api.command.mockRejectedValueOnce(new Error(disconnect))
    await expect(f.store.cycle()).rejects.toThrow(disconnect)
    expect(f.store.message).toBe(disconnect)
    await f.store.cycle()
    expect(f.api.command.mock.calls.map(([command]) => command.markdown)).toEqual([review.text, undefined, undefined])
    expect(f.store.markdown).toBe(review.text)
    expect(f.store.review).toEqual(review)
    expect(f.store.message).toBe(review_message)
    expect(f.store.writable).toBe(true)
  })
  it('lets a recovered lease confirm history review even when local input cannot be replayed', async () => {
    const f = await fixture()
    f.store.markdown = 'old in-flight input'
    f.api.command.mockRejectedValueOnce(new Error('Disconnected'))
    await expect(f.store.cycle()).rejects.toThrow('Disconnected')
    f.api.command.mockResolvedValueOnce({ snapshot: head({ owned: true, occupied: true, lease_epoch: 1, namespace_revision: 300 }), receipt: {
      seq: 1, kind: 'sync', ok: false, error: 'reference_review_required', review_token: 'e'.repeat(64),
    } })
    f.api.rewrite.mockResolvedValueOnce({ markdown: f.store.markdown, changes: [], diagnostics: [], namespace_revision: 300, title_revision: 0,
      base_namespace_revision: 0, base_title_revision: 0, baseline_unavailable: { namespace: true, title: false } })
    await f.store.cycle()
    expect(f.store.writable).toBe(true)
    expect(f.store.markdown).toBe('old in-flight input')
    expect(f.store.review).not.toBeNull()
    await f.store.confirm_review()
    expect(f.api.command.mock.calls.at(- 1)![0]).toMatchObject({ seq: 2, confirm_reference_history: 'e'.repeat(64) })
  })
  it('reuses a review only for the exact text and sends a new command sequence', async () => {
    const f = await fixture()
    f.store.markdown = 'needs review'
    f.api.command.mockResolvedValueOnce({ snapshot: head({ owned: true, occupied: true, lease_epoch: 1 }), receipt: { seq: 1, kind: 'sync', ok: false, error: 'reference_review_required', review_token: 'e'.repeat(64) } })
    await f.store.cycle()
    await f.store.confirm_review()
    expect(f.api.command.mock.calls[1]![0]).toMatchObject({ seq: 2, markdown: 'needs review', confirm_reference_history: 'e'.repeat(64) })
  })
  it('retries a late failed save before releasing the newest hidden-page text', async () => {
    const f = await fixture()
    const reply = deferred<DraftResult>()
    f.api.command.mockReturnValueOnce(reply.promise)
    f.store.markdown = 'older input'
    const saving = f.store.cycle()
    const failed_save = expect(saving).rejects.toThrow('Late transport failure')
    const sent = f.api.command.mock.calls[0]![0]
    f.store.markdown = 'newest input'
    f.store.set_visible(false)
    const releasing = f.store.cycle()
    expect(f.api.command).toHaveBeenCalledOnce()
    reply.reject(new Error('Late transport failure'))
    await failed_save
    await releasing
    expect(f.api.command).toHaveBeenCalledTimes(3)
    expect(f.api.command.mock.calls[1]![0]).toEqual(sent)
    expect(f.api.command.mock.calls[2]![0]).toMatchObject({ kind: 'release', seq: 2, markdown: 'newest input', lease: sent.lease })
    expect(f.store.cloud?.markdown).toBe('newest input')
    expect(f.store.cloud?.owned).toBe(false)
    expect(f.store.unconfirmed_changes).toBe(false)
    expect(f.store.recovery).toBe('')
  })

  it('does not let an old hidden session release or refresh the same store after reopening', async () => {
    const previous = await fixture()
    const reply = deferred<DraftResult>()
    previous.api.command.mockReturnValueOnce(reply.promise)
    previous.store.markdown = 'old session input'
    const saving = previous.store.cycle()
    previous.store.set_visible(false)
    const releasing = previous.store.cycle()
    const current = await fixture({ markdown: 'reopened session' })
    expect(current.store).toBe(previous.store)
    expect(current.store.owns(previous.owner)).toBe(false)
    reply.reject(new Error('Old session transport failure'))
    await saving
    await releasing
    expect(current.api.command).not.toHaveBeenCalled()
    expect(current.api.acquire).toHaveBeenCalledOnce()
    expect(current.store.markdown).toBe('reopened session')
    expect(current.store.cloud?.owned).toBe(true)
    expect(current.store.can_write_now()).toBe(true)
    expect(current.store.owns(current.owner)).toBe(true)
    expect(current.store.recovery).toBe('')
  })

  it('closes input before sending the final snapshot and release together', async () => {
    const f = await fixture()
    f.store.markdown = 'last input'
    f.store.set_visible(false)
    expect(f.store.writable).toBe(false)
    await f.store.cycle()
    expect(f.api.command.mock.calls.at(- 1)![0]).toMatchObject({ kind: 'release', markdown: 'last input' })
    expect(f.store.cloud?.markdown).toBe('last input')
    expect(f.store.recovery).toBe('')
  })
  it.each([
    ['later input', 1],
    ['sent', 2],
  ] as const)('keeps local text %s when release receipt %i does not confirm that text', async (local, receipt_seq) => {
    const f = await fixture()
    const reply = deferred<DraftResult>()
    f.api.command.mockReturnValueOnce(reply.promise)
    f.store.markdown = 'sent'
    f.store.set_visible(false)
    f.store.markdown = local
    reply.resolve({ snapshot: head({ markdown: 'sent' }), receipt: { kind: 'release', seq: receipt_seq, ok: true } })
    await f.store.cycle()
    expect(f.store.recovery).toBe(local)
  })
  it('keeps local text when a lost release response cannot be confirmed after takeover', async () => {
    const f = await fixture()
    f.api.command.mockRejectedValueOnce(new Error('release response lost'))
    f.store.markdown = 'sent'
    f.store.set_visible(false)
    await f.store.cycle()
    const release = f.api.command.mock.calls[0]![0]
    f.api.command.mockResolvedValueOnce({ snapshot: head({ markdown: 'other editor', lease_epoch: 2, occupied: true }),
      receipt: { kind: 'release', seq: release.seq, ok: false, error: 'lease_lost' } })
    f.store.set_visible(true)
    await f.store.cycle()
    expect(f.api.command.mock.calls[1]![0]).toEqual(release)
    expect(f.store.recovery).toBe('sent')
    expect(f.store.markdown).toBe('other editor')
  })
  it('stops editing at the conservative deadline even with no network event', async () => {
    const f = await fixture()
    await vi.advanceTimersByTimeAsync(23000 - settings.app.content.draft.leaseMarginMs + 1)
    expect(f.store.check_writable()).toBe(false)
  })
  it('merges simultaneous refreshes into one request', async () => {
    const f = await fixture()
    const response = deferred<DraftResult>()
    f.api.command.mockReturnValueOnce(response.promise)
    const first = f.store.cycle()
    const second = f.store.cycle()
    expect(f.api.command).toHaveBeenCalledOnce()
    response.resolve({ snapshot: head({ owned: true, occupied: true, lease_epoch: 1 }), receipt: { seq: 1, kind: 'sync', ok: true } })
    await Promise.all([first, second])
  })
})

describe('version refresh blockers', () => {
  it('blocks a version refresh while a draft action is still waiting for its receipt', async () => {
    const f = await fixture()
    const response = deferred<DraftResult>()
    f.api.command.mockReturnValueOnce(response.promise)
    const resetting = f.store.action('reset', 1)
    const reload = vi.fn()
    const work = app_update_work(getActivePinia()!)

    await expect(work.refresh(1000, reload)).resolves.toBe('草稿操作尚未完成。请稍后重试刷新')
    expect(reload).not.toHaveBeenCalled()

    response.resolve({ snapshot: f.head(), receipt: { kind: 'reset', seq: 1, ok: true } })
    await resetting
  })

  it('blocks a version refresh while a reference review still holds unsaved text', async () => {
    const f = await fixture()
    f.store.markdown = 'needs reference review'
    f.api.command.mockResolvedValueOnce({ snapshot: f.head(), receipt: { kind: 'sync', seq: 1, ok: false,
      error: 'reference_review_required', review_token: 'e'.repeat(64) } })
    await f.store.flush_changes(new AbortController().signal)
    const reload = vi.fn()
    const work = app_update_work(getActivePinia()!)

    await expect(work.refresh(1000, reload)).resolves.toBe('草稿保存失败，请确认保存后重试刷新~')
    expect(reload).not.toHaveBeenCalled()
    expect(f.api.command).toHaveBeenCalledOnce()
  })
})
