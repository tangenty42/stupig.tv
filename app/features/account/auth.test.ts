import type { LoginUser } from '~/composables/useAuth'
import { device_collector } from '@shared/device-observation'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, onScopeDispose, ref, watch } from 'vue'
import { useAccountAuthFlow, useAccountIdentity } from './auth'

const web = vi.hoisted(() => ({
  collect: vi.fn(),
  CollectionWriteError: class extends Error {
    failureReceipt = 'A'.repeat(43)
  },
}))
vi.mock('@tangenty42/thirdsword/web', () => ({ createWebClient: () => web, CollectionWriteError: web.CollectionWriteError }))

const current_user: LoginUser = {
  id: 7,
  username: 'old-name',
  phone: '13800000000',
  avatar_file: null,
  avatar_version: null,
  is_verified: false,
  is_admin: false,
  permissions: [],
}

beforeEach(() => {
  vi.stubGlobal('computed', computed)
  vi.stubGlobal('ref', ref)
  vi.stubGlobal('watch', watch)
  vi.stubGlobal('onScopeDispose', onScopeDispose)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('account identity', () => {
  it('refreshes the cookie-backed identity and rejects data for a replaced account', async () => {
    const user = ref<LoginUser | null>({ ... current_user })
    const update_user = vi.fn()
    const get_me = vi.fn(async () => ({
      ... current_user,
      username: 'fresh-name',
      phone: null,
      birthday: null,
      created_at: '2026-01-01T00:00:00.000Z',
      last_seen_at: null,
      is_online: true,
      is_banned: false,
      verified_note: null,
      editable: true,
    }))
    let query: unknown[] = []
    vi.stubGlobal('useAuth', () => ({ user, update_user, logout: vi.fn(), apply_auth: vi.fn(), handle_remote_logout: vi.fn() }))
    vi.stubGlobal('useApi', () => ({ profile: { get_me } }))
    vi.stubGlobal('useSyncedState', (value: unknown) => value)
    vi.stubGlobal('useSyncedData', (... args: unknown[]) => {
      query = args
      return Promise.resolve({ refresh: vi.fn() })
    })

    const identity = useAccountIdentity()
    expect((query[0] as ReturnType<typeof computed>).value).toBe('auth_user:7')
    const next_user = await (query[1] as () => Promise<LoginUser>)()
    expect(next_user).toMatchObject({ id: 7, username: 'fresh-name', phone: '13800000000' })

    const on_data = (query[3] as { on_data: (value: LoginUser) => void }).on_data
    on_data(next_user)
    expect(update_user).toHaveBeenCalledWith(next_user)

    user.value = { ... current_user, id: 8 }
    on_data(next_user)
    expect(update_user).toHaveBeenCalledOnce()
    await identity.ready
  })
})

describe('account authentication flow', () => {
  it('owns challenge, pending state and successful identity application', async () => {
    let complete_login!: (value: { user: LoginUser }) => void
    const result = { user: current_user }
    const phone_result = { ... result, needs_password_setup: true as const }
    const auth = {
      login_with_password: vi.fn(() => new Promise<{ user: LoginUser }>(resolve => complete_login = resolve)),
      login_with_phone: vi.fn(async () => phone_result),
      register: vi.fn(async () => result),
      send_otp: vi.fn(async () => {}),
    }
    const apply_auth = vi.fn()
    const verify = vi.fn(async () => ({ turnstile_token: 'verified' }))
    const toast = { error: vi.fn(), ok: vi.fn(), info: vi.fn() }
    vi.stubGlobal('useApi', () => ({ auth }))
    vi.stubGlobal('useAuth', () => ({ apply_auth }))
    vi.stubGlobal('useCaptcha', () => ({ verify, showing: ref(false) }))
    vi.stubGlobal('useMyToast', () => toast)

    const flow = useAccountAuthFlow()
    const login = flow.login_with_password({ username_or_phone: 'user', password: 'secret' })
    expect(flow.pending.value).toBe(true)
    await vi.waitFor(() => expect(complete_login).toBeDefined())
    complete_login(result)
    await expect(login).resolves.toBe(result)
    expect(flow.pending.value).toBe(false)
    expect(auth.login_with_password).toHaveBeenCalledWith({ username_or_phone: 'user', password: 'secret', turnstile_token: 'verified' })
    expect(apply_auth).toHaveBeenCalledWith(result)

    await flow.send_otp('13800000000', 'login')
    expect(auth.send_otp).toHaveBeenCalledWith({ phone: '13800000000', purpose: 'login', turnstile_token: 'verified' })
    expect(toast.info).toHaveBeenCalledWith('验证码已发送！')

    // The submit-time challenge is sent along, so the server can verify it too.
    await expect(flow.login_with_phone({ phone: '13800000000', otp: '123456' })).resolves.toBe(phone_result)
    expect(auth.login_with_phone).toHaveBeenCalledWith({ phone: '13800000000', otp: '123456', turnstile_token: 'verified' })
    const registration = { terms: { accepted: true as const, version_id: '1', content_hash: 'a'.repeat(64), submission_id: '10000000-0000-4000-8000-000000000001' }, username: 'newbie', phone: '13800000000', password: 'Example!123', confirm_password: 'Example!123', otp: '123456' }
    await flow.register(registration)
    expect(verify.mock.calls).toEqual([['login_password'], ['sms_login'], ['login_phone'], ['register']])
    expect(auth.register).toHaveBeenCalledWith({ ... registration, turnstile_token: 'verified' })
  })

  it('prepares each protected operation before credentials are sent, even when the server chooses local fallback', async () => {
    const result = { user: current_user }
    const auth = {
      login_with_password: vi.fn(async () => result),
      login_with_phone: vi.fn(async () => result),
      register: vi.fn(async () => result),
      send_otp: vi.fn(),
      prepare_security: vi.fn().mockResolvedValue({ proof: 'signed', ticket: null }),
    }
    const apply_auth = vi.fn()
    const toast = { error: vi.fn(), ok: vi.fn(), info: vi.fn() }
    vi.stubGlobal('useApi', () => ({ auth }))
    vi.stubGlobal('useAuth', () => ({ apply_auth }))
    vi.stubGlobal('useCaptcha', () => ({ verify: vi.fn(async () => ({ turnstile_token: 'human' })), showing: ref(false) }))
    vi.stubGlobal('useMyToast', () => toast)
    const flow = useAccountAuthFlow({ appId: 'site', collectOrigin: 'https://collect.example.test' })
    const input = { username_or_phone: 'test', password: 'test' }
    expect(await flow.login_with_password(input)).toBe(result)
    expect(auth.login_with_password).toHaveBeenCalledWith({ ... input, device_proof: 'signed' })
    expect(auth.prepare_security).toHaveBeenCalledBefore(auth.login_with_password)
    await flow.send_otp('13800000000', 'register')
    await flow.login_with_phone({ phone: '13800000000', otp: '123456' })
    await flow.register({ terms: { accepted: true as const, version_id: '1', content_hash: 'a'.repeat(64), submission_id: '10000000-0000-4000-8000-000000000001' }, username: 'newbie', phone: '13800000000', password: 'test', confirm_password: 'test', otp: '123456' })
    expect(auth.prepare_security.mock.calls).toEqual(['login_password', 'sms_register', 'login_phone', 'register'].map(action => [{ action, turnstile_token: 'human' }]))
    auth.prepare_security.mockRejectedValueOnce(new Error('denied'))
    expect(await flow.login_with_password(input)).toBe(false)
    expect(auth.login_with_password).toHaveBeenCalledOnce()
    expect(flow.pending.value).toBe(false)
  })

  it('relays only SDK write receipts and keeps successful events and ordinary browser errors distinct', async () => {
    const auth = {
      prepare_security: vi.fn().mockResolvedValue({ proof: 'signed', ticket: { collector: device_collector } }),
      login_with_password: vi.fn().mockResolvedValue({ user: current_user }),
      send_otp: vi.fn(),
    }
    vi.stubGlobal('useApi', () => ({ auth }))
    vi.stubGlobal('useAuth', () => ({ apply_auth: vi.fn() }))
    vi.stubGlobal('useCaptcha', () => ({ verify: vi.fn(), showing: ref(false) }))
    vi.stubGlobal('useMyToast', () => ({ error: vi.fn(), ok: vi.fn(), info: vi.fn() }))
    const flow = useAccountAuthFlow({ appId: 'site', collectOrigin: 'https://collect.example.test' })
    const input = { username_or_phone: 'test', password: 'test' }
    const failure = new web.CollectionWriteError()
    web.collect.mockRejectedValueOnce(failure).mockRejectedValueOnce(Object.assign(new Error('browser reported a failure'), { failureReceipt: failure.failureReceipt })).mockResolvedValueOnce({ eventId: 'event' })
    await flow.login_with_password(input)
    expect(auth.login_with_password).toHaveBeenCalledWith({ ... input, device_proof: 'signed', collection_failure_receipt: failure.failureReceipt })
    await flow.send_otp('13800000000', 'login')
    expect(auth.send_otp).toHaveBeenCalledWith({ phone: '13800000000', purpose: 'login', device_proof: 'signed' })
    await flow.login_with_password(input)
    expect(auth.login_with_password).toHaveBeenLastCalledWith({ ... input, device_proof: 'signed', event_id: 'event' })
  })

  it('reports a rejected login without replacing identity', async () => {
    const failure = new Error('wrong password')
    const apply_auth = vi.fn()
    const toast = { error: vi.fn(), ok: vi.fn(), info: vi.fn() }
    vi.stubGlobal('useApi', () => ({ auth: {
      login_with_password: vi.fn().mockRejectedValue(failure),
      login_with_phone: vi.fn(),
      register: vi.fn(),
      send_otp: vi.fn(),
    } }))
    vi.stubGlobal('useAuth', () => ({ apply_auth }))
    vi.stubGlobal('useCaptcha', () => ({ verify: vi.fn(async () => ({})), showing: ref(false) }))
    vi.stubGlobal('useMyToast', () => toast)

    const flow = useAccountAuthFlow()
    await expect(flow.login_with_password({ username_or_phone: 'user', password: 'bad' })).resolves.toBe(false)
    expect(apply_auth).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith(failure)
    expect(flow.pending.value).toBe(false)
  })
})
