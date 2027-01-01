import type { ContentAttachment } from '@shared/types/content'
import type { ContentDraftSnapshot, DraftCommand } from '@shared/types/content-draft'
import type { LintListItem } from '../../stml/editor/diagnostics'
import { DraftUpgradeError } from '@shared/content-draft'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, effectScope, ref, shallowRef, watch } from 'vue'
import { useStoryDraftStore } from './draft.store'
import { useStoryEditSession } from './editing'

const mounted: (() => void)[] = []
const unmounted: (() => void)[] = []
const listeners = new Map<string, EventListener>()
const navigate = vi.fn()
const scopes: ReturnType<typeof effectScope>[] = []
const stores: ReturnType<typeof useStoryDraftStore>[] = []
const initial: ContentDraftSnapshot = { id: 'a'.repeat(32), story_id: 7, source: 'main', draft_revision: 1, namespace_revision: 0, title_revision: 0, published_main_revision: 1,
  unpublished_changes: false, lease_epoch: 0, occupied: false, owned: false, lease_remaining_ms: 23000, updated_at: '2026-10-30T00:00:00Z', channel: 'content_draft:opaque' }
async function fixture(story_id: number | null = 7, draft_id?: string) {
  const store = useStoryDraftStore(story_id)
  stores.push(store)
  const user = ref({ id: 1, is_admin: true, permissions: [] })
  const content = {
    get_draft: vi.fn(async () => ({ snapshot: { ... initial, story_id } })),
    acquire_draft: vi.fn(async () => ({ snapshot: { ... initial, story_id, owned: true, occupied: true, lease_epoch: 1 } })),
    command_draft: vi.fn(async (command: DraftCommand) => ({ snapshot: { ... initial, owned: command.kind !== 'release', occupied: command.kind !== 'release', lease_epoch: 1 }, receipt: { kind: command.kind, seq: command.seq, ok: true } })),
    create_draft: vi.fn(async () => ({ snapshot: { ... initial, story_id: null } })),
    get_delete_impact: vi.fn(async () => ({ targets: [], sources: [] })),
  }
  const insert_stml = vi.fn(() => true)
  const validate = vi.fn<(source: string) => readonly LintListItem[] | null>(() => [])
  const format_for_save = vi.fn()
  const start_uploads = vi.fn<Parameters<typeof useStoryEditSession>[0]['start_uploads']>(async () => {})
  const toast = { ok: vi.fn(), error: vi.fn(), info: vi.fn() }
  const scope = effectScope()
  scopes.push(scope)
  let confirmed: (() => void) | undefined
  const editing = scope.run(() => useStoryEditSession({
    story_id, draft_id, draft_store: store, content: content as unknown as Parameters<typeof useStoryEditSession>[0]['content'],
    user: user as unknown as Parameters<typeof useStoryEditSession>[0]['user'], editor: { validate, format_for_save },
    start_uploads, toast,
    confirm_require: (_event, _message, callback) => { confirmed = callback },
  }))!
  await Promise.resolve()
  return { store, user, content, editing, validate, format_for_save, insert_stml, start_uploads, toast, confirm: () => confirmed?.() }
}

async function publishing_fixture(story_id: number | null = 7) {
  const f = await fixture(story_id, story_id === null ? initial.id : undefined)
  await f.editing.load()
  f.store.set_visible(true)
  await f.store.cycle()
  f.content.command_draft.mockImplementation(async command => ({
    snapshot: {
      ... f.store.cloud!,
      source: command.source ?? f.store.cloud!.source,
      draft_revision: f.store.cloud!.draft_revision + Number(command.source !== undefined),
      story_id: command.kind === 'publish' ? 7 : f.store.cloud!.story_id,
      owned: true, occupied: true, lease_epoch: 1,
    },
    receipt: { kind: command.kind, seq: command.seq, ok: true },
  }))
  return f
}

const lint_error: LintListItem = { from: 0, line: 1, severity: 'error', message: 'Invalid STML', source: 'test' }
const lint_warning: LintListItem = { ... lint_error, severity: 'warning' }

