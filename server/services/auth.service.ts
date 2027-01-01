import type { DeviceContext, LoginProof } from '@server/services/session.service'
import type { AuthLoginWithPasswordInput, AuthLoginWithPhoneInput, AuthOtpCooldownInput, AuthRegisterInput, AuthSendOtpInput, AuthUser } from '@server/types/auth'
import type { SecurityInput } from '@shared/device-observation'
import type { AuthResult } from '@shared/types/auth'
import type { H3Event } from 'h3'
import type { RowDataPacket } from 'mysql2/promise'

import { ApiError } from '@server/errors/ApiError'
import { db } from '@server/lib/db'
import { hash_password, verify_password } from '@server/lib/password'
import { clear_auth_token_cookie, clear_password_setup_proof, make_token_hash, set_auth_token_cookie, set_password_setup_proof, sign_auth_token } from '@server/lib/session'
import { check_otp_sms, send_otp_sms } from '@server/lib/sms'
import { publish_refresh, sync_resource } from '@server/lib/sync'
import { otp_cooldown_channels } from '@server/lib/sync-channel'
import { require_auth_user } from '@server/services/auth-guards.service'
import { verify_security } from '@server/services/device-observation.service'
import { create_login_session, logout_current_session } from '@server/services/session.service'
import { normalize_permission_grants } from '@shared/permissions'
import { phone_schema } from '@shared/schemas'
import { execute_action, preview_sms } from './actions.service'
import { check_terms, create_account, require_registration_terms } from './policy-decisions.service'

interface UserIdRow extends RowDataPacket {
  id: number
}

interface LoginCandidate extends UserIdRow {
  is_banned: number
}

interface UserLoginRow extends LoginCandidate {
  phone: string
  password_hash: string | null
}

interface SendOtpRequest extends SecurityInput {
  phone?: string
  purpose: AuthSendOtpInput['purpose']
}

export async function register_user(event: H3Event, payload: AuthRegisterInput & SecurityInput, device: DeviceContext, device_id: string) {
  await check_terms(payload.terms)
  const security = await verify_security(event, payload, 'register')
  return execute_action({ action: 'auth.register', device_id, ... security }, async (complete) => {
    await check_otp_sms({ phone: payload.phone, code: payload.otp })

    const [existing] = await db.execute<UserIdRow[]>(
      'SELECT id FROM users WHERE username = ? OR phone = ? LIMIT 1',
      [payload.username, payload.phone],
    )
    if (existing.length > 0) {
      throw new ApiError(409, '用户名或手机号已存在')
    }

    const password_hash = await hash_password(payload.password)

    const user_id = await create_account(payload.username, payload.phone, password_hash, payload.terms)
    complete({ result_user_id: user_id })
    try {
      return await build_auth_result(event, user_id, device, device_id, { phone: payload.phone, password_hash })
    }
    catch {
      return { account_created: true as const }
    }
  })
}

export async function login_with_password(event: H3Event, payload: AuthLoginWithPasswordInput & SecurityInput, device: DeviceContext, device_id: string) {
  const security = await verify_security(event, payload, 'login_password')
  return execute_action({ action: 'auth.login.password', device_id, ... security }, async (complete) => {
    const identifier = payload.username_or_phone
    // A legacy username can compare equal to a phone under the database collation.
    const [rows] = await db.execute<UserLoginRow[]>(
      'SELECT id, password_hash, is_banned, phone FROM users WHERE username = ? OR phone = ? ORDER BY (phone = ?) DESC LIMIT 1',
      [identifier, identifier, identifier],
    )
    const user = rows[0]
    if (! user) {
      throw new ApiError(401, '用户名或密码错误')
    }

    if (user.is_banned) {
      throw new ApiError(401, '账号已被禁用')
    }

    if (user.password_hash === null) {
      throw new ApiError(400, '尚未设置密码，请使用手机号验证码登录')
    }

    const valid = await verify_password(payload.password, user.password_hash)
    if (! valid) {
      throw new ApiError(401, '用户名或密码错误')
    }

    complete({ result_user_id: user.id })
    return build_auth_result(event, user.id, device, device_id, { phone: user.phone, password_hash: user.password_hash })
  })
}

