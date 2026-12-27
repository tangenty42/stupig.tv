import type { AuthUser } from '@server/types/auth'
import type { DraftLease } from '@shared/types/content-draft'
import type { Connection, RowDataPacket } from 'mysql2/promise'
import { createHash } from 'node:crypto'
import { draft_lease_ms } from '@shared/content-draft'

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

export async function acquire_draft_lease(connection: Connection, id: string, actor: AuthUser, page_id: string, token: string) {
  await connection.execute(`UPDATE content_story_drafts SET lease_epoch = lease_epoch + 1, lease_actor_id = ?, lease_session_id = ?, lease_page_id = ?, lease_token_hash = ?,
    lease_until = TIMESTAMPADD(MICROSECOND, ?, CURRENT_TIMESTAMP(3)), last_command_seq = 0, last_command_hash = NULL, last_command_result = NULL WHERE id = ?`,
  [actor.id, actor.session_id, page_id, editor_token_hash(token), draft_lease_ms() * 1000, id])
}
