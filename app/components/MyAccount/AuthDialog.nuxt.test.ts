import type { AuthResult } from '@shared/types/auth'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { DOMWrapper, flushPromises } from '@vue/test-utils'
import SelectButton from 'primevue/selectbutton'
import Tabs from 'primevue/tabs'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import AuthDialog from './AuthDialog.vue'

const mocks = vi.hoisted(() => ({
  register: vi.fn(),
  terms: vi.fn(),
  login_with_phone: vi.fn(),
  set_initial_password: vi.fn(),
  apply_auth: vi.fn(),
}))
vi.mock('~/composables/useApi', async importOriginal => ({
  ... await importOriginal<typeof import('~/composables/useApi')>(),
  useApi: () => ({
    policies: { getPublic: { query: mocks.terms } },
    auth: {
      register: mocks.register,
      login_with_phone: mocks.login_with_phone,
      get_otp_cooldown: async () => ({ next_available_at: null, channels: { phone: null, identity: null } }),
    },
    profile: { set_initial_password: mocks.set_initial_password },
  }),
}))
const active_user = ref<AuthResult['user'] | null>(null)
mockNuxtImport('useAuth', () => () => ({ user: active_user, apply_auth: mocks.apply_auth }))
mockNuxtImport('useCaptcha', () => () => ({ verify: async () => ({ turnstile_token: 'verified' }), showing: ref(false) }))
mockNuxtImport('useMyToast', () => () => ({ ok: vi.fn(), error: vi.fn(), info: vi.fn() }))
mockNuxtImport('useDataSync', () => () => ({ subscribe: () => () => {} }))

const user: AuthResult['user'] = {
  id: 7,
  username: 'user',
  phone: '13800000000',
  avatar_file: null,
  avatar_version: null,
  is_verified: false,
  is_admin: false,
  permissions: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  active_user.value = null
  mocks.apply_auth.mockImplementation((result: AuthResult) => {
    active_user.value = result.user
  })
})

it('only registers against the displayed version and keeps inputs when terms change', async () => {
  const first = { id: '10', version: 1, content_hash: 'first' }
  const second = { id: '11', version: 2, content_hash: 'second' }
  const pending = Promise.withResolvers<never>()
  mocks.terms.mockRejectedValueOnce(new Error('offline')).mockReturnValueOnce(pending.promise).mockResolvedValueOnce(first).mockResolvedValue(second)
  mocks.register.mockResolvedValue({ user })
  const wrapper = await mountSuspended(AuthDialog, {
    attachTo: document.body,
    props: { visible: true },
    global: { stubs: { transition: false, MyIcon: true } },
  })
  onTestFinished(() => wrapper.unmount())
  const body = new DOMWrapper(document.body)
  const switch_tab = async (tab: string) => {
    wrapper.getComponent(Tabs).vm.$emit('update:value', tab)
    await nextTick()
  }
  await switch_tab('register')
  const retry = () => body.get('[role="status"] button')
  const message = () => body.get('[role="status"] p').text()
  await vi.waitFor(() => expect(message()).toBeTruthy())
  const failure = message()
  await switch_tab('login')
  await switch_tab('register')
  await switch_tab('login')
  await switch_tab('register')
  expect(mocks.terms).toHaveBeenCalledTimes(2)
  expect(retry().attributes('disabled')).toBeDefined()
  expect(message()).toBe(failure)
  pending.reject({ statusCode: 404 })
  await vi.waitFor(() => expect(retry().attributes('disabled')).toBeUndefined())
  expect(message()).toBeTruthy()
  expect(message()).not.toBe(failure)
  const submit = 'button[form="register-form"]'
  expect(body.find(submit).exists()).toBe(false)
  await retry().trigger('click')
  await vi.waitFor(() => expect(body.find(submit).exists()).toBe(true))
  await vi.waitFor(() => expect(body.find('#register-form').exists()).toBe(true))
  const form = body.get('#register-form')
  await form.get('#field-username').setValue('testing')
  await switch_tab('login')
  await switch_tab('register')
  expect(mocks.terms).toHaveBeenCalledTimes(3)
  expect((body.get('#field-username').element as HTMLInputElement).value).toBe('testing')
  await form.get('#field-phone').setValue(user.phone)
  await vi.waitFor(() => expect(form.find('#field-otp').exists()).toBe(true), { timeout: 5000 })
  await form.get('#field-otp').setValue('123456')
  await form.get('#field-password').setValue('Example!953')
  await form.get('#field-confirm_password').setValue('Example!953')
  expect(body.find('a[href="/legal/terms/1"]').exists()).toBe(true)
  await form.trigger('submit')
  await vi.waitFor(() => expect(body.find('a[href="/legal/terms/2"]').exists()).toBe(true))
  expect(mocks.register).not.toHaveBeenCalled()
  expect((form.get('#field-username').element as HTMLInputElement).value).toBe('testing')
  vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) })
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
  await form.trigger('submit')
  await vi.waitFor(() => expect(mocks.register).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    terms: { accepted: true, version_id: '11', content_hash: 'second', submission_id: expect.stringMatching(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/) },
  })))
})

