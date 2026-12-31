import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import { db } from '@server/lib/db'
import { transaction } from '@server/lib/transaction'
import { policy_directory_resource } from '@shared/types/sync'
import { pending_policy_notifications, stale_visit } from './background/maintenance-queries'
import { enqueue_content_refresh } from './content/sync-outbox.repository'

export async function sweep_policies(signal: AbortSignal) {
  if (signal.aborted)
    return
  const count = await transaction(async (c) => {
    const [due] = await c.query<RowDataPacket[]>(`SELECT CAST(v.id AS CHAR) id FROM ${pending_policy_notifications}
      LIMIT 100 FOR UPDATE SKIP LOCKED`)
    if (! due.length || signal.aborted)
      return 0
    // notified_at records the durable handoff. The outbox owns all delivery retries.
    await enqueue_content_refresh(c, [policy_directory_resource])
    await c.query('UPDATE policy_version_settings SET notified_at=UTC_TIMESTAMP(6) WHERE version_id IN (?)', [due.map(r => r.id)])
    return due.length
  })
  if (signal.aborted)
    return
  const [result] = await db.query<ResultSetHeader>(`DELETE FROM content_story_readers WHERE ${stale_visit} ORDER BY visits_epoch,story_id,user_id LIMIT 500`)
  if (result.affectedRows === 500 || count === 100)
    return { retryAfterSeconds: 2 }
}
