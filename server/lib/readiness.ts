import type { RowDataPacket } from 'mysql2/promise'
import { db } from './db'

export async function completed_migrations() {
  const [rows] = await db.execute<RowDataPacket[]>('SELECT COUNT(*) AS applied FROM migration_runs WHERE status = \'completed\'')
  return Number((rows[0] as { applied: number } | undefined)?.applied ?? 0)
}
