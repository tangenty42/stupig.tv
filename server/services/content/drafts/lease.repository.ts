import type { AuthUser } from '@server/types/auth'
import type { ContentKind } from '@shared/content/kinds'
import type { DraftLease, DraftReceipt } from '@shared/types/content-draft'
import type { Connection, RowDataPacket } from 'mysql2/promise'
import { createHash } from 'node:crypto'
import { ApiError } from '@server/errors/ApiError'
import { database_now } from '@server/lib/database-time'
import { require_session_time } from '@server/services/session-authorization'
import { draft_lease_ms } from '@shared/content-draft'
import { enqueue_draft_refresh } from './draft-notifications'

export interface DraftLeaseRow extends RowDataPacket {
  id: string
  lease_epoch: number
  lease_actor_id: number | null
  lease_session_id: number | null
  lease_page_id: string | null
  lease_token_hash: string | null
  until_ms: number | null
}

export const editor_token_hash = (token: string) => createHash('sha256').update(token).digest('hex')

export function holds_draft_lease(row: Pick<DraftLeaseRow, 'lease_actor_id' | 'lease_session_id' | 'lease_page_id' | 'lease_epoch' | 'lease_token_hash'>, actor: AuthUser, lease?: DraftLease) {
  return !! lease && Number(row.lease_actor_id) === actor.id && Number(row.lease_session_id) === actor.session_id
    && row.lease_page_id === lease.page_id && Number(row.lease_epoch) === lease.epoch && row.lease_token_hash === editor_token_hash(lease.token)
}

export async function remaining_lease_ms(connection: Connection, row: DraftLeaseRow) {
  return Math.max(0, Number(row.until_ms ?? 0) - await database_now(connection))
}

/** Authorization and lease rows are locked. Check both deadlines after any work or lock waits. */
export async function require_unexpired_lease(connection: Connection, row: DraftLeaseRow, session_expires_ms: number) {
  const now = await database_now(connection)
  require_session_time(session_expires_ms, now)
  if (! (Number(row.until_ms) > now))
    throw new ApiError(409, '编辑租约已过期，请核对云端草稿')
}

export async function acquire_draft_lease(connection: Connection, row: DraftLeaseRow, actor: AuthUser,
  input: Omit<DraftLease, 'epoch'> & { expected_epoch?: number }, target: { kind: ContentKind, id: string }) {
  if ((input.expected_epoch !== undefined && Number(row.lease_epoch) !== input.expected_epoch) || await remaining_lease_ms(connection, row))
    return false
  await connection.execute(`UPDATE content_story_drafts SET lease_epoch = lease_epoch + 1, lease_actor_id = ?, lease_session_id = ?, lease_page_id = ?, lease_token_hash = ?,
    lease_until = TIMESTAMPADD(MICROSECOND, ?, CURRENT_TIMESTAMP(3)), last_command_seq = 0, last_command_hash = NULL, last_command_result = NULL WHERE id = ?`,
  [actor.id, actor.session_id, input.page_id, editor_token_hash(input.token), draft_lease_ms() * 1000, row.id])
  await enqueue_draft_refresh(connection, target.kind, { id: target.id })
  return true
}

export async function update_draft_lease(connection: Connection, id: string, release: boolean, command?: { receipt: DraftReceipt, fingerprint: string }) {
  const record = command ? 'last_command_seq = ?, last_command_hash = ?, last_command_result = CAST(? AS JSON), ' : ''
  const until = release ? 'NULL' : 'TIMESTAMPADD(MICROSECOND, ?, CURRENT_TIMESTAMP(3))'
  await connection.execute(`UPDATE content_story_drafts SET ${record}lease_until=${until} WHERE id=?`, [
    ... (command ? [command.receipt.seq, command.fingerprint, JSON.stringify(command.receipt)] : []),
    ... (release ? [] : [draft_lease_ms() * 1000]), id,
  ])
}