beforeEach(() => {
  setActivePinia(createPinia())
  mounted.length = unmounted.length = 0
  navigate.mockClear()
  for (const [key, value] of Object.entries({ ref, computed, watch, shallowRef })) vi.stubGlobal(key, value)
  vi.stubGlobal('onMounted', (callback: () => void) => mounted.push(callback))
  vi.stubGlobal('onBeforeUnmount', (callback: () => void) => unmounted.push(callback))
  vi.stubGlobal('navigateTo', navigate)
  const addEventListener = (type: string, callback: EventListener) => listeners.set(type, callback)
  const removeEventListener = (type: string) => listeners.delete(type)
  vi.stubGlobal('window', { addEventListener, removeEventListener })
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener, removeEventListener })
  vi.stubGlobal('useSyncedData', async (_resource: unknown, fetcher: () => Promise<unknown>) => ({ refresh: async () => {
    await fetcher()
  } }))
})
afterEach(() => {
  for (const store of stores.splice(0)) store.clear()
  for (const scope of scopes.splice(0)) scope.stop()
  vi.unstubAllGlobals()
})
describe('cloud edit page adapter', () => {
  const landed_attachment: ContentAttachment = {
    id: 9,
    file_name: 'notes.txt',
    mime_type: 'text/plain',
    file_size: 12,
    is_image: false,
    url: '/attachment/notes.txt',
  }
  const upload_pick = { file: {} as File, file_name: 'notes.txt' }
  const insertion_failure_message = '附件已上传，但自动插入正文失败，请手动插入~'

  it.each([7, null])('blocks errors but allows warnings when publishing story %s, without blocking draft sync', async (story_id) => {
    const f = await publishing_fixture(story_id)
    f.editing.source.value = 'draft with diagnostics'
    f.validate.mockReturnValue([lint_warning, lint_error])
    await f.editing.on_save_click()
    expect(f.validate).toHaveBeenCalledExactlyOnceWith('draft with diagnostics')
    expect(f.content.command_draft.mock.calls.map(([command]) => command.kind)).toEqual(['sync'])
    expect(f.store.cloud?.source).toBe('draft with diagnostics')
    expect(f.toast.error).toHaveBeenCalledWith('请先修正源码中的错误，再发布档案')

    for (const [code, message] of [['SE16', '不允许自我引用'], ['E28', '标签未闭合']] as const) {
      f.validate.mockReturnValue([{ ... lint_error, code, line: 8, message }])
      await f.editing.on_save_click()
      expect(f.toast.error).toHaveBeenLastCalledWith(`${code}：${message}`)
    }

    f.validate.mockReturnValue(null)
    await f.editing.on_save_click()
    expect(f.content.command_draft.mock.calls.map(([command]) => command.kind)).toEqual(['sync'])
    expect(f.toast.error).toHaveBeenCalledWith('代码编辑器尚未就绪，请稍后再发布')

    f.validate.mockReturnValue([lint_warning])
    await f.editing.on_save_click()
    expect(f.content.command_draft.mock.calls.map(([command]) => command.kind)).toEqual(['sync', 'publish'])
    expect(f.content.command_draft.mock.calls[1]![0]).toMatchObject({ expected_revision: 2 })
    expect(f.toast.ok).toHaveBeenCalledWith('档案已发布')
  })

  it('checks the snapshot after an in-flight sync rewrites it, instead of checking the earlier editor text', async () => {
    const f = await publishing_fixture()
    f.store.source = 'earlier editor text'
    let finish!: () => void
    f.content.command_draft.mockImplementationOnce(command => new Promise((resolve) => {
      finish = () => resolve({ snapshot: { ... f.store.cloud!, source: 'rewritten invalid text', draft_revision: 2 }, receipt: { kind: command.kind, seq: command.seq, ok: true } })
    }))
    f.validate.mockImplementation(text => text === 'rewritten invalid text' ? [lint_error] : [])
    const save = f.editing.on_save_click()
    expect(f.validate).not.toHaveBeenCalled()
    finish()
    await save
    expect(f.validate).toHaveBeenCalledExactlyOnceWith('rewritten invalid text')
    expect(f.content.command_draft.mock.calls.map(([command]) => command.kind)).toEqual(['sync'])
  })

  it('does not publish a different text introduced during validation', async () => {
    const f = await publishing_fixture()
    f.validate.mockImplementation(() => {
      f.store.source = 'changed during validation'
      return []
    })
    await f.editing.on_save_click()
    expect(f.validate).toHaveBeenCalledExactlyOnceWith('main')
    expect(f.content.command_draft).not.toHaveBeenCalled()
  })

  it('checks the new confirmed snapshot after a conservative lease refresh at publish time', async () => {
    const f = await publishing_fixture()
    f.content.get_draft.mockResolvedValueOnce({ snapshot: { ... f.store.cloud!, source: 'refreshed invalid text', draft_revision: 2 } })
    f.validate.mockImplementation(text => text === 'refreshed invalid text' ? [lint_error] : [])
    const previous_reads = f.content.get_draft.mock.calls.length
    const current_time = performance.now()
    const clock = vi.spyOn(performance, 'now').mockReturnValueOnce(current_time).mockReturnValue(current_time + 30_000)
    try {
      await f.editing.on_save_click()
    }
    finally {
      clock.mockRestore()
    }
    expect(f.content.get_draft).toHaveBeenCalledTimes(previous_reads + 1)
    expect(f.validate).toHaveBeenCalledExactlyOnceWith('refreshed invalid text')
    expect(f.content.command_draft).not.toHaveBeenCalled()
  })

  it('confirms invalid references on Ctrl+S without publishing or prompting on leave', async () => {
    const f = await fixture()
    for (const mount of mounted) mount()
    await vi.waitFor(() => expect(f.store.writable).toBe(true))
    const source = '<content-card src="story://" />'
    f.editing.set_reference_snapshot({ source, text: source, targets: [], problem: { from: 19, line: 1, message: '请选择档案' } })
    f.store.source = source
    f.content.command_draft.mockImplementationOnce(async command => ({
      snapshot: { ... f.store.cloud!, source, draft_revision: 2, unpublished_changes: true, story_id: 7 },
      receipt: { kind: command.kind, seq: command.seq, ok: true },
    }))
    const preventDefault = vi.fn()
    listeners.get('keydown')!({ key: 's', ctrlKey: true, preventDefault } as unknown as KeyboardEvent)
    await vi.waitFor(() => expect(f.store.unconfirmed_changes).toBe(false))
    expect(f.content.command_draft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'sync', source }))
    expect(preventDefault).toHaveBeenCalledOnce()
    expect(f.format_for_save).toHaveBeenCalledOnce()
    expect(f.validate).not.toHaveBeenCalled()
    expect(f.editing.draft_status.value).toMatchObject({ label: '草稿已保存，尚未发布', publishable: false })
    expect(listeners.has('beforeunload')).toBe(false)
    expect(await f.editing.before_draft_leave()).toBe(true)
    expect(f.editing.draft_leave_visible.value).toBe(false)
  })

  it('keeps the saved status when publication reports a strict diagnostic', async () => {
    const f = await publishing_fixture(null)
    const source = f.store.source
    f.editing.set_reference_snapshot({ source, text: source, targets: [], problem: null })
    f.content.command_draft.mockImplementationOnce(async command => ({
      snapshot: { ... f.store.cloud!, story_id: null, unpublished_changes: true },
      receipt: { kind: command.kind, seq: command.seq, ok: false, error: 'validation_failed', message: '引用无效', diagnostic_from: 1 },
    }))
    await f.editing.on_save_click()
    expect(f.editing.draft_diagnostic.value).toMatchObject({ from: 1, message: '引用无效' })
    expect(f.editing.draft_status.value.label).toBe('草稿已保存，尚未发布')
    expect(f.store.unconfirmed_changes).toBe(false)
  })

  it('leaves a removed draft when background retry observes a lost delete result', async () => {
    const f = await fixture()
    await f.editing.load()
    f.store.set_visible(true)
    await f.store.cycle()
    f.content.command_draft.mockRejectedValueOnce(new Error('Delete reply lost'))
    await expect(f.store.action('delete')).rejects.toThrow('Delete reply lost')
    f.content.command_draft.mockRejectedValueOnce(Object.assign(new Error('Absent'), { status: 404 }))
    await f.store.cycle()
    expect(f.store.removed).toBe(true)
    expect(navigate).toHaveBeenCalledWith('/story')
  })
  it('loads and acquires using the server even when Web Locks are absent', async () => {
    const f = await fixture()
    for (const mount of mounted) mount()
    await vi.waitFor(() => expect(f.store.writable).toBe(true))
    expect(f.content.acquire_draft).toHaveBeenCalledOnce()
  })
  it('distinguishes an available draft from one occupied by another page', async () => {
    const f = await fixture()
    await f.editing.load()
    expect(f.editing.draft_status.value.label).toBe('正在取得编辑权……')
    f.store.cloud = { ... initial, occupied: true }
    expect(f.editing.draft_status.value.label).toBe('其他页面正在编辑')
  })
  it('shows recovery until dismissed and resumes the normal indicators for new edits', async () => {
    const f = await publishing_fixture()
    const confirmed = {
      ... f.store.cloud!,
      source: '另一页已确认的正文',
      draft_revision: 2,
      unpublished_changes: true,
      occupied: true,
      owned: false,
      lease_epoch: 2,
    }
    f.store.source = '本页未保存的正文'
    f.content.command_draft.mockImplementationOnce(async command => ({
      snapshot: confirmed,
      receipt: { kind: command.kind, seq: command.seq, ok: false, error: 'lease_lost' },
    }))
    await f.store.flush_changes(new AbortController().signal)
    expect(f.store.writable).toBe(false)
    expect(f.store.recovery).toBe('本页未保存的正文')
    expect(f.store.source).toBe(confirmed.source)
    expect(f.editing.draft_status.value.label).toBe('编辑权已变更，恢复区可用')

    f.editing.dismiss_recovery()
    expect(f.store.recovery).toBeNull()
    expect(f.editing.draft_status.value.label).toBe('草稿与云端一致')
    f.content.get_draft.mockResolvedValueOnce({ snapshot: { ... confirmed } })
    await f.store.cycle()
    expect(f.editing.draft_status.value.label).toBe('草稿与云端一致')

    f.content.get_draft.mockResolvedValueOnce({ snapshot: { ... confirmed, occupied: false } })
    f.content.acquire_draft.mockResolvedValueOnce({ snapshot: { ... confirmed, owned: true, lease_epoch: 3 } })
    await f.store.cycle()
    expect(f.store.writable).toBe(true)
    f.store.source = '重新获得编辑权后的改动'
    expect(f.editing.draft_status.value.label).toBe('修改待保存……')
    await f.store.flush_changes(new AbortController().signal)
    expect(f.store.cloud?.draft_revision).toBe(3)
    expect(f.editing.draft_status.value.label).toBe('草稿已保存，尚未发布')
  })
  it('shows that a saved draft is unpublished before it has a story ID', async () => {
    const f = await publishing_fixture(null)
    expect(f.editing.draft_status.value.label).toBe('草稿已保存，尚未发布')
  })
  it('keeps the saved status during a pure lease renewal', async () => {
    const f = await fixture()
    await f.editing.load()
    f.store.set_visible(true)
    await f.store.cycle()
    let resolve!: (result: Awaited<ReturnType<typeof f.content.command_draft>>) => void
    f.content.command_draft.mockImplementationOnce(() => new Promise((yes) => {
      resolve = yes
    }))
    const renewal = f.store.cycle()
    expect(f.store.request_pending).toBe(true)
    expect(f.editing.draft_status.value.label).toBe('与已发布版本一致')
    resolve({ snapshot: { ... initial, owned: true, occupied: true, lease_epoch: 1 }, receipt: { kind: 'sync', seq: 1, ok: true } })
    await renewal
    expect(f.editing.draft_status.value.label).toBe('与已发布版本一致')
  })
  it('shows an unconfirmed save even if input returns to the previous cloud text', async () => {
    const f = await fixture()
    await f.editing.load()
    f.store.set_visible(true)
    await f.store.cycle()
    let resolve!: (result: Awaited<ReturnType<typeof f.content.command_draft>>) => void
    f.content.command_draft.mockImplementationOnce(() => new Promise((yes) => {
      resolve = yes
    }))
    f.store.source = 'edited'
    const saving = f.store.cycle()
    f.store.source = initial.source
    expect(f.store.dirty).toBe(false)
    expect(f.editing.draft_status.value.label).toBe('修改待保存……')
    resolve({ snapshot: { ... initial, source: 'edited', owned: true, occupied: true, lease_epoch: 1, unpublished_changes: true }, receipt: { kind: 'sync', seq: 1, ok: true } })
    await saving
    expect(f.editing.draft_status.value.label).toBe('修改待保存……')
  })
  it('creates an independent server draft and replaces the new-page URL', async () => {
    const f = await fixture(null)
    await f.editing.load()
    expect(f.content.create_draft).toHaveBeenCalledWith(expect.stringMatching(/^[a-f0-9]{32}$/))
    expect(navigate).toHaveBeenCalledWith(`/story/draft-${initial.id}/edit`, { replace: true })
  })
  it.each([7, null])('shows the upgrade notice once without retrying when opening story %s', async (story_id) => {
    const f = await fixture(story_id)
    const open = story_id === null ? f.content.create_draft : f.content.get_draft
    const upgrade = new DraftUpgradeError()
    open.mockRejectedValueOnce(upgrade)
    await f.editing.load()
    await f.editing.load()
    expect(f.editing.draft_open_error.value).toBe('upgrade')
    expect(f.store.cloud).toBeNull()
    expect(open).toHaveBeenCalledOnce()
    expect(f.content.acquire_draft).not.toHaveBeenCalled()
    expect(f.toast.error).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()
  })
  it('shows the upgrade notice instead of retrying a rejected publish', async () => {
    const f = await publishing_fixture()
    const upgrade = new DraftUpgradeError()
    f.content.command_draft.mockRejectedValueOnce(upgrade)
    await f.editing.on_save_click()
    await f.store.cycle()
    expect(f.editing.draft_status.value).toMatchObject({ label: upgrade.message, publishable: false, error: true })
    expect(f.content.command_draft).toHaveBeenCalledOnce()
    expect(f.toast.error).not.toHaveBeenCalled()
  })
  it('keeps the first open failure visible through background tries and clears it after manual recovery', async () => {
    const f = await fixture()
    f.content.get_draft.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('still offline'))
    await f.editing.load()
    expect(f.editing.draft_open_error.value).toBe('failed')
    expect(f.toast.error).toHaveBeenCalledExactlyOnceWith('云端草稿加载失败，请重试')
    await f.editing.load()
    expect(f.editing.draft_open_error.value).toBe('failed')
    expect(f.toast.error).toHaveBeenCalledOnce()
    expect(f.content.acquire_draft).not.toHaveBeenCalled()

    await f.editing.ready
    await f.editing.retry_draft_open()
    expect(f.editing.draft_open_error.value).toBeNull()
    expect(f.store.cloud?.id).toBe(initial.id)
  })

  it('reuses the create request ID after the initial request fails', async () => {
    const f = await fixture(null)
    f.content.create_draft.mockRejectedValueOnce(new Error('lost response'))
    await f.editing.load()
    expect(f.editing.draft_open_error.value).toBe('failed')
    expect(f.toast.error).toHaveBeenCalledExactlyOnceWith('新建草稿失败，请重试')
    await f.editing.ready
    await f.editing.retry_draft_open()
    expect(f.content.create_draft).toHaveBeenCalledTimes(2)
    const [first, second] = f.content.create_draft.mock.calls
    expect(first).toEqual([expect.stringMatching(/^[a-f0-9]{32}$/)])
    expect(second).toEqual(first)
    expect(navigate).toHaveBeenCalledExactlyOnceWith(`/story/draft-${initial.id}/edit`, { replace: true })
  })

  it.each([
    [403, 'forbidden', false],
    [404, 'missing', true],
  ] as const)('ends startup requests after a confirmed %s', async (status, reason, redirects) => {
    const f = await fixture()
    f.content.get_draft.mockRejectedValueOnce(Object.assign(new Error(reason), { status }))
    await f.editing.load()
    await f.editing.load()
    expect(f.editing.draft_open_error.value).toBe(reason)
    expect(f.content.get_draft).toHaveBeenCalledOnce()
    expect(f.toast.error).not.toHaveBeenCalled()
    if (redirects)
      expect(navigate).toHaveBeenCalledExactlyOnceWith('/story')
    else
      expect(navigate).not.toHaveBeenCalled()
  })

  it('keeps the active writer and unsaved input through unrelated grants', async () => {
    const f = await publishing_fixture()
    f.store.source = 'unfinished'
    f.user.value = { ... f.user.value, permissions: ['unrelated'] as never[] }
    expect(f.store.source).toBe('unfinished')
    expect(f.store.writable).toBe(true)
  })
  it.each(['restore', 'switch'] as const)('reopens the mounted editor after an active request returns 403 (%s)', async (change) => {
    const channel = vi.fn()
    vi.stubGlobal('useSyncedData', async (resource: ReturnType<typeof computed>, fetcher: () => Promise<unknown>) => {
      watch(resource, channel, { immediate: true, flush: 'sync' })
      return { refresh: fetcher }
    })
    const f = await fixture()
    for (const mount of mounted) mount()
    await vi.waitFor(() => expect(f.store.writable).toBe(true))
    expect(channel.mock.lastCall?.[0]).toBe(initial.channel)
    f.store.source = 'private text'
    f.store.recovery = 'also private'
    f.content.command_draft.mockRejectedValueOnce(Object.assign(new Error('denied'), { statusCode: 403 }))
    await expect(f.store.cycle()).rejects.toThrow('denied')
    expect(f.editing.draft_open_error.value).toBe('forbidden')
    expect(f.store.cloud).toBeNull()
    expect(f.store.source).toBe('')
    expect(f.store.recovery).toBeNull()
    expect(listeners.has('beforeunload')).toBe(false)
    expect(channel.mock.lastCall?.[0]).toBeNull()
    f.content.get_draft.mockClear()
    await f.editing.load()
    expect(f.content.get_draft).not.toHaveBeenCalled()
    if (change === 'restore') {
      f.user.value = { ... f.user.value, is_admin: false }
      expect(f.editing.private_blocked.value).toBe(true)
      expect(f.content.get_draft).not.toHaveBeenCalled()
    }
    f.user.value = { id: change === 'restore' ? 1 : 2, is_admin: true, permissions: [] }
    expect(f.content.get_draft).toHaveBeenCalledWith({ story_id: 7 })
    await vi.waitFor(() => expect(f.store.writable).toBe(true))
    expect(f.editing.draft_open_error.value).toBeNull()
    expect(f.content.acquire_draft).toHaveBeenCalledTimes(2)
    expect(f.store.source).toBe(initial.source)
    expect(channel.mock.lastCall?.[0]).toBe(initial.channel)
    f.store.source = 'new input'
    expect(listeners.has('beforeunload')).toBe(true)
  })
  it('retries a denied initial load immediately on a new authorized identity', async () => {
    const f = await fixture()
    f.content.get_draft.mockRejectedValueOnce(Object.assign(new Error('denied'), { status: 403 }))
    for (const mount of mounted) mount()
    await vi.waitFor(() => expect(f.editing.draft_open_error.value).toBe('forbidden'))
    f.user.value = { id: 2, is_admin: true, permissions: [] }
    expect(f.content.get_draft).toHaveBeenCalledTimes(2)
    await vi.waitFor(() => expect(f.store.writable).toBe(true))
    expect(f.editing.draft_open_error.value).toBeNull()
  })
  it('does not let a denied or replaced page take over the new editor on a later account change', async () => {
    const old = await publishing_fixture()
    old.content.command_draft.mockRejectedValueOnce(Object.assign(new Error('denied'), { status: 403 }))
    await expect(old.store.cycle()).rejects.toThrow('denied')
    const current = await publishing_fixture()
    current.store.source = 'only on the new page'
    old.user.value = { id: 2, is_admin: true, permissions: [] }
    expect(current.store.source).toBe('only on the new page')
    expect(current.store.writable).toBe(true)
  })
  it('ignores an old page’s late 403 while a replacement edits the same draft', async () => {
    const old = await publishing_fixture()
    let reject!: (error: Error) => void
    old.content.command_draft.mockImplementationOnce(() => new Promise((_resolve, fail) => {
      reject = fail
    }))
    const pending = old.store.cycle()
    const current = await publishing_fixture()
    current.store.source = 'new input'
    reject(Object.assign(new Error('denied'), { status: 403 }))
    await pending
    expect(current.editing.draft_open_error.value).toBeNull()
    expect(current.store.source).toBe('new input')
    expect(current.store.writable).toBe(true)
  })
  it('clears text, undo-session identity and recovery when the account changes', async () => {
    const f = await fixture()
    await f.editing.load()
    f.store.source = 'confidential unfinished text'
    f.store.recovery = 'also confidential'
    const old_editor_session = f.editing.editor_session_key.value
    f.user.value = { id: 2, is_admin: true, permissions: [] }
    expect(f.store.source).toBe('')
    expect(f.store.recovery).toBeNull()
    expect(f.store.cloud).toBeNull()
    expect(f.editing.editor_session_key.value).toBeGreaterThan(old_editor_session)
  })
  it('ignores a previous account response even after A to B to A', async () => {
    const f = await fixture()
    let resolve!: (result: { snapshot: ContentDraftSnapshot }) => void
    f.content.get_draft.mockImplementationOnce(() => new Promise((yes) => {
      resolve = yes
    }))
    const pending = f.editing.load()
    f.user.value = { id: 2, is_admin: true, permissions: [] }
    f.user.value = { id: 1, is_admin: true, permissions: [] }
    resolve({ snapshot: initial })
    await pending
    expect(f.store.source).toBe('')
    expect(f.store.cloud).toBeNull()
  })
  it('does not apply an old page load to a remounted same-story store', async () => {
    const f = await fixture()
    let resolve!: (result: { snapshot: ContentDraftSnapshot }) => void
    f.content.get_draft.mockImplementationOnce(() => new Promise((yes) => {
      resolve = yes
    }))
    const pending = f.editing.load()
    const newer = await fixture()
    resolve({ snapshot: { ... initial, source: 'stale' } })
    await pending
    expect(newer.store.source).toBe('')
  })
  it('binds destructive reset approval to the current revision and input', async () => {
    const f = await fixture()
    for (const mount of mounted) mount()
    await vi.waitFor(() => expect(f.store.writable).toBe(true))
    f.editing.confirm_abandon_draft(new Event('click'))
    f.store.source = 'changed after confirmation opened'
    f.confirm()
    expect(f.content.command_draft).not.toHaveBeenCalled()
  })
  it('replaces unsaved input and renews the editor session after a confirmed reset', async () => {
    const f = await fixture()
    await f.editing.load()
    f.store.set_visible(true)
    await f.store.cycle()
    f.store.source = 'discard this input'
    const editor_session = f.editing.editor_session_key.value
    f.editing.confirm_abandon_draft(new Event('click'))
    f.confirm()
    await vi.waitFor(() => expect(f.editing.editor_session_key.value).toBeGreaterThan(editor_session))
    expect(f.store.source).toBe(initial.source)
    expect(f.store.dirty).toBe(false)
    await f.store.cycle()
    expect(f.content.command_draft.mock.calls.map(([command]) => command.kind)).toEqual(['reset', 'sync'])
    expect(f.content.command_draft.mock.calls.every(([command]) => command.source === undefined)).toBe(true)
  })
  it.each([true, false])('ends the previous editor session when a replay confirms a reset (owned: %s)', async (owned) => {
    const f = await publishing_fixture()
    const key = f.editing.editor_session_key.value
    f.store.source = 'discard after confirmation'
    f.content.command_draft.mockRejectedValueOnce(new Error('lost reset reply'))
    await expect(f.store.action('reset')).rejects.toThrow('lost reset reply')
    expect(f.editing.editor_session_key.value).toBe(key)
    f.content.command_draft.mockImplementationOnce(async command => ({
      snapshot: { ... initial, source: 'published', lease_epoch: 1, occupied: owned, owned, draft_revision: 2 },
      receipt: { kind: command.kind, seq: command.seq, ok: true },
    }))
    await f.store.cycle()
    expect(f.editing.editor_session_key.value).toBe(key + 1)
    expect(f.store.source).toBe('published')
    expect(f.store.recovery).toBeNull()
    expect(f.store.writable).toBe(owned)
  })
  it('inserts a landed upload while the captured editing permit is still current', async () => {
    const f = await fixture()
    for (const mount of mounted) mount()
    await vi.waitFor(() => expect(f.store.writable).toBe(true))
    await f.editing.upload_picks([upload_pick], f.insert_stml)
    f.start_uploads.mock.calls[0]![0][0]!.on_landed?.(landed_attachment)
    expect(f.insert_stml).toHaveBeenCalledWith('<file-card src="att-id://9" />', expect.objectContaining({ id: 9 }))
    expect(f.toast.info).not.toHaveBeenCalled()
  })
  it('offers manual insertion once per batch when the editor rejects landed references', async () => {
    const f = await fixture()
    for (const mount of mounted) mount()
    await vi.waitFor(() => expect(f.store.writable).toBe(true))
    f.insert_stml.mockReturnValue(false)
    await f.editing.upload_picks([upload_pick, { ... upload_pick, file_name: 'second.txt' }], f.insert_stml)
    const entries = f.start_uploads.mock.calls[0]![0]
    entries[0]!.on_landed?.(landed_attachment)
    entries[1]!.on_landed?.({ ... landed_attachment, id: 10, file_name: 'second.txt' })
    expect(f.insert_stml).toHaveBeenCalledTimes(2)
    expect(f.toast.info).toHaveBeenCalledExactlyOnceWith(insertion_failure_message)
    expect(f.toast.error).not.toHaveBeenCalled()
  })
  it('offers manual insertion when a completed reset invalidates the original insertion point', async () => {
    const f = await fixture()
    for (const mount of mounted) mount()
    await vi.waitFor(() => expect(f.store.writable).toBe(true))
    await f.editing.upload_picks([upload_pick], f.insert_stml)
    const session = f.editing.editor_session_key.value
    f.editing.confirm_abandon_draft(new Event('click'))
    f.confirm()
    await vi.waitFor(() => expect(f.editing.editor_session_key.value).toBeGreaterThan(session))
    f.start_uploads.mock.calls[0]![0][0]!.on_landed?.(landed_attachment)
    expect(f.insert_stml).not.toHaveBeenCalled()
    expect(f.toast.info).toHaveBeenCalledExactlyOnceWith(insertion_failure_message)
    expect(f.toast.error).not.toHaveBeenCalled()
  })
  it('keeps list uploads without an insertion callback quiet', async () => {
    const f = await fixture()
    for (const mount of mounted) mount()
    await vi.waitFor(() => expect(f.store.writable).toBe(true))
    await f.editing.upload_picks([upload_pick], null)
    f.start_uploads.mock.calls[0]![0][0]!.on_landed?.(landed_attachment)
    expect(f.insert_stml).not.toHaveBeenCalled()
    expect(f.toast.info).not.toHaveBeenCalled()
  })
  it('defers a hidden page insertion failure notice until the same page returns', async () => {
    const f = await fixture()
    for (const mount of mounted) mount()
    await vi.waitFor(() => expect(f.store.writable).toBe(true))
    await f.editing.upload_picks([upload_pick], f.insert_stml)
    vi.stubGlobal('document', { ... document, visibilityState: 'hidden' })
    listeners.get('visibilitychange')!(new Event('visibilitychange'))
    f.start_uploads.mock.calls[0]![0][0]!.on_landed?.(landed_attachment)
    expect(f.insert_stml).not.toHaveBeenCalled()
    expect(f.toast.info).not.toHaveBeenCalled()

    vi.stubGlobal('document', { ... document, visibilityState: 'visible' })
    listeners.get('visibilitychange')!(new Event('visibilitychange'))
    expect(f.toast.info).toHaveBeenCalledExactlyOnceWith(insertion_failure_message)
    listeners.get('visibilitychange')!(new Event('visibilitychange'))
    expect(f.toast.info).toHaveBeenCalledOnce()
  })
  it('does not insert a late upload after the account changes', async () => {
    const f = await fixture()
    for (const mount of mounted) mount()
    await vi.waitFor(() => expect(f.store.writable).toBe(true))
    await f.editing.upload_picks([upload_pick], f.insert_stml)
    f.user.value = { id: 2, is_admin: true, permissions: [] }
    f.start_uploads.mock.calls[0]![0][0]!.on_landed?.(landed_attachment)
    expect(f.insert_stml).not.toHaveBeenCalled()
    expect(f.toast.info).not.toHaveBeenCalled()
  })
  it.each(['publish', 'reset'] as const)('handles an upload landing while %s is awaiting its receipt', async (kind) => {
    const f = await fixture()
    for (const mount of mounted) mount()
    await vi.waitFor(() => expect(f.store.writable).toBe(true))
    await f.editing.upload_picks([upload_pick], f.insert_stml)
    let finish!: () => void
    f.content.command_draft.mockImplementationOnce(command => new Promise((resolve) => {
      finish = () => resolve({ snapshot: { ... initial, owned: true, occupied: true, lease_epoch: 1 }, receipt: { kind, seq: command.seq, ok: true } })
    }))
    const action = f.store.action(kind)
    f.start_uploads.mock.calls[0]![0][0]!.on_landed?.(landed_attachment)
    expect(f.insert_stml).not.toHaveBeenCalled()
    expect(f.toast.info).not.toHaveBeenCalled()
    finish()
    await action
    if (kind === 'publish') {
      expect(f.insert_stml).toHaveBeenCalledWith('<file-card src="att-id://9" />', expect.objectContaining({ id: 9 }))
      expect(f.toast.info).not.toHaveBeenCalled()
    }
    else {
      expect(f.insert_stml).not.toHaveBeenCalled()
      expect(f.toast.info).toHaveBeenCalledExactlyOnceWith(insertion_failure_message)
    }
  })
  it('does not insert a late upload after the page exits', async () => {
    const f = await fixture()
    for (const mount of mounted) mount()
    await vi.waitFor(() => expect(f.store.writable).toBe(true))
    await f.editing.upload_picks([upload_pick], f.insert_stml)
    for (const unmount of unmounted) unmount()
    f.start_uploads.mock.calls[0]![0][0]!.on_landed?.(landed_attachment)
    expect(f.insert_stml).not.toHaveBeenCalled()
    expect(f.toast.info).not.toHaveBeenCalled()
  })
  it('does not insert a late upload after a replacement editing session takes ownership', async () => {
    const f = await fixture()
    for (const mount of mounted) mount()
    await vi.waitFor(() => expect(f.store.writable).toBe(true))
    await f.editing.upload_picks([upload_pick], f.insert_stml)
    await fixture()
    f.start_uploads.mock.calls[0]![0][0]!.on_landed?.(landed_attachment)
    expect(f.insert_stml).not.toHaveBeenCalled()
    expect(f.toast.info).not.toHaveBeenCalled()
  })
  it('rejects attachment uploads before a story exists', async () => {
    const f = await fixture(null)
    await f.editing.upload_picks([upload_pick], f.insert_stml)
    expect(f.start_uploads).not.toHaveBeenCalled()
    expect(f.toast.error).toHaveBeenCalledWith('请先发布档案，再上传附件')
  })
})
