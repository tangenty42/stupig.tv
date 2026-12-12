// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { useCaptcha } from './useCaptcha'

const showing = ref(false)
const render = vi.fn()
const remove = vi.fn()
const container = document.createElement('div')
const config = { app: { captcha: { debug: false } }, turnstile: { siteKey: 'public' } }

beforeEach(() => {
  config.app.captcha.debug = false
  vi.stubGlobal('useRuntimeConfig', () => ({ public: config }))
  vi.stubGlobal('useState', () => showing)
  window.turnstile = { render: render.mockReset().mockReturnValue('widget'), remove: remove.mockReset() }
})

afterEach(() => {
  useCaptcha().cancel()
  delete window.turnstile
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('skips loading in development debug mode', async () => {
  config.app.captcha.debug = true
  await expect(useCaptcha().verify('register')).resolves.toBeUndefined()
  expect(showing.value).toBe(false)
  expect(render).not.toHaveBeenCalled()
})

it('binds the action and cleans up the widget before the next submission', async () => {
  const auth = useCaptcha()
  const dialog = useCaptcha()
  const result = auth.verify('login_password')
  expect(showing.value).toBe(true)
  dialog.mount_widget(container)
  dialog.mount_widget(container)
  await expect(auth.verify('register')).rejects.toThrow()
  expect(render).toHaveBeenCalledOnce()
  const options = render.mock.calls[0]![1]
  expect(options).toMatchObject({ sitekey: 'public', action: 'login_password' })
  options.callback('token')
  await expect(result).resolves.toEqual({ turnstile_token: 'token' })
  expect(showing.value).toBe(false)
  expect(remove).toHaveBeenCalledWith('widget')
  const next = auth.verify('register')
  options.callback('stale')
  dialog.cancel()
  await expect(next).rejects.toThrow('用户打断了施法')
})

it.each(['error-callback', 'timeout-callback', 'expired-callback', 'unsupported-callback'])('recovers from %s', async (event) => {
  const captcha = useCaptcha()
  const result = captcha.verify('sms_login')
  captcha.mount_widget(container)
  await Promise.resolve()
  render.mock.calls[0]![1][event]()
  await expect(result).rejects.toThrow()
  expect(showing.value).toBe(false)
  expect(remove).toHaveBeenCalledOnce()
})

it('unlocks even if the provider never responds', async () => {
  vi.useFakeTimers()
  const captcha = useCaptcha()
  const result = captcha.verify('login_phone')
  vi.advanceTimersByTime(120000)
  await expect(result).rejects.toThrow('超时')
  expect(showing.value).toBe(false)
})

it('only loads the explicit SDK on demand and retries a failed script', async () => {
  const sdk = window.turnstile
  delete window.turnstile
  const append = vi.spyOn(document.head, 'append').mockImplementation(() => {})
  const captcha = useCaptcha()
  expect(append).not.toHaveBeenCalled()
  const first = captcha.verify('register')
  captcha.mount_widget(container)
  const script = append.mock.calls[0]![0] as HTMLScriptElement
  expect(script.src).toBe('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit')
  script.dispatchEvent(new Event('error'))
  await expect(first).rejects.toThrow('加载失败')
  const second = captcha.verify('register')
  captcha.mount_widget(container)
  const retry = append.mock.calls[1]![0] as HTMLScriptElement
  window.turnstile = sdk
  retry.dispatchEvent(new Event('load'))
  await vi.waitFor(() => expect(render).toHaveBeenCalledOnce())
  render.mock.calls[0]![1].callback('new')
  await expect(second).resolves.toEqual({ turnstile_token: 'new' })
})
