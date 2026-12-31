import type { AuthUser } from '@server/types/auth'
import type { CaptchaInput } from '@shared/types/captcha'
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import { randomUUID } from 'node:crypto'
import { extname } from 'node:path'
import { runtime_config } from '@config/loader'
import { ApiError } from '@server/errors/ApiError'

import { verify_captcha } from '@server/lib/captcha'
import { db } from '@server/lib/db'
import { hash_password, verify_password } from '@server/lib/password'
import { check_otp_sms } from '@server/lib/sms'
import { delete_avatar_best_effort, put_avatar } from '@server/lib/static-storage'
import { publish_refresh, sync_resource } from '@server/lib/sync'
import { with_admin_target, with_profile_target } from '@server/services/account-transaction'
import { logout_session } from '@server/services/session.service'
import { has_permission, normalize_permission_grants } from '@shared/permissions'
import { settings } from '@shared/settings'
import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc.js'
import { epoch } from './policy-epochs'

const config = runtime_config()

dayjs.extend(utc)

export interface UserRow extends RowDataPacket {
  id: number
  username: string
  phone: string
  avatar_file: string | null
  avatar_version: string | null
  birthday: string | null
  created_at: string
  last_seen_at: string | null
  is_online: number
  shared_since?: Date | null
  is_verified: number
  is_admin: number
  verified_note: string | null
  is_banned: number
  permissions: unknown
}

interface PasswordHashRow extends RowDataPacket {
  password_hash: string | null
}

interface UserAvatarRow extends RowDataPacket {
  avatar_file: string | null
  avatar_version: string | null
}

interface SessionUserIdRow extends RowDataPacket {
  user_id: number
}

const mime_to_ext: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
}
const allowed_avatar_ext = new Set(['.jpg', '.jpeg', '.png', '.webp'])

function publish_profile_refresh(id: number) {
  publish_refresh({ resource: sync_resource('profile', id) })
  publish_refresh({ resource: sync_resource('auth_user', id) })
}

export function is_profile_editable(viewer: AuthUser | null, target_id: number) {
  return has_permission(viewer, 'admin_access', 'full') || viewer?.id === target_id
}

/** 个人主页仅本人拿到完整号码。控制台列表里的本人也要遮盖。 */
export function mask_phone(phone: string | null) {
  if (! phone)
    return null
  return /^\d{11}$/.test(phone) ? `${phone.slice(0, 3)}****${phone.slice(- 4)}` : '****'
}

/** 本人和『控制台』任一级别可见手机号一栏。 */
export function is_profile_sensitive_readable(viewer: AuthUser | null, target_id: number) {
  return has_permission(viewer, 'admin_access', 'readonly') || viewer?.id === target_id
}

export function format_profile_row(viewer: AuthUser | null, user: UserRow, target_id: number) {
  const own = viewer?.id === target_id
  const visible = own || (!! viewer && user.shared_since != null)
  // A login timestamp predating either opt-in remains private.
  const recent = own || (visible && user.last_seen_at && new Date(user.last_seen_at) > user.shared_since!)
  const editable = is_profile_editable(viewer, target_id)
  const sensitive_readable = is_profile_sensitive_readable(viewer, target_id)

  return {
    id: user.id,
    username: user.username,
    phone: own ? user.phone : sensitive_readable ? mask_phone(user.phone) : null,
    avatar_file: user.avatar_file,
    avatar_version: user.avatar_version,
    birthday: user.birthday,
    created_at: user.created_at,
    last_seen_at: recent ? user.last_seen_at ?? null : null,
    is_online: recent ? Boolean(user.is_online) : null,
    is_verified: Boolean(user.is_verified),
    is_admin: Boolean(user.is_admin),
    is_banned: Boolean(user.is_banned),
    verified_note: user.is_verified ? user.verified_note : null,
    // 权限列表对所有人公开；is_admin 用户的列表恒为空，等价于全部权限
    permissions: normalize_permission_grants(user.permissions),
    editable,
    sensitive_readable,
  }
}

export const select_profile_row_sql = `
  SELECT
    u.id, u.username, u.phone, u.avatar_file, u.avatar_version, u.birthday, u.created_at,
    u.is_verified, u.is_admin, u.verified_note, u.is_banned, u.permissions,
    (SELECT MAX(s.last_seen_at) FROM user_login_sessions s WHERE s.user_id = u.id) AS last_seen_at,
    EXISTS(
      SELECT 1 FROM user_login_sessions s
      WHERE s.user_id = u.id AND s.is_logged_out = 0 AND s.expires_at > NOW() AND s.last_seen_at >= NOW() - INTERVAL ? SECOND
    ) AS is_online,
    IF(target.presence = 1 AND viewer.presence = 1 AND target.presence_epoch=${epoch('presence')} AND viewer.presence_epoch=target.presence_epoch,
      GREATEST(target.presence_changed_at, viewer.presence_changed_at), NULL) AS shared_since
  FROM users u
  LEFT JOIN account_social_privacy target ON target.user_id = u.id
  LEFT JOIN account_social_privacy viewer ON viewer.user_id = ?
`

