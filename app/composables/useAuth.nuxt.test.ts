import type { LoginUser } from './useAuth'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { defineComponent, ref } from 'vue'
import { useAuth } from './useAuth'

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  broadcast_logout: vi.fn(),
  login_generation: 0,
  info: vi.fn(),
  error: vi.fn(),
  dead: vi.fn(),
  reload: vi.fn(),
}))
const user = ref<LoginUser | null>(null)
mockNuxtImport('$fetch', () => mocks.request)
mockNuxtImport('useCookie', () => () => user)
mockNuxtImport('useDataSync', () => () => ({
  broadcast_logout: mocks.broadcast_logout,
  login_generation: () => mocks.login_generation,
  broadcast_login: () => mocks.login_generation ++,
}))
mockNuxtImport('useMyToast', () => () => ({ info: mocks.info, error: mocks.error, dead: mocks.dead }))
mockNuxtImport('reloadNuxtApp', () => mocks.reload)

const LogoutActions = defineComponent({
  setup: useAuth,
  template: '<div><button @click="logout">退出</button><button @click="handle_remote_logout(1)">收到退出通知</button><button @click="handle_session_expired">会话失效</button></div>',
})

beforeEach(() => {
  mocks.login_generation = 0
  user.value = { id: 1, username: '测试账号', phone: '10000000000', avatar_file: null, avatar_version: null, is_verified: false }
  mocks.request.mockResolvedValue(undefined)
})

afterEach(() => {
  vi.clearAllMocks()
})

it('keeps the farewell order and forces an identity reload even after a recent reload', async () => {
  const wrapper = await mountSuspended(LogoutActions)
  onTestFinished(() => wrapper.unmount())

  await wrapper.get('button').trigger('click')
  await flushPromises()
  expect(user.value).toBeNull()
  expect(mocks.request).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('/trpc/auth.logout'), expect.objectContaining({ method: 'POST' }))
  expect(mocks.broadcast_logout).toHaveBeenCalledExactlyOnceWith(1)
  expect(mocks.info).toHaveBeenCalledWith('再见！Ciao~')
  expect(mocks.info.mock.invocationCallOrder[0]).toBeLessThan(mocks.dead.mock.invocationCallOrder[0]!)
  expect(mocks.dead.mock.invocationCallOrder[0]).toBeLessThan(mocks.reload.mock.invocationCallOrder[0]!)
  expect(mocks.reload).toHaveBeenCalledExactlyOnceWith({ force: true })
})

it.each([new TypeError('offline'), { statusCode: 503 }, { status: 403 }])('keeps the current login and allows retry after logout fails (%#)', async (cause) => {
  const wrapper = await mountSuspended(LogoutActions)
  onTestFinished(() => wrapper.unmount())
  mocks.request.mockRejectedValueOnce(cause)
  const login = user.value
  await wrapper.get('button').trigger('click')
  await flushPromises()
  expect(user.value).toBe(login)
  expect(mocks.error).toHaveBeenCalledExactlyOnceWith('退出登录失败，请重试')
  expect(mocks.info).not.toHaveBeenCalled()
  expect(mocks.broadcast_logout).not.toHaveBeenCalled()
  expect(mocks.dead).not.toHaveBeenCalled()
  expect(mocks.reload).not.toHaveBeenCalled()

  await wrapper.get('button').trigger('click')
  await flushPromises()
  expect(mocks.request).toHaveBeenCalledTimes(2)
  expect(user.value).toBeNull()
  expect(mocks.broadcast_logout).toHaveBeenCalledExactlyOnceWith(1)
  expect(mocks.info).toHaveBeenCalledOnce()
})

it('clears an already expired session on an explicit 401 without a farewell or another POST', async () => {
  const wrapper = await mountSuspended(LogoutActions)
  onTestFinished(() => wrapper.unmount())
  mocks.request.mockRejectedValueOnce({ status: 401 })
  await wrapper.get('button').trigger('click')
  await flushPromises()
  expect(mocks.request).toHaveBeenCalledOnce()
  expect(user.value).toBeNull()
  expect(mocks.broadcast_logout).toHaveBeenCalledExactlyOnceWith(1)
  expect(mocks.error).not.toHaveBeenCalled()
  expect(mocks.info).not.toHaveBeenCalled()
  expect(mocks.reload).toHaveBeenCalledExactlyOnceWith({ force: true })
})

it('expires the local identity without posting a second logout or showing a farewell', async () => {
  const wrapper = await mountSuspended(LogoutActions)
  onTestFinished(() => wrapper.unmount())
  await wrapper.findAll('button')[2]!.trigger('click')
  expect(user.value).toBeNull()
  expect(mocks.request).not.toHaveBeenCalled()
  expect(mocks.info).not.toHaveBeenCalled()
  expect(mocks.broadcast_logout).toHaveBeenCalledExactlyOnceWith(1)
  expect(mocks.reload).toHaveBeenCalledExactlyOnceWith({ force: true })
})

it.each([200, 401, 503])('leaves a newer login to the same account alone when logout returns %i', async (status) => {
  const wrapper = await mountSuspended(LogoutActions)
  onTestFinished(() => wrapper.unmount())
  let finish!: () => void
  mocks.request.mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
    finish = () => status === 200 ? resolve() : reject(Object.assign(new Error('logout failed'), { status }))
  }))
  await wrapper.get('button').trigger('click')
  wrapper.vm.apply_auth({ user: { ... user.value!, is_admin: false } })
  finish()
  await flushPromises()
  expect(user.value?.id).toBe(1)
  expect(mocks.error).not.toHaveBeenCalled()
  expect(mocks.broadcast_logout).not.toHaveBeenCalled()
  expect(mocks.reload).not.toHaveBeenCalled()
})

it('keeps the new account when a different account logs out in another tab', async () => {
  const wrapper = await mountSuspended(LogoutActions)
  onTestFinished(() => wrapper.unmount())
  user.value = { ... user.value!, id: 2 }
  await wrapper.findAll('button')[1]!.trigger('click')
  expect(user.value?.id).toBe(2)
  expect(mocks.reload).not.toHaveBeenCalled()
})

it('forces the remote logout reload and ignores a repeated notification', async () => {
  const wrapper = await mountSuspended(LogoutActions)
  onTestFinished(() => wrapper.unmount())
  const remote = wrapper.findAll('button')[1]!
  await remote.trigger('click')
  await remote.trigger('click')
  expect(user.value).toBeNull()
  expect(mocks.info).not.toHaveBeenCalled()
  expect(mocks.reload).toHaveBeenCalledExactlyOnceWith({ force: true })
})
