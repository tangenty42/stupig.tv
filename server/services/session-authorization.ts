import type { Connection, RowDataPacket } from 'mysql2/promise'
import { ApiError } from '@server/errors/ApiError'
import { database_now } from '@server/lib/database-time'

/** A login may reuse the same session row. Check the presented token generation under the session lock. */
export async function require_live_session(
  connection: Pick<Connection, 'execute'>,
  session_id: number,
  generation_id: number | undefined,
  lock: 'share' | 'update',
  user_id?: number,
) {
  if (! Number.isSafeInteger(generation_id))
    throw new ApiError(401, '登录状态无效，请重新登录')
  const [sessions] = await connection.execute<RowDataPacket[]>(
    `SELECT user_id, is_logged_out, UNIX_TIMESTAMP(expires_at) * 1000 AS expires_ms FROM user_login_sessions WHERE id = ? ${lock === 'update' ? 'FOR UPDATE' : 'FOR SHARE'}`,
    [session_id],
  )
  const [tokens] = await connection.execute<RowDataPacket[]>(
    'SELECT session_id, UNIX_TIMESTAMP(expires_at) * 1000 AS expires_ms FROM user_login_session_tokens WHERE id = ? FOR SHARE',
    [generation_id!],
  )
  // CURRENT_TIMESTAMP in a locking SELECT is the statement start, before any wait.
  const now = await database_now(connection)
  const session = sessions[0]
  const token = tokens[0]
  if (! session || session.is_logged_out || (user_id !== undefined && Number(session.user_id) !== user_id)
    || ! (Number(session.expires_ms) > now) || ! token || Number(token.session_id) !== session_id || ! (Number(token.expires_ms) > now)) {
    throw new ApiError(401, '当前登录会话已失效')
  }
}
