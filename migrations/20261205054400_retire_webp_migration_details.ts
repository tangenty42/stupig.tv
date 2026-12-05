import type { RowDataPacket } from 'mysql2/promise'
import type { MigrationReadContext } from '../scripts/migration/contract'
import { define_migration } from '../scripts/migration/contract'

async function table_exists({ db }: MigrationReadContext) {
  const [[row]] = await db.query<RowDataPacket[]>(`SELECT EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = DATABASE() AND table_name = 'content_webp_migration_objects'
  ) AS present`)
  return Boolean(Number(row!.present))
}

async function plan(context: MigrationReadContext) {
  if (! await table_exists(context))
    return { summary: 'WebP 迁移明细表已退役' }
  const [[row]] = await context.db.execute<RowDataPacket[]>(`SELECT COUNT(*) AS total,
    COUNT(CASE WHEN adopted <> 1 THEN 1 END) AS pending,
    EXISTS (SELECT 1 FROM migration_runs WHERE filename = ? AND status = 'completed' AND finished_at IS NOT NULL) AS completed
    FROM content_webp_migration_objects`, ['20261101133000_content_webp.ts'])
  const counts = { total: Number(row!.total), pending: Number(row!.pending) }
  return { summary: '检查 WebP 迁移回执和未采用明细', counts, blocked: counts.pending > 0 || (counts.total > 0 && ! Number(row!.completed)) }
}

export default define_migration({
  plan,
  async apply(context) {
    if ((await plan(context)).blocked)
      throw new Error('WebP 迁移完成回执或采用状态不完整')
    await context.db.query('DROP TABLE IF EXISTS content_webp_migration_objects')
  },
  async verify(context) {
    return ! await table_exists(context)
  },
})
