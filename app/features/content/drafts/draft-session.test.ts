import type { SaveOutcome } from './draft-session'
import { settings } from '@shared/settings'
import { afterEach, expect, it, vi } from 'vitest'
import { draft_leave_guard, flush_draft_before_leaving } from './draft-leave'
import { draft_scheduler } from './draft-session'

const { saveThrottleMs } = settings.app.content.draft

afterEach(() => {
  vi.useRealTimers()
})

it('cancels a leave while saving without reopening the dialog or sharing the old attempt', async () => {
  let finish!: () => void
  let dirty = true
  const guard = draft_leave_guard({
    dirty: () => dirty,
    flush: () => new Promise<void>((resolve) => { finish = resolve }),
    revision: () => 0,
    timeout: 500,
  })
  const old = guard.check()
  guard.finish(false)
  finish()
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(guard.visible.value).toBe(false)
  dirty = false
  expect(guard.check()).toBe(true)
  await expect(old).resolves.toBe(false)
})

it('invalidates a leave confirmation when input changes while the dialog is open', async () => {
  let serial = 0
  const guard = draft_leave_guard({
    dirty: () => true, flush: async () => {}, revision: () => serial, timeout: 500,
  })
  const leave = guard.check()
  await vi.waitFor(() => expect(guard.visible.value).toBe(true))
  serial ++
  guard.finish(true)
  await expect(leave).resolves.toBe(false)
})

function editor() {
  vi.useFakeTimers()
  const state = { local: 'A', cloud: 'A', writable: true }
  const pending = Promise.withResolvers<SaveOutcome>()
  const advance = vi.fn(async (): Promise<SaveOutcome> => {
    state.cloud = state.local
    return 'confirmed'
  }).mockImplementationOnce(async () => {
    const text = state.local
    const outcome = await pending.promise
    if (outcome === 'confirmed')
      state.cloud = text
    return outcome
  })
  const session = draft_scheduler<SaveOutcome>({
    dirty: (): boolean => state.cloud !== state.local || !! session.pending(),
    allowed: () => state.writable,
    advance: () => {
      session.started()
      return advance()
    },
    outcome: result => result,
  })
  state.local = 'B'
  session.schedule()
  return { advance, state, pending, session }
}

it('starts immediately, joins overlapping waits and saves the latest input exactly once', async () => {
  const { session, advance, state, pending } = editor()
  await vi.advanceTimersByTimeAsync(0)
  expect(advance).toHaveBeenCalledOnce()
  state.local = 'C'
  session.schedule()
  await vi.advanceTimersByTimeAsync(1)
  expect(advance).toHaveBeenCalledOnce()
  state.local = 'A'
  const waits = [session.flush(new AbortController().signal), session.flush(new AbortController().signal)]
  pending.resolve('confirmed')
  await Promise.all(waits)
  expect(advance).toHaveBeenCalledTimes(2)
  expect(state.cloud).toBe('A')
})

it('keeps the same save deadline while typing and sends the latest source', async () => {
  const { session, advance, state, pending } = editor()
  pending.resolve('confirmed')
  await vi.advanceTimersByTimeAsync(0)
  expect(state.cloud).toBe('B')
  state.local = 'C'
  session.schedule()
  await vi.advanceTimersByTimeAsync(saveThrottleMs - 1)
  state.local = 'D'
  session.schedule()
  expect(advance).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(1)
  expect(advance).toHaveBeenCalledTimes(2)
  expect(state.cloud).toBe('D')
})

it('allows ordinary autosave after timeout without letting the old waiter send C', async () => {
  const { session, advance, state, pending } = editor()
  const wait = flush_draft_before_leaving(session.flush, 50)
  state.local = 'C'
  await vi.advanceTimersByTimeAsync(50)
  expect(await wait).toBe('timeout')
  pending.resolve('confirmed')
  await vi.advanceTimersByTimeAsync(saveThrottleMs - 50 - 1)
  expect(advance).toHaveBeenCalledOnce()
  expect(state.cloud).toBe('B')
  await vi.advanceTimersByTimeAsync(1)
  expect(state.cloud).toBe('C')
})

it.each(['blocked', 'resync', 'rejected', 'reset'] as const)('stops forced saving on %s', async (result) => {
  const { session, advance, pending, state } = editor()
  const wait = session.flush(new AbortController().signal)
  state.local = 'C'
  if (result === 'reset')
    session.reset()
  pending.resolve(result === 'reset' ? 'confirmed' : result)
  await wait
  expect(advance).toHaveBeenCalledOnce()
})