export async function get_profile(viewer: AuthUser | null, target_id: number) {
  const [rows] = await db.execute<UserRow[]>(
    `${select_profile_row_sql} WHERE u.id = ?`,
    [config.app.online.timeoutSeconds, viewer?.id ?? null, target_id],
  )

  const user = rows[0]
  if (! user) {
    throw new ApiError(404, '用户不存在')
  }

  return format_profile_row(viewer, user, target_id)
}

interface SitemapUserRow extends RowDataPacket {
  id: number
}

export async function list_sitemap_user_ids() {
  const [rows] = await db.execute<SitemapUserRow[]>(
    'SELECT id FROM users WHERE is_banned = 0 ORDER BY id',
  )
  return rows.map(row => row.id)
}

export async function update_profile(actor: AuthUser, user_id: number, payload: { birthday: string | null }) {
  await with_profile_target(actor, user_id, async (connection) => {
    await connection.execute(
      'UPDATE users SET birthday = ? WHERE id = ?',
      [payload.birthday ? dayjs.utc(payload.birthday).toDate() : null, user_id],
    )
  })
  publish_profile_refresh(user_id)
}

interface ChangePasswordInput extends CaptchaInput {
  old_password: string
  new_password: string
  confirm_new_password: string
}

export async function change_profile_password(actor: AuthUser, payload: ChangePasswordInput) {
  await verify_captcha(payload, 'change_password')

  const [rows] = await db.execute<PasswordHashRow[]>(
    'SELECT password_hash FROM users WHERE id = ?',
    [actor.id],
  )
  const user = rows[0]
  if (! user) {
    throw new ApiError(404, '用户不存在')
  }

  if (user.password_hash === null) {
    throw new ApiError(400, '尚未设置密码，请使用手机号验证码设置密码')
  }

  const valid = await verify_password(payload.old_password, user.password_hash)
  if (! valid) {
    throw new ApiError(400, '旧密码不正确')
  }

  await change_verified_password(actor, payload.new_password, { password_hash: user.password_hash })
}

interface ChangePasswordByOtpInput extends CaptchaInput {
  otp: string
  new_password: string
  confirm_new_password: string
}

export async function change_profile_password_by_otp(auth_user: AuthUser, payload: ChangePasswordByOtpInput) {
  await verify_captcha(payload, 'change_password_otp')
  await check_otp_sms({ phone: auth_user.phone, code: payload.otp })

  if (payload.new_password !== payload.confirm_new_password) {
    throw new ApiError(400, '两次输入的密码不一致')
  }

  await change_verified_password(auth_user, payload.new_password, { phone: auth_user.phone })
}

async function change_verified_password(actor: AuthUser, new_password: string, verified: { password_hash: string } | { phone: string }) {
  const new_hash = await hash_password(new_password)
  await with_profile_target(actor, actor.id, async (connection) => {
    // 密码哈希列的默认排序规则不区分大小写，须逐字节比较验证过的值。
    const [result] = await connection.execute<ResultSetHeader>(
      `UPDATE users SET password_hash = ? WHERE id = ? AND is_banned = 0 AND ${'password_hash' in verified ? 'CAST(password_hash AS BINARY)' : 'phone'} = ?`,
      [new_hash, actor.id, 'password_hash' in verified ? verified.password_hash : verified.phone],
    )
    if (result.affectedRows !== 1)
      throw new ApiError(409, '账号信息已变更，请重新验证后修改密码')
  })
  publish_refresh({ resource: sync_resource('auth_user', actor.id) })
}

export async function reset_profile_password(actor: AuthUser, user_id: number, new_password: string) {
  const new_hash = await hash_password(new_password)
  await with_admin_target(actor, user_id, async (connection) => {
    await connection.execute(
      'UPDATE users SET password_hash = ? WHERE id = ?',
      [new_hash, user_id],
    )
  })
  publish_refresh({ resource: sync_resource('auth_user', user_id) })
}

export async function set_initial_profile_password(user: AuthUser, password: string) {
  const new_hash = await hash_password(password)
  await with_profile_target(user, user.id, async (connection) => {
    const [result] = await connection.execute<ResultSetHeader>(
      'UPDATE users SET password_hash = ? WHERE id = ? AND phone = ? AND is_banned = 0 AND password_hash IS NULL',
      [new_hash, user.id, user.phone],
    )
    if (result.affectedRows !== 1)
      throw new ApiError(409, '无法设置密码，请在个人主页的安全设置中重试')
  })
  publish_refresh({ resource: sync_resource('auth_user', user.id) })
}

interface ChangePhoneInput extends CaptchaInput {
  new_phone: string
  old_otp: string
  new_otp: string
}

export async function change_profile_phone(auth_user: AuthUser, payload: ChangePhoneInput) {
  await verify_captcha(payload, 'change_phone')
  if (! auth_user.phone) {
    throw new ApiError(400, '当前账号未绑定手机号，无法验证原手机号')
  }
  await check_otp_sms({ phone: auth_user.phone, code: payload.old_otp })
  await check_otp_sms({ phone: payload.new_phone, code: payload.new_otp })
  await with_profile_target(auth_user, auth_user.id, connection => write_profile_phone(connection, auth_user.id, payload.new_phone, auth_user.phone))
  publish_profile_refresh(auth_user.id)
}

