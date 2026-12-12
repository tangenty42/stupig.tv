import type { RowDataPacket } from 'mysql2/promise'
import { db } from '@server/lib/db'
import { make_token_hash, verify_auth_token } from '@server/lib/session'

// Read-only proof for a matching legacy cookie. Do not renew the JWT, update
// presence or populate auth_user on anonymous routes during migration.
export async function matches_session(token: string, uuid: string) {
  let payload
  try {
    payload = verify_auth_token(token)
  }
  catch {
    return false
  }
  const [rows] = await db.execute<RowDataPacket[]>(`
    SELECT 1 FROM user_login_session_tokens t
    JOIN user_login_sessions s ON s.id = t.session_id
    JOIN users u ON u.id = s.user_id
    WHERE t.token_hash = ? AND s.user_id = ? AND BINARY s.identity_token = ?
      AND u.is_banned = 0 AND s.is_logged_out = 0
      AND t.expires_at > NOW() AND s.expires_at > NOW()
    LIMIT 1
  `, [await make_token_hash(token), payload.sub, uuid])
  return rows.length > 0
}
