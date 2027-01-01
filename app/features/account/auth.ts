import type { form_schema } from '@shared/schemas'
import type { AuthResult } from '@shared/types/auth'
import type { z } from 'zod'
import type { ObservationConfig } from './device-observation'
import type { LoginUser } from '~/composables/useAuth'
import { settings } from '@shared/settings'
import { sync_resource } from '@shared/types/sync'
import { prepare_device } from './device-observation'

type PasswordLogin = z.output<typeof form_schema.login_with_password>
type PhoneLogin = z.output<typeof form_schema.login_with_phone>
type Registration = z.output<typeof form_schema.register>
type InitialPassword = z.output<typeof form_schema.profile_set_initial_password>

function login_user_from_profile(profile: Awaited<ReturnType<ReturnType<typeof useApi>['profile']['get_me']>>, current: LoginUser) {
  return {
    id: profile.id,
    username: profile.username,
    phone: profile.phone || current.phone || '',
    avatar_file: profile.avatar_file,
    avatar_version: profile.avatar_version,
    is_verified: profile.is_verified,
    is_admin: profile.is_admin,
    permissions: profile.permissions,
  }
}

/** Application-scoped identity snapshot and its profile/permission refresh. */
export function useAccountIdentity() {
  const auth = useAuth()
  const { profile } = useApi()
  const synced_user = useSyncedState(auth.user)
  const resource = computed(() => auth.user.value?.id ? sync_resource('auth_user', auth.user.value.id) : null)

  async function fetch_current_user(): Promise<LoginUser | null> {
    const current = auth.user.value
    if (! current) {
      return null
    }
    return login_user_from_profile(await profile.get_me(), current)
  }

  const ready = useSyncedData(
    resource,
    fetch_current_user,
    synced_user,
    {
      // Account notifications are hints: publisher restarts can lose an event
      // while the browser's persistent broker session remains intact.
      polling_interval: settings.app.auth.syncPollIntervalSeconds * 1000,
      on_data: (next_user) => {
        const current = auth.user.value
        if (! next_user || ! current || next_user.id !== current.id) {
          return
        }
        auth.update_user(next_user)
      },
    },
  )

  return { ... auth, ready }
}

/** Login, registration and their verification challenge as one interaction flow. */
export function useAccountAuthFlow(observation?: ObservationConfig | null) {
  const { auth, profile } = useApi()
  const { apply_auth, user } = useAuth()
  const { verify: verify_captcha, showing: captcha_showing } = useCaptcha()
  const { error, ok, info } = useMyToast()
  const pending = ref(false)
  const otp_pending = ref(false)
  const password_setup_pending = ref(false)
  const locked = computed(() => pending.value || otp_pending.value || captcha_showing.value)

  async function authenticate<Result extends AuthResult | { account_created: true }>(action: () => Promise<Result>, message: string) {
    pending.value = true
    try {
      const result = await action()
      if ('account_created' in result) {
        info('账号已创建，请使用刚设置的账号和密码登录。')
      }
      else {
        apply_auth(result)
        ok(message)
      }
      return result
    }
    catch (exception) {
      error(exception)
      return false
    }
    finally {
      pending.value = false
    }
  }

  async function send_otp(phone: string, purpose: 'login' | 'register') {
    otp_pending.value = true
    try {
      const captcha = await prepare_device(auth, observation, `sms_${purpose}`, await verify_captcha(`sms_${purpose}`))
      await auth.send_otp({ phone, purpose, ... captcha })
      info('验证码已发送！')
      return true
    }
    catch (exception) {
      error(exception)
      return false
    }
    finally {
      otp_pending.value = false
    }
  }

  function login_with_password(values: PasswordLogin) {
    return authenticate(async () => {
      const captcha = await prepare_device(auth, observation, 'login_password', await verify_captcha('login_password'))
      return auth.login_with_password({ ... values, ... captcha })
    }, '登录成功！')
  }

  function login_with_phone(values: PhoneLogin) {
    return authenticate(async () => {
      const captcha = await prepare_device(auth, observation, 'login_phone', await verify_captcha('login_phone'))
      return auth.login_with_phone({ ... values, ... captcha })
    }, '登录成功！')
  }

  function register(values: Registration & { terms: z.infer<typeof import('@shared/policies').registration_terms> }) {
    return authenticate(async () => {
      const captcha = await prepare_device(auth, observation, 'register', await verify_captcha('register'))
      return auth.register({ ... values, ... captcha })
    }, '注册成功！欢迎新生小猪~')
  }

  async function set_initial_password(expected_user_id: number, values: InitialPassword) {
    if (password_setup_pending.value) {
      return false
    }
    password_setup_pending.value = true
    try {
      await profile.set_initial_password({ ... values, expected_user_id })
      ok('密码设置成功！')
      return true
    }
    catch (exception) {
      error(exception)
      return false
    }
    finally {
      password_setup_pending.value = false
    }
  }

  return { user, pending, otp_pending, password_setup_pending, locked, send_otp, login_with_password, login_with_phone, register, set_initial_password }
}