export async function login_with_phone(event: H3Event, payload: AuthLoginWithPhoneInput & SecurityInput, device: DeviceContext, device_id: string) {
  const security = await verify_security(event, payload, 'login_phone')
  return execute_action({ action: 'auth.login.phone', device_id, ... security }, async (complete) => {
    await check_otp_sms({ phone: payload.phone, code: payload.otp })

    const [rows] = await db.execute<LoginCandidate[]>(
      'SELECT id, is_banned FROM users WHERE phone = ? LIMIT 1',
      [payload.phone],
    )
    const user = rows[0]
    if (! user) {
      throw new ApiError(401, '手机号未注册')
    }

    if (user.is_banned) {
      throw new ApiError(401, '账号已被禁用')
    }

    complete({ result_user_id: user.id })
    return build_auth_result(event, user.id, device, device_id, { phone: payload.phone })
  })
}

// The token is delivered as an httpOnly cookie and deliberately not returned:
// keeping it out of the response body is what makes the httpOnly attribute
// meaningful, since a body copy would be readable by any script on the page.
async function build_auth_result(event: H3Event, user_id: number, device: DeviceContext, device_id: string, verified: LoginProof): Promise<AuthResult> {
  const { token, exp } = sign_auth_token(user_id)
  const user = await create_login_session(user_id, { hash: await make_token_hash(token), exp }, device_id, device, verified)

  // A new device came online; refresh session lists on all clients.
  publish_refresh({ resource: sync_resource('profile_sessions', user_id) })

  set_auth_token_cookie(event, token)
  if (user.needs_password_setup) {
    set_password_setup_proof(event, token, user.phone)
  }

  return {
    ... (user.needs_password_setup ? { needs_password_setup: true } : {}),
    user: {
      id: user.id,
      username: user.username,
      phone: user.phone,
      avatar_file: user.avatar_file,
      avatar_version: user.avatar_version,
      is_verified: Boolean(user.is_verified),
      is_admin: Boolean(user.is_admin),
      permissions: normalize_permission_grants(user.permissions),
    },
  }
}

export async function get_otp_cooldown(input: AuthOtpCooldownInput) {
  const next_available_at = await preview_sms(input)
  return { can_send: ! next_available_at, next_available_at, channels: otp_cooldown_channels(input.phone, input.device_id) }
}

export async function logout_user(event: H3Event, auth_user: AuthUser) {
  await logout_current_session(auth_user.session_id, auth_user.token_generation_id)
  // The client cannot clear an httpOnly cookie itself, so the server must.
  clear_auth_token_cookie(event)
  clear_password_setup_proof(event)
  publish_refresh({ resource: sync_resource('profile_sessions', auth_user.id) })
  publish_refresh({ resource: sync_resource('auth_user', auth_user.id) })
}

export async function send_otp_for_request(event: H3Event, input: SendOtpRequest, device_id: string, change_phone_actor?: number) {
  if (input.purpose === 'register')
    await require_registration_terms()
  const needs_auth = input.purpose === 'change_password' || input.purpose === 'verify_old_phone'
  const user = needs_auth ? await require_auth_user(event) : undefined
  const phone = needs_auth ? user?.phone : input.phone
  const payload = { phone: phone_schema.parse(phone), purpose: input.purpose }

  const security = await verify_security(event, input, `sms_${input.purpose}`)
  return execute_action({ action: 'sms.send', actor_user_id: input.purpose === 'change_phone' ? change_phone_actor : user?.id, ... payload, device_id, ... security }, async () => {
    if (payload.purpose === 'register')
      await require_registration_terms()
    publish_refresh({ resource: sync_resource('otp_cooldown', payload.phone) })
    publish_refresh({ resource: sync_resource('otp_cooldown_by_identity', device_id) })
    await send_otp_sms({ phone: payload.phone, out_id: crypto.randomUUID() })
  })
}
