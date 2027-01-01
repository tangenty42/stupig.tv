import type { ContentDraftSnapshot, DraftCommand, DraftResult } from '@shared/types/content-draft'
import { DraftUpgradeError } from '@shared/content-draft'
import { settings } from '@shared/settings'
import { createPinia, getActivePinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, ref, shallowRef, watch } from 'vue'
import { app_update_work } from '../../../app-update/work'
import { useStoryDraftStore } from './draft.store'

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
  return { id: 'a'.repeat(32), story_id: 7, source: 'main', draft_revision: 1, namespace_revision: 0, title_revision: 0,
    published_main_revision: 1, unpublished_changes: false, lease_epoch: 0, occupied: false, owned: false, lease_remaining_ms: 23000,
    updated_at: '2026-10-30T00:00:00Z', channel: 'content_draft:opaque', ... overrides }
}
const stores: ReturnType<typeof useStoryDraftStore>[] = []
async function fixture(overrides: Partial<ContentDraftSnapshot> = {}) {
  let snapshot = head(overrides)
  const get = vi.fn(async () => ({ snapshot: { ... snapshot } }))
  const acquire = vi.fn(async (_input: { id: string, expected_epoch: number, page_id: string, token: string }) => {
    snapshot = { ... snapshot, owned: true, occupied: true, lease_epoch: 1 }
    return { snapshot: { ... snapshot } }
  })
  const command = vi.fn(async (input: DraftCommand): Promise<DraftResult> => {
    snapshot = { ... snapshot, ... (input.source === undefined ? {} : { source: input.source, draft_revision: snapshot.draft_revision + 1, unpublished_changes: true }),
      ... (input.kind === 'release' ? { owned: false, occupied: false } : {}), ... (input.kind === 'publish' ? { unpublished_changes: false } : {}) }
    return { snapshot: { ... snapshot }, receipt: { seq: input.seq, kind: input.kind, ok: true } }
  })
  const store = useStoryDraftStore('a'.repeat(32))
  stores.push(store)
  const api = { get, acquire, command }
  const owner = store.configure(api, () => true)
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
    f.store.source = 'save this draft before refreshing'
    await expect(work.refresh(1000, reload)).resolves.toBeUndefined()
    expect(f.store.cloud?.source).toBe('save this draft before refreshing')
    expect(reload).toHaveBeenCalledOnce()

    reload.mockClear()
    f.store.recovery = 'lost editing access with local text'
    await expect(work.refresh(1000, reload)).resolves.toContain('恢复区')
    expect(reload).not.toHaveBeenCalled()
  })

  it('replays the original command when a different sequence is acknowledged', async () => {
    const f = await fixture()
    f.store.source = 'B'
    f.api.command.mockResolvedValueOnce({ snapshot: { ... f.head(), source: 'B' }, receipt: { seq: 9, kind: 'sync', ok: true } })
    await f.store.cycle()
    expect(f.store.unconfirmed_changes).toBe(true)
    await f.store.cycle()
    expect(f.api.command.mock.calls[1]).toEqual(f.api.command.mock.calls[0])
    expect(f.store.unconfirmed_changes).toBe(false)
  })

  it('saves a pending name and then the stable ID when the editor resolves it', async () => {
    const f = await fixture()
    const source = 'att://展示路径'
    f.store.set_reference_snapshot({ text: source, source, targets: [], problem: { from: 0, line: 1, message: '正在核对引用', pending: true } })
    f.store.source = source
    await f.store.flush_changes(new AbortController().signal)
    expect(f.store.cloud?.source).toBe(source)
    expect(f.store.unconfirmed_changes).toBe(false)
    f.store.set_reference_snapshot({ source: 'att-id://123', text: 'att-id://123', targets: [], problem: null })
    f.store.source = 'att-id://123'
    await f.store.flush_changes(new AbortController().signal)
    expect(f.api.command.mock.calls.map(([command]) => command.source)).toEqual([source, 'att-id://123'])
  })

  it('does not start a write after an aborted lease recheck', async () => {
    const f = await fixture()
    await vi.advanceTimersByTimeAsync(24000)
    f.store.source = 'B'
    const read = deferred<{ snapshot: ContentDraftSnapshot }>()
    f.api.get.mockReturnValueOnce(read.promise)
    const controller = new AbortController()
    const wait = f.store.flush_changes(controller.signal)
    expect(f.api.get).toHaveBeenLastCalledWith(expect.objectContaining({ lease: expect.anything() }))
    controller.abort()
    read.resolve({ snapshot: f.head() })
    await wait
    expect(f.api.command).not.toHaveBeenCalled()
    expect(f.store.unconfirmed_changes).toBe(true)
  })

  describe('flush_changes', () => {
    it('joins an in-flight save and immediately sends the newest text without waiting for the throttle', async () => {
      const f = await fixture()
      const reply = deferred<DraftResult>()
      f.api.command.mockReturnValueOnce(reply.promise)
      f.store.source = 'older input'
      const older = f.store.cycle()
      const sent = f.api.command.mock.calls[0]![0]
      f.store.source = 'newest input'
      const flushing = f.store.flush_changes(new AbortController().signal)
      expect(f.api.command).toHaveBeenCalledOnce()
      f.change({ source: 'older input', draft_revision: 2, unpublished_changes: true })
      reply.resolve({ snapshot: f.head(), receipt: { kind: 'sync', seq: sent.seq, ok: true } })
      await older
      await flushing
      expect(f.api.command.mock.calls.map(([input]) => ({ kind: input.kind, seq: input.seq, source: input.source }))).toEqual([
        { kind: 'sync', seq: 1, source: 'older input' },
        { kind: 'sync', seq: 2, source: 'newest input' },
      ])
      expect(f.store.cloud?.source).toBe('newest input')
      expect(f.store.unconfirmed_changes).toBe(false)
    })

    it.each(['sent', 'sent plus newer input'])('stops an aborted flush after the old receipt while accepting its late acknowledgement (%s)', async (local) => {
      const f = await fixture()
      const reply = deferred<DraftResult>()
      f.api.command.mockReturnValueOnce(reply.promise)
      f.store.source = 'sent'
      const older = f.store.cycle()
      const sent = f.api.command.mock.calls[0]![0]
      f.store.source = local
      const controller = new AbortController()
      const flushing = f.store.flush_changes(controller.signal)
      controller.abort()
      f.change({ source: 'sent', draft_revision: 2, unpublished_changes: true })
      reply.resolve({ snapshot: f.head(), receipt: { kind: 'sync', seq: sent.seq, ok: true } })
      await older
      await flushing
      expect(f.api.command).toHaveBeenCalledOnce()
      expect(f.store.cloud?.source).toBe('sent')
      expect(f.store.source).toBe(local)
      expect(f.store.unconfirmed_changes).toBe(local !== 'sent')
      expect(f.store.can_write_now()).toBe(true)
    })

    it('preserves the lease during a flush and releases only after the page is hidden', async () => {
      const f = await fixture()
      const may_write = f.store.capture_write_permit()
      f.store.source = 'saved before leaving'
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
      expect(f.store.recovery).toBeNull()
    })

    it.each(['\n', '\r\n'])('maps a rejected reference with %j line endings without resubmitting it', async (newline) => {
      const f = await fixture()
      f.store.source = `att-id://42${newline}引用`
      f.store.set_reference_snapshot({ source: f.store.source, text: '短\n引用', targets: [], problem: null,
        positions: [{ from: 0, to: 1, length: 11 }] })
      f.api.command.mockResolvedValueOnce({ snapshot: f.head(), receipt: { kind: 'sync', seq: 1, ok: false,
        error: 'validation_failed', message: 'E45：引用无效', diagnostic_from: f.store.source.indexOf('引用') } })
      await f.store.flush_changes(new AbortController().signal)
      expect(f.store.message).toBe('E45：引用无效')
      expect(f.store.diagnostic).toEqual({ from: 2, line: 2, message: 'E45：引用无效' })
      expect(f.store.unconfirmed_changes).toBe(true)
      await f.store.flush_changes(new AbortController().signal)
      expect(f.api.command).toHaveBeenCalledOnce()
      expect(f.api.command.mock.calls[0]![0]).not.toHaveProperty('confirm_reference_history')
      expect(f.store.can_write_now()).toBe(true)
    })

    it('retains an unknown save for an exact retry without releasing the lease', async () => {
      const f = await fixture()
      f.store.source = 'keep this input'
      f.api.command.mockRejectedValueOnce(new Error('Save reply lost'))
      await expect(f.store.flush_changes(new AbortController().signal)).rejects.toThrow('Save reply lost')
      const sent = f.api.command.mock.calls[0]![0]
      expect(f.store.source).toBe('keep this input')
      expect(f.store.unconfirmed_changes).toBe(true)
      expect(f.store.cloud?.owned).toBe(true)
      await f.store.flush_changes(new AbortController().signal)
      expect(f.api.command.mock.calls[1]![0]).toEqual(sent)
      expect(f.api.command.mock.calls.map(([input]) => input.kind)).toEqual(['sync', 'sync'])
      expect(f.store.unconfirmed_changes).toBe(false)
    })
  })

  it('syncs unresolved reference input, blocks publication and then saves the repair', async () => {
    const f = await fixture()
    const invalid = 'story-id://10/latest'
    f.store.set_reference_snapshot({ source: invalid, text: invalid, targets: [],
      problem: { from: 0, line: 1, message: '引用无效' } })
    f.store.source = invalid
    await f.store.cycle()
    expect(f.api.command.mock.calls[0]![0].source).toBe(invalid)
    expect(f.store.unconfirmed_changes).toBe(false)
    expect(await f.store.action('publish')).toBeUndefined()
    expect(f.api.command).toHaveBeenCalledOnce()
    f.store.set_reference_snapshot({ source: 'story-id://10', text: 'story-id://10', targets: [], problem: null })
    f.store.source = 'story-id://10'
    await f.store.flush_changes(new AbortController().signal)
    expect(f.api.command.mock.calls.at(- 1)?.[0].source).toBe('story-id://10')
  })

  it('recovers the exact unresolved source after takeover and includes it in the next release', async () => {
    const f = await fixture()
    const source = '<p>正文</p>\r\n<file-card src="att://" />'
    const snapshot = { source, text: source.replace('\r\n', '\n'), targets: [], problem: { from: 23, line: 2, message: '引用未完成' } }
    f.store.set_reference_snapshot(snapshot)
    f.store.source = source
    f.change({ source: '其他页面', owned: false, occupied: true, lease_epoch: 2 })
    f.api.command.mockResolvedValueOnce({ snapshot: f.head(), receipt: { seq: 1, kind: 'sync', ok: false, error: 'lease_lost' } })
    await f.store.cycle()
    expect(f.store.source).toBe('其他页面')
    expect(f.store.recovery).toBe(source)
    expect(f.store.restore_recovery()).toBe(false)
    f.change({ occupied: false })
    await f.store.cycle()
    expect(f.store.restore_recovery()).toBe(true)
    expect(f.store.source).toBe(source)
    f.store.set_reference_snapshot(snapshot)
    f.store.set_visible(false)
    await f.store.cycle()
    expect(f.api.command.mock.lastCall?.[0]).toMatchObject({ kind: 'release', source })
    expect(f.store.cloud?.source).toBe(source)
    expect(f.store.recovery).toBeNull()
    expect(f.store.unconfirmed_changes).toBe(false)
    f.store.set_visible(true)
    await f.store.cycle()
    expect(f.store.writable).toBe(true)
    expect(f.store.reference_problem).toEqual(snapshot.problem)
    expect(await f.store.action('publish')).toBeUndefined()
    expect(f.api.command.mock.lastCall?.[0].kind).toBe('release')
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
      f.store.source = `input${index}`
      await f.store.cycle()
      await vi.advanceTimersByTimeAsync(100)
    }
    expect(f.api.command.mock.calls.filter(([input]) => input.source !== undefined)).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1000)
    expect(f.api.command.mock.calls.filter(([input]) => input.source !== undefined)).toHaveLength(3)
    expect(f.api.command.mock.calls.at(- 1)![0].source).toBe('input11')
  })
  it('starts read only, acquires a server lease, and never touches local persistence', async () => {
    const f = await fixture()
    expect(f.store.writable).toBe(true)
    expect(f.api.acquire).toHaveBeenCalledOnce()
    f.store.source = 'input'
    await f.store.cycle()
    expect(f.store.source).toBe('input')
    expect(localStorage.getItem).not.toHaveBeenCalled()
    expect(localStorage.setItem).not.toHaveBeenCalled()
    expect(localStorage.removeItem).not.toHaveBeenCalled()
  })
  it('keeps ordinary relative links, CRLF and incomplete private tags verbatim during autosave', async () => {
    const f = await fixture()
    const source = '[file](relative.pdf)\r\n<good>unfinished'
    f.store.source = source
    await f.store.cycle()
    expect(f.api.command.mock.calls[0]![0].source).toBe(source)
  })
  it('only publishes after the latest input has been acknowledged', async () => {
    const f = await fixture()
    f.store.source = 'new text'
    await f.store.action('publish')
    expect(f.api.command.mock.calls.map(([input]) => input.kind)).toEqual(['sync', 'publish'])
    expect(f.api.command.mock.calls[1]![0]).toMatchObject({ expected_revision: 2, seq: 2 })
  })
  it.each([false, true])('accepts LF in a successful publish receipt without a raw editor patch (newer input: %s)', async (has_newer_input) => {
    const published = '---\ntitle: 示例\n---\n\n<p>正文</p>\n\n'
    const original = published.replaceAll('\n', '\r\n')
    const f = await fixture({ source: original, unpublished_changes: true })
    const reply = deferred<DraftResult>()
    f.api.command.mockReturnValueOnce(reply.promise)
    const publishing = f.store.action('publish')
    expect(f.api.command.mock.calls[0]?.[0]).toMatchObject({ kind: 'publish', seq: 1, expected_revision: 1 })
    const newer = published.replace('正文', '未发布的新输入')
    if (has_newer_input)
      f.store.source = newer
    f.change({ source: published, draft_revision: 2, published_main_revision: 2, unpublished_changes: false })
    reply.resolve({ snapshot: f.head(), receipt: { kind: 'publish', seq: 1, ok: true } })
    expect(await publishing).toBe(true)
    expect(f.store.cloud?.source).toBe(published)
    expect(f.store.source).toBe(has_newer_input ? newer : published)
    expect(f.store.unconfirmed_changes).toBe(has_newer_input)
  })
  it('discards unsaved input on published draft reset without uploading it again', async () => {
    const restored = 'published main'
    const f = await fixture({ story_id: 7, source: 'cloud draft', unpublished_changes: true })
    f.store.set_cycle_trigger(() => f.store.cycle())
    f.store.source = 'discard this unsaved input'
    const response = deferred<DraftResult>()
    f.api.command.mockReturnValueOnce(response.promise)
    const resetting = f.store.action('reset', 1)
    expect(f.store.writable).toBe(false)
    expect(f.api.command.mock.calls[0]![0]).toMatchObject({ kind: 'reset', seq: 1, expected_revision: 1 })
    expect(f.api.command.mock.calls[0]![0].source).toBeUndefined()
    f.change({ source: restored, draft_revision: 2, namespace_revision: 3, title_revision: 4, unpublished_changes: false })
    response.resolve({ snapshot: f.head(), receipt: { kind: 'reset', seq: 1, ok: true } })
    expect(await resetting).toBe(true)
    expect(f.store.source).toBe(restored)
    expect(f.store.unconfirmed_changes).toBe(false)
    expect(f.store.unpublished_changes).toBe(false)
    await vi.advanceTimersByTimeAsync(settings.app.content.draft.saveThrottleMs)
    await f.store.cycle()
    expect(f.api.command).toHaveBeenCalledTimes(2)
    expect(f.api.command.mock.calls[1]![0]).toMatchObject({ kind: 'sync', seq: 2 })
    expect(f.api.command.mock.calls[1]![0].source).toBeUndefined()
  })
  it('retains local input when reset is rejected because the snapshot changed', async () => {
    const f = await fixture()
    f.store.source = 'keep this unsaved input'
    f.api.command.mockResolvedValueOnce({ snapshot: { ... f.head(), source: 'new cloud draft', draft_revision: 2 },
      receipt: { kind: 'reset', seq: 1, ok: false, error: 'snapshot_changed' } })
    expect(await f.store.action('reset', 1)).toBe(false)
    expect(f.store.source).toBe('keep this unsaved input')
    expect(f.store.dirty).toBe(true)
  })
  it('applies a successful reset receipt after retrying a lost response', async () => {
    const f = await fixture()
    f.store.source = 'discard after confirmation'
    f.api.command.mockRejectedValueOnce(new Error('Reset reply lost'))
    await expect(f.store.action('reset')).rejects.toThrow('Reset reply lost')
    expect(f.store.source).toBe('discard after confirmation')
    expect(f.store.writable).toBe(false)
    f.api.command.mockResolvedValueOnce({ snapshot: { ... f.head(), draft_revision: 2 }, receipt: { kind: 'reset', seq: 1, ok: true } })
    await f.store.cycle()
    expect(f.api.command.mock.calls[1]![0]).toEqual(f.api.command.mock.calls[0]![0])
    expect(f.store.source).toBe('main')
    expect(f.store.dirty).toBe(false)
    await f.store.cycle()
    expect(f.api.command.mock.calls[2]![0].source).toBeUndefined()
  })
  it.each([
    ['sync', 'sent', null],
    ['sync', '', null],
    ['sync', 'newer', 'newer'],
    ['sync', 'main', 'main'],
    ['reset', 'sent', null],
    ['reset', 'newer', 'newer'],
    ['reset', 'main', 'main'],
  ] as const)('settles a replayed %s after expiry and recovers only later input (%j)', async (kind, local, recovery) => {
    const f = await fixture()
    const request = deferred<DraftResult>()
    f.api.command.mockReturnValueOnce(request.promise)
    f.store.source = local === '' ? '' : 'sent'
    const original = kind === 'sync' ? f.store.cycle() : f.store.action('reset')
    const sent = f.api.command.mock.calls[0]![0]
    f.store.source = local
    request.reject(new Error('lost reply'))
    await expect(original).rejects.toThrow('lost reply')
    await vi.advanceTimersByTimeAsync(24000)

    const source = kind === 'sync' ? sent.source! : 'published'
    f.change({ owned: false, occupied: false, lease_remaining_ms: 0, source, draft_revision: 2 })
    f.api.command.mockResolvedValueOnce({ snapshot: f.head(), receipt: { kind, seq: sent.seq, ok: true } })
    await f.store.cycle()
    expect(f.api.command.mock.calls[1]![0]).toEqual(sent)
    expect(f.store.writable).toBe(false)
    expect(f.store.source).toBe(source)
    expect(f.store.unconfirmed_changes).toBe(false)
    expect(f.store.recovery).toBe(recovery)
  })
  it.each([
    { kind: 'sync', seq: 2, ok: true },
    { kind: 'reset', seq: 1, ok: true },
    { kind: 'sync', seq: 1, ok: false, error: 'validation_failed' },
  ] as const)('keeps input on expiry without a matching successful save receipt ($kind, $seq, $ok)', async (receipt) => {
    const f = await fixture()
    f.store.source = 'unconfirmed'
    f.api.command.mockResolvedValueOnce({ snapshot: head({ source: 'unconfirmed' }), receipt })
    await f.store.cycle()
    expect(f.store.writable).toBe(false)
    expect(f.store.recovery).toBe('unconfirmed')
  })
  it('keeps a later local change when a reset succeeds with the lease still owned', async () => {
    const f = await fixture()
    const request = deferred<DraftResult>()
    f.api.command.mockReturnValueOnce(request.promise)
    f.store.source = 'discard'
    const original = f.store.action('reset')
    f.store.source = 'keep'
    request.resolve({ snapshot: { ... f.head(), source: 'published' }, receipt: { kind: 'reset', seq: 1, ok: true } })
    expect(await original).toBe(true)
    expect(f.store.source).toBe('keep')
    expect(f.store.unconfirmed_changes).toBe(true)
    expect(f.store.recovery).toBeNull()
  })
  it('ignores a reset response from an earlier page session', async () => {
    const f = await fixture()
    f.store.source = 'old page input'
    const response = deferred<DraftResult>()
    f.api.command.mockReturnValueOnce(response.promise)
    const resetting = f.store.action('reset')
    f.store.configure(f.api, () => true)
    await f.store.open({ id: f.head().id })
    f.store.source = 'new page input'
    response.resolve({ snapshot: { ... f.head(), draft_revision: 2 }, receipt: { kind: 'reset', seq: 1, ok: true } })
    await resetting
    expect(f.store.source).toBe('new page input')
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
    expect(f.store.source).toBe('')
  })

  it('removes an unpublished draft on discard without uploading local input or recreating a template', async () => {
    const f = await fixture({ story_id: null, unpublished_changes: true })
    f.store.source = 'discard this unsaved input'
    f.api.command.mockResolvedValueOnce({ snapshot: null, receipt: { kind: 'reset', seq: 1, ok: true } })
    expect(await f.store.action('reset', 1)).toBe(true)
    expect(f.api.command.mock.calls[0]![0]).toMatchObject({ kind: 'reset', expected_revision: 1 })
    expect(f.api.command.mock.calls[0]![0].source).toBeUndefined()
    expect(f.store.removed).toBe(true)
    expect(f.store.cloud).toBeNull()
    expect(f.store.source).toBe('')
    await vi.advanceTimersByTimeAsync(settings.app.content.draft.saveThrottleMs)
    await f.store.cycle()
    expect(f.api.command).toHaveBeenCalledOnce()
  })
  it('retains input typed after a save snapshot was sent', async () => {
    const f = await fixture()
    const response = deferred<DraftResult>()
    f.api.command.mockReturnValueOnce(response.promise)
    f.store.source = 'sent'
    const pending = f.store.cycle()
    f.store.source = 'sent and more'
    response.resolve({ snapshot: head({ owned: true, occupied: true, lease_epoch: 1, source: 'sent', draft_revision: 2 }), receipt: { kind: 'sync', seq: 1, ok: true } })
    await pending
    expect(f.store.source).toBe('sent and more')
    expect(f.store.dirty).toBe(true)
  })
  it('sends an empty source when clearing a draft and omits source on the next keepalive', async () => {
    const f = await fixture()
    f.store.source = ''
    await f.store.cycle()
    expect(f.api.command.mock.calls[0]![0]).toMatchObject({ kind: 'sync', source: '' })
    expect(f.store.cloud?.source).toBe('')
    await f.store.cycle()
    expect(f.api.command.mock.calls[1]![0]).not.toHaveProperty('source')
  })
  it('keeps local and recovery text when a save encounters an incompatible server', async () => {
    const f = await fixture()
    const flight = deferred<DraftResult>()
    f.api.command.mockReturnValueOnce(flight.promise)
    f.store.recovery = '另一份恢复区内容'
    f.store.source = '正在提交'
    const saving = f.store.cycle()
    f.store.source = '提交期间继续输入'
    flight.reject(new DraftUpgradeError())
    await expect(saving).rejects.toBeInstanceOf(DraftUpgradeError)
    expect(f.store.writable).toBe(false)
    expect(f.store.unconfirmed_changes).toBe(true)
    expect(f.store.message).toContain('刷新')

    f.api.get.mockClear()
    f.api.acquire.mockClear()
    f.store.set_visible(false)
    f.store.set_visible(true)
    await f.store.cycle()
    await f.store.flush_changes(new AbortController().signal)
    await vi.advanceTimersByTimeAsync(30000)
    expect(f.api.command).toHaveBeenCalledOnce()
    expect(f.api.get).not.toHaveBeenCalled()
    expect(f.api.acquire).not.toHaveBeenCalled()
    expect(f.store.cloud?.source).toBe('main')
    expect(f.store.source).toBe('提交期间继续输入')
    expect(f.store.recovery).toBe('另一份恢复区内容')
    const reload = vi.fn()
    await app_update_work(getActivePinia()!).refresh(1000, reload)
    expect(reload).not.toHaveBeenCalled()
  })
  it('clears the connection warning after a successful retry of a clean keepalive', async () => {
    const f = await fixture()
    const disconnect = '连接中断，已暂停编辑'
    f.api.command.mockRejectedValueOnce(new Error(disconnect))

    await expect(f.store.cycle()).rejects.toThrow(disconnect)
    const keepalive = f.api.command.mock.calls[0]![0]
    expect(keepalive.kind).toBe('sync')
    expect(keepalive.source).toBeUndefined()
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
    f.store.source = 'first'
    await expect(f.store.cycle()).rejects.toThrow('Response lost')
    expect(f.store.writable).toBe(false)
    f.store.source = 'first plus newer input'
    await f.store.cycle()
    expect(f.api.command.mock.calls[1]![0]).toEqual(f.api.command.mock.calls[0]![0])
    expect(f.store.source).toBe('first plus newer input')
    await vi.advanceTimersByTimeAsync(settings.app.content.draft.saveThrottleMs)
    await f.store.cycle()
    expect(f.api.command.mock.calls[2]![0]).toMatchObject({ seq: 2, source: 'first plus newer input' })
  })
  it('blocks old callbacks when the same store is reopened', async () => {
    const f = await fixture()
    const response = deferred<DraftResult>()
    f.api.command.mockReturnValueOnce(response.promise)
    f.store.source = 'old input'
    const old = f.store.cycle()
    f.store.configure(f.api, () => true)
    response.resolve({ snapshot: head({ owned: true, source: 'old result' }), receipt: { seq: 1, kind: 'sync', ok: true } })
    await old
    expect(f.store.source).toBe('')
    expect(f.store.cloud).toBeNull()
    expect(f.store.owns(f.owner)).toBe(false)
  })
  it('moves unconfirmed input to a read only recovery area after takeover', async () => {
    const f = await fixture()
    f.store.source = 'unconfirmed'
    f.api.command.mockResolvedValueOnce({ snapshot: head({ source: 'other editor', lease_epoch: 2, occupied: true }), receipt: { seq: 1, kind: 'sync', ok: false, error: 'lease_lost' } })
    await f.store.cycle()
    expect(f.store.recovery).toBe('unconfirmed')
    expect(f.store.source).toBe('other editor')
    expect(f.store.writable).toBe(false)
    f.store.clear()
    expect(f.store.recovery).toBeNull()
  })
  it('restores an unconfirmed clear after takeover and syncs the empty draft', async () => {
    const f = await fixture()
    f.store.source = ''
    f.change({ source: 'other editor', lease_epoch: 2, occupied: true, owned: false })
    f.api.command.mockResolvedValueOnce({ snapshot: f.head(), receipt: { seq: 1, kind: 'sync', ok: false, error: 'lease_lost' } })
    await f.store.cycle()
    expect(f.store.source).toBe('other editor')
    expect(f.store.recovery).toBe('')
    expect(f.store.restore_recovery()).toBe(false)
    f.change({ occupied: false })
    await f.store.cycle()
    expect(f.store.restore_recovery()).toBe(true)
    expect(f.store.source).toBe('')
    expect(f.store.recovery).toBeNull()
    await f.store.flush_changes(new AbortController().signal)
    expect(f.api.command.mock.lastCall?.[0]).toMatchObject({ kind: 'sync', source: '' })
    expect(f.store.unconfirmed_changes).toBe(false)
  })
  it('preserves a reverted input if editing rights are lost before its pending save resolves', async () => {
    const f = await fixture()
    const response = deferred<DraftResult>()
    f.api.command.mockReturnValueOnce(response.promise)
    f.store.source = 'sent'
    const saving = f.store.cycle()
    f.store.source = 'main'
    response.resolve({ snapshot: head({ source: 'other editor', lease_epoch: 2, occupied: true }), receipt: { seq: 1, kind: 'sync', ok: false, error: 'lease_lost' } })
    await saving
    expect(f.store.recovery).toBe('main')
    expect(f.store.source).toBe('other editor')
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
  it('retries a late failed save before releasing the newest hidden-page text', async () => {
    const f = await fixture()
    const reply = deferred<DraftResult>()
    f.api.command.mockReturnValueOnce(reply.promise)
    f.store.source = 'older input'
    const saving = f.store.cycle()
    const failed_save = expect(saving).rejects.toThrow('Late transport failure')
    const sent = f.api.command.mock.calls[0]![0]
    f.store.source = 'newest input'
    f.store.set_visible(false)
    const releasing = f.store.cycle()
    expect(f.api.command).toHaveBeenCalledOnce()
    reply.reject(new Error('Late transport failure'))
    await failed_save
    await releasing
    expect(f.api.command).toHaveBeenCalledTimes(3)
    expect(f.api.command.mock.calls[1]![0]).toEqual(sent)
    expect(f.api.command.mock.calls[2]![0]).toMatchObject({ kind: 'release', seq: 2, source: 'newest input', lease: sent.lease })
    expect(f.store.cloud?.source).toBe('newest input')
    expect(f.store.cloud?.owned).toBe(false)
    expect(f.store.unconfirmed_changes).toBe(false)
    expect(f.store.recovery).toBeNull()
  })

  it('does not let an old hidden session release or refresh the same store after reopening', async () => {
    const previous = await fixture()
    const reply = deferred<DraftResult>()
    previous.api.command.mockReturnValueOnce(reply.promise)
    previous.store.source = 'old session input'
    const saving = previous.store.cycle()
    previous.store.set_visible(false)
    const releasing = previous.store.cycle()
    const current = await fixture({ source: 'reopened session' })
    expect(current.store).toBe(previous.store)
    expect(current.store.owns(previous.owner)).toBe(false)
    reply.reject(new Error('Old session transport failure'))
    await saving
    await releasing
    expect(current.api.command).not.toHaveBeenCalled()
    expect(current.api.acquire).toHaveBeenCalledOnce()
    expect(current.store.source).toBe('reopened session')
    expect(current.store.cloud?.owned).toBe(true)
    expect(current.store.can_write_now()).toBe(true)
    expect(current.store.owns(current.owner)).toBe(true)
    expect(current.store.recovery).toBeNull()
  })

  it('keeps editing locked when a save finishes between a quick return and the release receipt', async () => {
    const f = await fixture()
    const save = deferred<DraftResult>()
    const release = deferred<DraftResult>()
    f.api.command.mockReturnValueOnce(save.promise).mockReturnValueOnce(release.promise)
    f.store.source = 'B'
    const saving = f.store.cycle()
    f.store.set_visible(false)
    f.store.set_visible(true)
    const handing_over = f.store.cycle()
    save.resolve({ snapshot: { ... f.head(), source: 'B' }, receipt: { kind: 'sync', seq: 1, ok: true } })
    await saving
    await vi.advanceTimersByTimeAsync(0)
    expect(f.api.command.mock.lastCall?.[0].kind).toBe('release')
    expect(f.store.can_write_now()).toBe(false)
    expect(f.store.writable).toBe(false)
    f.change({ owned: false, occupied: true, source: 'C', lease_epoch: 2 })
    release.resolve({ snapshot: { ... f.head(), occupied: false }, receipt: { kind: 'release', seq: 2, ok: true } })
    await handing_over
    await f.store.cycle()
    expect(f.store.source).toBe('C')
    expect(f.store.writable).toBe(false)
  })

  it('closes input before sending the final snapshot and release together', async () => {
    const f = await fixture()
    f.store.source = 'last input'
    f.store.set_visible(false)
    expect(f.store.writable).toBe(false)
    await f.store.cycle()
    expect(f.api.command.mock.calls.at(- 1)![0]).toMatchObject({ kind: 'release', source: 'last input' })
    expect(f.store.cloud?.source).toBe('last input')
    expect(f.store.recovery).toBeNull()
  })
  it.each([
    ['later input', 1],
    ['sent', 2],
  ] as const)('keeps local text %s when release receipt %i does not confirm that text', async (local, receipt_seq) => {
    const f = await fixture()
    const reply = deferred<DraftResult>()
    f.api.command.mockReturnValueOnce(reply.promise)
    f.store.source = 'sent'
    f.store.set_visible(false)
    f.store.source = local
    reply.resolve({ snapshot: head({ source: 'sent' }), receipt: { kind: 'release', seq: receipt_seq, ok: true } })
    await f.store.cycle()
    expect(f.store.recovery).toBe(local)
  })
  it('keeps local text when a lost release response cannot be confirmed after takeover', async () => {
    const f = await fixture()
    f.api.command.mockRejectedValueOnce(new Error('release response lost'))
    f.store.source = 'sent'
    f.store.set_visible(false)
    await f.store.cycle()
    const release = f.api.command.mock.calls[0]![0]
    f.api.command.mockResolvedValueOnce({ snapshot: head({ source: 'other editor', lease_epoch: 2, occupied: true }),
      receipt: { kind: 'release', seq: release.seq, ok: false, error: 'lease_lost' } })
    f.store.set_visible(true)
    await f.store.cycle()
    expect(f.api.command.mock.calls[1]![0]).toEqual(release)
    expect(f.store.recovery).toBe('sent')
    expect(f.store.source).toBe('other editor')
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
})

it('does not resend previously rejected draft text as part of a release', async () => {
  const f = await fixture()
  f.store.source = 'invalid'
  f.api.command.mockResolvedValueOnce({ snapshot: f.head(), receipt: { seq: 1, kind: 'sync', ok: false, error: 'validation_failed', message: 'error' } })
  await f.store.flush_changes(new AbortController().signal)
  expect(f.store.unconfirmed_changes).toBe(true)
  f.api.command.mockImplementationOnce(async input => ({
    snapshot: input.source ? f.head() : { ... f.head(), owned: false, occupied: false },
    receipt: { seq: 2, kind: 'release', ok: input.source === undefined },
  }))
  f.store.set_visible(false)
  await f.store.cycle()
  expect(f.api.command.mock.calls.map(([c]) => [c.kind, c.source])).toEqual([['sync', 'invalid'], ['release', undefined]])
  expect(f.store.recovery).toBe('invalid')
})

it('saves the latest input when an immediate flush joins an ordinary throttled wake', async () => {
  const f = await fixture()
  f.store.source = 'B'
  await f.store.cycle()
  f.store.source = 'C'
  const ordinary = f.store.cycle()
  const force = f.store.flush_changes(new AbortController().signal)
  await Promise.all([ordinary, force])
  expect(f.store.cloud?.source).toBe('C')
})

it('hands over without text if the release itself receives the first validation failure', async () => {
  const f = await fixture()
  f.store.source = 'invalid'
  f.api.command.mockResolvedValueOnce({ snapshot: f.head(), receipt: { seq: 1, kind: 'release', ok: false, error: 'validation_failed' } })
  f.store.set_visible(false)
  await f.store.cycle()
  expect(f.api.command.mock.calls.map(([c]) => [c.seq, c.kind, c.source])).toEqual([[1, 'release', 'invalid'], [2, 'release', undefined]])
  expect(f.store.recovery).toBe('invalid')
  expect(f.store.cloud?.owned).toBe(false)
})
