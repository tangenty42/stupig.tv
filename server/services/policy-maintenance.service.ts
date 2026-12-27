import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import { db } from '@server/lib/db'
import { publish_refresh, sync_resource } from '@server/lib/sync'
import { pending_policy_notifications, stale_visit } from './background/maintenance-queries'

export async function sweep_policies(signal: AbortSignal) {
  if (signal.aborted)
    return
  const [due] = await db.query<RowDataPacket[]>(`SELECT CAST(v.id AS CHAR) id FROM ${pending_policy_notifications} LIMIT 100`)
  if (due.length && ! signal.aborted) {
    publish_refresh({ resource: sync_resource('policies', 'all') })
    await db.query('UPDATE policy_version_settings SET notified_at=UTC_TIMESTAMP(6) WHERE version_id IN (?)', [due.map(r => r.id)])
  }
  if (signal.aborted)
    return
  const [result] = await db.query<ResultSetHeader>(`DELETE FROM content_story_readers WHERE ${stale_visit} ORDER BY visits_epoch,story_id,user_id LIMIT 500`)
  if (result.affectedRows === 500 || due.length === 100)
    return { retryAfterSeconds: 2 }
}
