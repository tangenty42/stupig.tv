import type { AuthUser } from '@server/types/auth'
import type { ContentKind } from '@shared/content/kinds'
import type { Pool, RowDataPacket } from 'mysql2/promise'
import { ApiError } from '@server/errors/ApiError'
import { content_kinds } from '@shared/content/kinds'
import { has_permission, normalize_permission_grants } from '@shared/permissions'

/** Grants are checked inside each operation, including receipt replay. */
export async function require_workspace_actor(actor_id: number, executor: Pick<Pool, 'execute'>, kind: ContentKind) {
  const [rows] = await executor.execute<RowDataPacket[]>('SELECT id, is_admin, is_banned, permissions FROM users WHERE id = ? FOR SHARE', [actor_id])
  const row = rows[0]
  const actor = row ? { id: Number(row.id), is_admin: Boolean(row.is_admin), permissions: normalize_permission_grants(row.permissions) } as AuthUser : null
  if (! row || row.is_banned || ! has_permission(actor, content_kinds[kind].access, 'full'))
    throw new ApiError(403, '你没有执行此附件操作的权限')
  return actor!
}

export async function lock_workspace_scope(executor: Pick<Pool, 'execute'>, scope: number, share = false) {
  const owner = await find_workspace_scope(executor, scope, share)
  if (! owner)
    throw new ApiError(404, '附件空间不存在或已被删除')
  return owner
}

/** Cleanup must also lock the same scope when it exists, but can outlive its owner. */
export async function find_workspace_scope(executor: Pick<Pool, 'execute'>, scope: number, share = false) {
  const lock = share ? 'SHARE' : 'UPDATE'
  const [[story]] = await executor.execute<RowDataPacket[]>(`SELECT id,namespace_revision FROM content_stories WHERE id=? FOR ${lock}`, [scope])
  if (story)
    return { kind: 'story' as const, revision: Number(story.namespace_revision) }
  const [[legal]] = await executor.execute<RowDataPacket[]>(`SELECT w.namespace_revision FROM content_entries e
    JOIN content_legal_workspaces w ON w.entry_id=e.id WHERE e.id=? AND e.kind='legal' FOR ${lock}`, [scope])
  if (legal)
    return { kind: 'legal' as const, revision: Number(legal.namespace_revision) }
  return null
}
