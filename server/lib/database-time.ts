import type { Connection, RowDataPacket } from 'mysql2/promise'

export async function database_now(connection: Pick<Connection, 'execute'>) {
  const [rows] = await connection.execute<RowDataPacket[]>('SELECT UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3)) * 1000 AS now_ms')
  return Number(rows[0]!.now_ms)
}
