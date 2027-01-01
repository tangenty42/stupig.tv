import type { PermissionGrant } from '@shared/permissions'
import type { AuthResult } from '@shared/types/auth'
import { normalize_permission_grants } from '@shared/permissions'
import { settings } from '@shared/settings'
import { http_error_status } from '~/utils/error'

export interface LoginUser {
  id: number
  username: string
  phone: string
  avatar_file: string | null
  avatar_version: string | null
  is_verified: boolean
  is_admin?: boolean
  permissions?: PermissionGrant[]
}

export function useAuth() {
  const { error, info, dead } = useMyToast()
  const { broadcast_login, broadcast_logout, login_generation } = useDataSync()

  const user = useCookie<LoginUser | null>(settings.app.auth.cookie.userName, {
    default: () => null,
    sameSite: 'lax',
    maxAge: settings.app.auth.cookie.maxAgeDays * 86400,
  })

  function normalize_login_user(input: LoginUser) {
    return {
      ... input,
      is_admin: Boolean(input.is_admin),
      permissions: normalize_permission_grants(input.permissions),
    }
  }

  function is_same_login_user(left: LoginUser | null, right: LoginUser) {
    return !! left
      && left.id === right.id
      && left.username === right.username
      && left.phone === right.phone
      && left.avatar_file === right.avatar_file
      && (left.avatar_version ?? null) === (right.avatar_version ?? null)
      && left.is_verified === right.is_verified
      && Boolean(left.is_admin) === Boolean(right.is_admin)
      && JSON.stringify(normalize_permission_grants(left.permissions)) === JSON.stringify(normalize_permission_grants(right.permissions))
  }

  function apply_auth(result: AuthResult) {
    const next_user = normalize_login_user(result.user)

    if (! is_same_login_user(user.value, next_user)) {
      user.value = next_user
    }

    broadcast_login(next_user.id)
  }

  function update_user(next_user: LoginUser) {
    const normalized_user = normalize_login_user(next_user)

    if (! is_same_login_user(user.value, normalized_user)) {
      user.value = normalized_user
    }
  }

  function current_login() {
    const account = user.value
    return account ? `${account.id}:${login_generation()}` : null
  }

  async function logout() {
    const login = current_login()
    if (! login)
      return

    try {
      await $fetch(`${settings.app.api.base}/trpc/auth.logout`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
      })
    }
    catch (cause) {
      if (current_login() !== login)
        return
      if (http_error_status(cause) === 401)
        handle_session_expired()
      else
        error('退出登录失败，请重试')
      return
    }

    if (current_login() === login)
      clear_identity('logout')
  }

  function clear_identity(reason: 'logout' | 'expired' | 'remote') {
    const account = user.value
    if (! account)
      return
    user.value = null
    if (reason !== 'remote')
      broadcast_logout(account.id)
    if (import.meta.client) {
      if (reason === 'logout')
        info('再见！Ciao~')
      dead()
      reloadNuxtApp({ force: true })
    }
  }

  function handle_session_expired() {
    // The failed request already proved the old session invalid. A new POST could log out a newer session.
    clear_identity('expired')
  }

  function handle_remote_logout(user_id: number) {
    if (user.value?.id === user_id)
      clear_identity('remote')
  }

  return {
    user,
    current_login,
    apply_auth,
    update_user,
    logout,
    handle_session_expired,
    handle_remote_logout,
  }
}
