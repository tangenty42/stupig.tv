import type { PoolConnection } from 'mysql2/promise'
import { db } from './db'

type Work<T> = (connection: PoolConnection) => Promise<T>

/** Optional routing reads must finish in autocommit before taking the transaction's snapshot. */
export async function transaction<T>(run: Work<T>, before_begin?: Work<void>) {
  const connection = await db.getConnection()
  let settled = false
  try {
    await before_begin?.(connection)
    await connection.beginTransaction()
    const result = await run(connection)
    await connection.commit()
    settled = true
    return result
  }
  catch (error) {
    await connection.rollback()
    settled = true
    throw error
  }
  finally {
    // An unsuccessful rollback can leave locks and pending changes on this connection.
    if (settled)
      connection.release()
    else connection.destroy()
  }
}
