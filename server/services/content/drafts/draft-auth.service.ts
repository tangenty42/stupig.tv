import type { AuthUser } from '@server/types/auth'
import type { ContentKind } from '@shared/content/kinds'
import type { Connection, RowDataPacket } from 'mysql2/promise'
import { ApiError } from '@server/errors/ApiError'
import { require_live_session } from '@server/services/session-authorization'
import { content_kinds } from '@shared/content/kinds'
import { has_permission, normalize_permission_grants } from '@shared/permissions'

/** Lock current authorization after content locks; session ids can be revived. */
async function lock_actor(connection: Pick<Connection, 'execute'>, presented: AuthUser) {
  const [users] = await connection.execute<RowDataPacket[]>('SELECT id, is_admin, is_banned, permissions FROM users WHERE id = ? FOR SHARE', [presented.id])
  const session_expires_ms = await require_live_session(connection, presented.session_id, presented.token_generation_id, 'share', presented.id)
  const user = users[0]
  if (! user || user.is_banned)
    throw new ApiError(401, '当前登录会话已失效')
  return { ... presented, session_expires_ms, is_admin: Boolean(user.is_admin), permissions: normalize_permission_grants(user.permissions) }
}

function can_edit(actor: AuthUser, kind: ContentKind) {
  return has_permission(actor, content_kinds[kind].access, 'full')
}

export async function require_draft_actor(connection: Pick<Connection, 'execute'>, presented: AuthUser, kind: ContentKind) {
  const actor = await lock_actor(connection, presented)
  if (! can_edit(actor, kind))
    throw new ApiError(403, kind === 'legal' ? '编辑协议草稿需要『协议与政策·完全』权限' : '编辑云端草稿需要『蠢猪档案·完全』权限')
  return actor
}

export async function require_draft_kinds(connection: Pick<Connection, 'execute'>, presented: AuthUser) {
  const actor = await lock_actor(connection, presented)
  const kinds = (Object.keys(content_kinds) as ContentKind[]).filter(kind => can_edit(actor, kind))
  if (! kinds.length)
    throw new ApiError(403, '当前身份无权访问云端草稿')
  return kinds
}