async function write_profile_phone(connection: PoolConnection, user_id: number, new_phone: string, verified_phone: string | null) {
  try {
    const [result] = await connection.execute<ResultSetHeader>(
      verified_phone === null
        ? 'UPDATE users SET phone = ? WHERE id = ?'
        : 'UPDATE users SET phone = ? WHERE id = ? AND is_banned = 0 AND phone = ?',
      verified_phone === null ? [new_phone, user_id] : [new_phone, user_id, verified_phone],
    )
    if (result.affectedRows !== 1)
      throw new ApiError(409, '账号信息已变更，请重新验证后更换手机号')
  }
  catch (error) {
    // 两个账号可能同时换到同一号码，最终以 phone 唯一索引的写入结果为准。
    if ((error as { code?: string }).code === 'ER_DUP_ENTRY')
      throw new ApiError(409, '新手机号已被使用')
    throw error
  }
}

export async function set_profile_phone(actor: AuthUser, user_id: number, new_phone: string) {
  await with_admin_target(actor, user_id, async (connection) => {
    await write_profile_phone(connection, user_id, new_phone, null)
  })
  publish_profile_refresh(user_id)
}

function update_profile_avatar(actor: AuthUser, user_id: number, avatar_file: string | null, avatar_version: string | null) {
  return with_profile_target(actor, user_id, async (connection) => {
    const [rows] = await connection.execute<UserAvatarRow[]>(
      'SELECT avatar_file FROM users WHERE id = ? FOR UPDATE',
      [user_id],
    )
    const previous_file = rows[0]?.avatar_file ?? null
    if (! avatar_file && ! previous_file)
      throw new ApiError(400, '当前没有设置头像')
    await connection.execute(
      'UPDATE users SET avatar_file = ?, avatar_version = ? WHERE id = ?',
      [avatar_file, avatar_version, user_id],
    )
    return previous_file
  })
}

export async function delete_profile_avatar(actor: AuthUser, user_id: number) {
  const previous_file = await update_profile_avatar(actor, user_id, null, null)
  await delete_avatar_best_effort(`avatar/${previous_file}`)
  publish_profile_refresh(user_id)
}

export async function force_logout_session(actor: AuthUser, user_id: number, session_id: number) {
  await with_profile_target(actor, user_id, async (connection) => {
    const [rows] = await connection.execute<SessionUserIdRow[]>(
      'SELECT user_id FROM user_login_sessions WHERE id = ? FOR UPDATE',
      [session_id],
    )
    if (rows[0]?.user_id !== user_id)
      throw new ApiError(403, '无权限操作该会话')
    if (session_id === actor.session_id)
      throw new ApiError(400, '不能强制退出当前设备')
    await logout_session(session_id, connection)
  })
  publish_refresh({ resource: sync_resource('auth_user', user_id) })
  publish_refresh({ resource: sync_resource('profile', user_id) })
  publish_refresh({ resource: sync_resource('profile_sessions', user_id) })
}

export async function upload_profile_avatar(actor: AuthUser, user_id: number, input: FormData) {
  const avatar = input.get('avatar')
  if (! (avatar instanceof Blob) || avatar.size === 0) {
    throw new ApiError(400, '请先选择头像文件')
  }

  const max_size_mb = settings.app.avatar.maxSizeMb
  if (avatar.size > max_size_mb * 1024 * 1024) {
    throw new ApiError(413, `头像文件太大了，不能超过 ${max_size_mb} MB`)
  }
  const file_data = Buffer.from(await avatar.arrayBuffer())

  const file_name = 'name' in avatar && typeof avatar.name === 'string' ? avatar.name : ''
  const ext_from_name = extname(file_name).toLowerCase()
  const file_ext = mime_to_ext[avatar.type]
    || (allowed_avatar_ext.has(ext_from_name) ? (ext_from_name === '.jpeg' ? '.jpg' : ext_from_name) : '')
  if (! file_ext) {
    throw new ApiError(415, '只支持 JPG / PNG / WebP')
  }

  // Immutable keys avoid reusing an ESA cache entry after an avatar replacement.
  const avatar_file_name = `${user_id}-${randomUUID()}${file_ext}`
  // Put before the DB update so the object exists before its URL does.
  const etag = await put_avatar(`avatar/${avatar_file_name}`, file_data, avatar.type || null)
  let previous_file: string | null
  try {
    previous_file = await update_profile_avatar(actor, user_id, avatar_file_name, etag)
  }
  catch (error) {
    // A refused write is safe to clean up. A lost COMMIT response may already point at the new object.
    if (error instanceof ApiError && [401, 403, 404].includes(error.statusCode))
      await delete_avatar_best_effort(`avatar/${avatar_file_name}`)
    throw error
  }
  if (previous_file && previous_file !== avatar_file_name) {
    await delete_avatar_best_effort(`avatar/${previous_file}`)
  }
  publish_profile_refresh(user_id)
}
