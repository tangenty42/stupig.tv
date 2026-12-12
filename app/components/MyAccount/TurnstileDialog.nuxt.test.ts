import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { expect, it, onTestFinished, vi } from 'vitest'
import { useCaptcha } from '~/composables/useCaptcha'
import TurnstileDialog from './TurnstileDialog.vue'

it('mounts a fresh challenge inside the dialog for every action and removes it on success', async () => {
  const render = vi.fn(() => 'widget')
  const remove = vi.fn()
  window.turnstile = { render, remove }
  const wrapper = await mountSuspended(TurnstileDialog, {
    attachTo: document.body,
    global: { stubs: { transition: false } },
  })
  const captcha = useCaptcha()
  onTestFinished(() => {
    captcha.cancel()
    wrapper.unmount()
    delete window.turnstile
  })
  expect(render).not.toHaveBeenCalled()
  for (const action of ['sms_login', 'login_phone'] as const) {
    const result = captcha.verify(action)
    await flushPromises()
    const [container, options] = vi.mocked(window.turnstile.render).mock.calls.at(- 1)!
    expect(container.closest('[role="dialog"]')).not.toBeNull()
    expect(options.action).toBe(action)
    options.callback('proof')
    await expect(result).resolves.toEqual({ turnstile_token: 'proof' })
    await flushPromises()
    expect(document.querySelector('.verification')).toBeNull()
  }
  expect(remove).toHaveBeenCalledTimes(2)
})
