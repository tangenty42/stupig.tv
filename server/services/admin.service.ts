import type { UserRow } from '@server/services/profile.service'

import type { AuthUser } from '@server/types/auth'
import type { PermissionGrant } from '@shared/permissions'
import type { RowDataPacket } from 'mysql2/promise'
import { runtime_config } from '@config/loader'
import { ApiError } from '@server/errors/ApiError'
import { db } from '@server/lib/db'
import { publish_refresh, sync_resource } from '@server/lib/sync'
import { with_admin_target } from '@server/services/account-transaction'
import { audit_user_query } from '@server/services/action-admin.service'
import { format_profile_row, mask_phone, select_profile_row_sql } from '@server/services/profile.service'
import { logout_all_user_sessions } from '@server/services/session.service'
import { has_permission, normalize_permission_grants } from '@shared/permissions'
import { compile_admin_filter } from './admin-filter'

const config = runtime_config()

interface CountRow extends RowDataPacket {
  total: number
}

function publish_user_refresh(id: number) {
  publish_refresh({ resource: sync_resource('profile', id) })
  publish_refresh({ resource: sync_resource('auth_user', id) })
}

export async function force_logout_user(actor: AuthUser, target_id: number) {
  await with_admin_target(actor, target_id, connection => logout_all_user_sessions(connection, target_id))
  publish_refresh({ resource: sync_resource('auth_user', target_id) })
  publish_refresh({ resource: sync_resource('profile_sessions', target_id) })
}

export async function ban_user(actor: AuthUser, target_id: number) {
  if (actor.id === target_id) {
    throw new ApiError(400, '不能封禁自己', { code: 'ADMIN_TARGET_REJECTED' })
  }
  await with_admin_target(actor, target_id, async (connection) => {
    await connection.execute(
      'UPDATE users SET is_banned = 1 WHERE id = ?',
      [target_id],
    )
    await logout_all_user_sessions(connection, target_id)
  })
  publish_refresh({ resource: sync_resource('profile_sessions', target_id) })
  publish_user_refresh(target_id)
}

export async function unban_user(actor: AuthUser, target_id: number) {
  await with_admin_target(actor, target_id, async (connection) => {
    await connection.execute(
      'UPDATE users SET is_banned = 0 WHERE id = ?',
      [target_id],
    )
  })
  publish_user_refresh(target_id)
}

export async function view_user_phone(actor: AuthUser, target_id: number) {
  const [rows] = await db.execute<(RowDataPacket & { phone: string | null })[]>('SELECT phone FROM users WHERE id = ?', [target_id])
  await audit_user_query(actor.id, String(target_id), 'phone_view')
  if (! rows[0])
    throw new ApiError(404, '用户不存在')
  return { phone: rows[0].phone }
}

export async function list_users(
  viewer: AuthUser,
  options: { page: number, page_size: number, filter?: string },
  mode: 'list' | 'phone_filter' = 'list',
) {
  const { page, page_size } = options
  const offset = (page - 1) * page_size

  const { where: where_clause, order_by, params, uses_phone } = compile_admin_filter(viewer, options.filter)
  // Never let a polling GET read by phone, even if the caller bypasses the command bar.
  if (uses_phone !== (mode === 'phone_filter'))
    throw new ApiError(400, '手机号筛选和排序须使用受审计的查询')

  const [count_rows] = await db.execute<CountRow[]>(
    `SELECT COUNT(*) AS total FROM users u WHERE ${where_clause}`,
    params,
  )
  const total = count_rows[0]?.total ?? 0

  const [user_rows] = await db.execute<UserRow[]>(
    `${select_profile_row_sql}
     WHERE ${where_clause}
     ORDER BY ${order_by}
     LIMIT ? OFFSET ?`,
    [config.app.online.timeoutSeconds, viewer.id, ... params, String(page_size), String(offset)],
  )

  if (uses_phone)
    await audit_user_query(viewer.id, null, 'phone_filter', total)

  return {
    total,
    users: user_rows.map((user) => {
      const profile = format_profile_row(viewer, user, user.id)
      const activity = viewer.id === user.id || has_permission(viewer, 'admin_access', 'full')
      return {
        id: profile.id,
        username: profile.username,
        phone: mask_phone(user.phone),
        avatar_file: profile.avatar_file,
        avatar_version: profile.avatar_version,
        is_verified: profile.is_verified,
        is_admin: profile.is_admin,
        is_banned: Boolean(user.is_banned),
        created_at: profile.created_at,
        last_online_at: activity ? profile.last_seen_at : null,
        is_online: activity ? profile.is_online : null,
        verified_note: profile.verified_note,
        permissions: profile.permissions,
      }
    }),
  }
}

export async function set_user_admin_role(actor: AuthUser, target_id: number, is_admin: boolean) {
  if (! is_admin && actor.id === target_id) {
    throw new ApiError(400, '不能移除自己的管理员身份', { code: 'ADMIN_TARGET_REJECTED' })
  }
  await with_admin_target(actor, target_id, async (connection, target) => {
    // 提升为管理员时清空权限列表：is_admin 等价于全部权限
    // 撤销时一并清掉旧数据中可能残留的授权。对普通用户重复撤销则保留其现有授权。
    await connection.execute(
      'UPDATE users SET is_admin = ?, permissions = IF(?, NULL, permissions) WHERE id = ?',
      [is_admin ? 1 : 0, is_admin || target.is_admin ? 1 : 0, target_id],
    )
  })
  publish_user_refresh(target_id)
}

export async function set_user_permissions(actor: AuthUser, target_id: number, grants: PermissionGrant[]) {
  const normalized = normalize_permission_grants(grants)
  await with_admin_target(actor, target_id, async (connection, target) => {
    if (target.is_admin)
      throw new ApiError(400, '管理员拥有全部权限，无需编辑权限', { code: 'ADMIN_TARGET_REJECTED' })
    await connection.execute(
      'UPDATE users SET permissions = ? WHERE id = ?',
      [normalized.length ? JSON.stringify(normalized) : null, target_id],
    )
  })
  publish_user_refresh(target_id)
}

export async function set_profile_verification(actor: AuthUser, target_id: number, is_verified: boolean, verified_note?: string | null) {
  const note = is_verified ? verified_note?.trim() ?? null : null
  if (is_verified && ! note) {
    throw new ApiError(400, '请填写认证说明', { code: 'ADMIN_TARGET_REJECTED' })
  }
  await with_admin_target(actor, target_id, async (connection) => {
    await connection.execute(
      'UPDATE users SET is_verified = ?, verified_note = ? WHERE id = ?',
      [is_verified ? 1 : 0, note, target_id],
    )
  })
  publish_user_refresh(target_id)
}
