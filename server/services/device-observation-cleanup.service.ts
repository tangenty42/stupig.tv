import type { RowDataPacket } from 'mysql2/promise'
import { runtime_config } from '@config/loader'
import { db } from '@server/lib/db'
import { createServerClient } from '@tangenty42/thirdsword/server'
import { expired, pending_erasure } from './background/maintenance-queries'

// Only locally recorded, withdrawn request IDs are eligible. An erase is
// idempotent even when it reaches ThirdSword before a concurrent ticket request.
async function erase_pending(signal: AbortSignal, user_id?: number) {
  const { thirdsword } = runtime_config()
  if (! thirdsword || signal.aborted)
    return
  const { appId, apiOrigin, keyId, secret } = thirdsword
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT BIN_TO_UUID(request_id) id FROM device_observation_consents
     WHERE ${pending_erasure}${user_id === undefined ? '' : ' AND user_id=?'} ORDER BY withdrawn_at LIMIT 12`,
    user_id === undefined ? [appId] : [appId, user_id],
  )
  if (! rows.length)
    return
  const client = createServerClient({ appId, endpoint: apiOrigin, keyId, secret })
  let failed = false
  for (const row of rows) {
    if (signal.aborted)
      return
    try {
      await client.eraseObservation(row.id, { signal, timeoutMs: 3000 })
      await db.execute(
        `UPDATE device_observation_consents SET erased_at=UTC_TIMESTAMP(3)
         WHERE ${pending_erasure} AND request_id=UUID_TO_BIN(?)`,
        [appId, row.id],
      )
    }
    catch {
      failed = true
    }
  }
  if (failed)
    throw new Error('Device observation erasure pending')
}

export async function withdraw_observations(user_id: number, app: string) {
  await db.execute(
    `UPDATE device_observation_consents SET withdrawn_at=UTC_TIMESTAMP(3),
       identity_id=NULL, match_kind=NULL, match_score=NULL, attempt_id=NULL
     WHERE user_id=? AND app_id=? AND withdrawn_at IS NULL AND expires_at>UTC_TIMESTAMP(3)`,
    [user_id, app],
  )
  await erase_pending(AbortSignal.timeout(3500), user_id).catch(() => {})
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT 1 FROM device_observation_consents WHERE ${pending_erasure} AND user_id=? LIMIT 1`, [app, user_id],
  )
  return { pending: rows.length > 0 }
}

export async function sweep_device_observations(signal: AbortSignal) {
  if (signal.aborted)
    return
  await db.execute(`DELETE FROM device_observation_consents WHERE ${expired} ORDER BY expires_at LIMIT 500`)
  await erase_pending(signal)
}