it('shows device recognition as plain text beside the policy links', async () => {
  const config = useRuntimeConfig().public
  const original = config.thirdsword
  config.thirdsword = { appId: 'test', collectOrigin: 'https://collect.example.test' }
  onTestFinished(() => {
    config.thirdsword = original
  })
  const wrapper = await mountSuspended(AuthDialog, {
    attachTo: document.body,
    props: { visible: true },
    global: { stubs: { transition: false, MyIcon: true } },
  })
  onTestFinished(() => wrapper.unmount())
  const body = new DOMWrapper(document.body)
  await vi.waitFor(() => expect(body.find('.p-dialog-footer').exists()).toBe(true))
  const footer = body.get('.p-dialog-footer')
  expect(footer.text()).toContain('设备识别')
  expect(footer.text()).not.toContain('同意')
  expect(footer.text()).not.toContain('ThirdSword')
  expect(footer.findAll('button, a').some(b => b.text().includes('设备识别'))).toBe(false)
  for (const path of ['/legal/privacy/latest', '/legal/cookies/latest']) {
    const link = footer.get(`a[href="${path}"]`)
    expect(link.text()).toBeTruthy()
    expect(link.attributes('target')).toBe('_blank')
  }
  expect(footer.find('a[href^="/legal/terms/latest"]').exists()).toBe(false)
  expect(body.find('input[type="checkbox"]').exists()).toBe(false)
})

it.each([
  { needs_password_setup: true, switched: 'never' },
  { needs_password_setup: false, switched: 'never' },
  { needs_password_setup: true, switched: 'on-login' },
  { needs_password_setup: true, switched: 'after-offer' },
])('only offers a password for the login that requested it (flagged: $needs_password_setup, switched: $switched)', async ({ needs_password_setup, switched }) => {
  const receipt = needs_password_setup ? { user, needs_password_setup: true } : { user }
  mocks.login_with_phone.mockResolvedValue(receipt)
  if (switched === 'on-login') {
    mocks.apply_auth.mockImplementationOnce(() => {
      active_user.value = { ... user, id: user.id + 1 }
    })
  }
  mocks.set_initial_password.mockResolvedValue(undefined)
  const wrapper = await mountSuspended(AuthDialog, {
    attachTo: document.body,
    props: { 'visible': true, 'onUpdate:visible': vi.fn() },
    global: { stubs: { transition: false, MyIcon: true } },
  })
  onTestFinished(() => wrapper.unmount())
  const body = new DOMWrapper(document.body)

  wrapper.getComponent(SelectButton).vm.$emit('update:modelValue', 'phone')
  await vi.waitFor(() => expect(body.find('#login-phone-form #field-otp').exists()).toBe(true), { timeout: 5000 })
  const login_form = body.get('#login-phone-form')
  expect(body.text()).not.toContain('ThirdSword')
  await login_form.get('#field-phone').setValue(user.phone)
  await login_form.get('#field-otp').setValue('123456')
  await login_form.trigger('submit')
  await flushPromises()
  expect(mocks.apply_auth).toHaveBeenCalledExactlyOnceWith(receipt)
  expect(wrapper.emitted('update:visible')).toEqual([[false]])
  expect(body.find('#password-setup-form').exists()).toBe(false)

  await wrapper.setProps({ visible: false })
  await vi.waitFor(() => expect(body.find('#login-phone-form').exists()).toBe(false))
  if (! needs_password_setup || switched === 'on-login') {
    expect(wrapper.emitted('setting-password')?.at(- 1)).toEqual([false])
    expect(body.find('#password-setup-form').exists()).toBe(false)
    return
  }

  await vi.waitFor(() => expect(body.find('#password-setup-confirm').exists()).toBe(true), { timeout: 5000 })
  if (switched === 'after-offer') {
    active_user.value = { ... user, id: user.id + 1 }
    await vi.waitFor(() => expect(body.find('#password-setup-form').exists()).toBe(false))
    expect(mocks.set_initial_password).not.toHaveBeenCalled()
    expect(wrapper.emitted('setting-password')?.at(- 1)).toEqual([false])
    return
  }
  const setup_form = body.get('#password-setup-form')
  await setup_form.get('#password-setup-new').setValue('Example!953')
  await setup_form.get('#password-setup-confirm').setValue('Example!953')
  await setup_form.trigger('submit')
  await flushPromises()
  expect(mocks.set_initial_password).toHaveBeenCalledExactlyOnceWith({ expected_user_id: user.id, new_password: 'Example!953', confirm_new_password: 'Example!953' })
  await vi.waitFor(() => expect(body.find('#password-setup-form').exists()).toBe(false))
})
