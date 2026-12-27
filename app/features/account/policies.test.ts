import type { PolicyItem } from './policies'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { computed, effectScope, ref, shallowRef, watch } from 'vue'
import { TrpcApiError } from '~/composables/useTrpcClient'
import { useChoices } from './policies'

const item: PolicyItem = {
  key: 'story_visits', kind: 'sharing', id: '20', version: 2, content_hash: 'hash',
  title: '共享记录', summary: '', description: '', changes: [], effective_at: '2026-12-01T00:00:00Z',
  scope: { fields: '', audience: '', purpose: '', retention: '' },
  previous: '9', answer: 'accepted', answered_version: 2, valid: true, pending: false, paused: false,
}

function setup() {
  const user = ref({ id: 7 })
  const mutate = vi.fn()
  const receipt = vi.fn()
  const refresh = vi.fn()
  const error = vi.fn()
  const policies = { decide: { mutate }, withdraw: { mutate }, receipt: { mutate: receipt } }
  vi.stubGlobal('useApi', () => ({ policies }))
  vi.stubGlobal('useAuth', () => ({ user }))
  vi.stubGlobal('useMyToast', () => ({ error }))
  vi.stubGlobal('useState', () => ref(null))
  vi.stubGlobal('useNuxtApp', () => ({ isHydrating: false }))
  vi.stubGlobal('useSyncedState', (value: unknown) => value)
  vi.stubGlobal('useSyncedData', async () => ({ refresh }))
  for (const [name, value] of Object.entries({ computed, ref, shallowRef, watch }))
    vi.stubGlobal(name, value)
  for (const hook of ['onMounted', 'onUnmounted', 'onServerPrefetch'])
    vi.stubGlobal(hook, vi.fn())
  const scope = effectScope()
  onTestFinished(() => scope.stop())
  const choices = scope.run(useChoices)!
  choices.data.value = { user_id: 7, session: 'current', due: undefined, items: [item] }
  return { choices, user, mutate, receipt, refresh, error }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

it.each([new TrpcApiError('已变更', 409), { statusCode: 403 }, { data: { httpStatus: 400 } }])('refreshes a rejected decision without checking a receipt (%o)', async (failure) => {
  const { choices, mutate, receipt, refresh, error } = setup()
  mutate.mockRejectedValueOnce(failure)
  await expect(choices.answer(item, 'declined', 'settings')).resolves.toBe(false)
  expect(receipt).not.toHaveBeenCalled()
  expect(error).toHaveBeenCalledExactlyOnceWith(failure)
  expect(refresh).toHaveBeenCalledOnce()
  expect(choices.pending.value).toBe(false)
})

it.each([
  [new TrpcApiError('暂不可用', 503), 'withdrawn', true],
  [new TypeError('offline'), 'accepted', true],
  [new TrpcApiError('连接中断'), 'declined', false],
] as const)('checks the original submission and refreshes after an uncertain response (%o)', async (failure, answer, confirmed) => {
  const { choices, mutate, receipt, refresh, error } = setup()
  mutate.mockRejectedValueOnce(failure)
  receipt.mockResolvedValueOnce(confirmed ? '10' : null)
  await expect(choices.answer(item, answer, 'settings')).resolves.toBe(confirmed)
  expect(mutate).toHaveBeenCalledOnce()
  expect(receipt).toHaveBeenCalledExactlyOnceWith({ submission_id: mutate.mock.calls[0]![0].submission_id })
  expect(refresh).toHaveBeenCalledOnce()
  expect(error).toHaveBeenCalledTimes(confirmed ? 0 : 1)
  expect(choices.pending.value).toBe(false)
})

it('does not check an old submission under a new account', async () => {
  const { choices, user, mutate, receipt, error } = setup()
  mutate.mockRejectedValueOnce(new TypeError('offline'))
  const result = choices.answer(item, 'declined', 'settings')
  user.value = { id: 8 }
  await expect(result).resolves.toBe(false)
  expect(receipt).not.toHaveBeenCalled()
  expect(error).not.toHaveBeenCalled()
})

it('recovers from a failed UUID allocation and submits with getRandomValues alone', async () => {
  const { choices, mutate, receipt, error } = setup()
  const unavailable = new Error('random values unavailable')
  const getRandomValues = vi.fn(crypto.getRandomValues.bind(crypto)).mockImplementationOnce(() => {
    throw unavailable
  })
  vi.stubGlobal('crypto', { getRandomValues })
  await expect(choices.answer(item, 'withdrawn', 'settings')).resolves.toBe(false)
  expect(error).toHaveBeenCalledExactlyOnceWith(unavailable)
  expect(choices.pending.value).toBe(false)
  expect(mutate).not.toHaveBeenCalled()
  expect(receipt).not.toHaveBeenCalled()
  await expect(choices.answer(item, 'withdrawn', 'settings')).resolves.toBe(true)
  expect(mutate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ submission_id: expect.stringMatching(/^[a-f0-9-]{36}$/u) }))
})
