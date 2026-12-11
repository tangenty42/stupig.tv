import type { RowDataPacket } from 'mysql2/promise'
import type { MigrationReadContext } from '../scripts/migration/contract'
import { define_migration } from '../scripts/migration/contract'

async function has_cover_label({ db }: MigrationReadContext) {
  const [columns] = await db.query<RowDataPacket[]>('SHOW COLUMNS FROM content_stories WHERE Field = \'cover_label\'')
  return columns.length > 0
}

async function plan(context: MigrationReadContext) {
  if (! await has_cover_label(context))
    return { summary: '旧封面说明列已删除', counts: { column_present: 0, nonempty: 0 }, blocked: false }
  const [[row]] = await context.db.query<RowDataPacket[]>('SELECT COUNT(*) AS nonempty FROM content_stories WHERE OCTET_LENGTH(cover_label) > 0')
  const nonempty = Number(row!.nonempty)
  return { summary: '检查旧封面说明存量', counts: { column_present: 1, nonempty }, blocked: nonempty > 0 }
}

export default define_migration({
  plan,
  async apply(context) {
    const report = await plan(context)
    if (report.blocked)
      throw new Error('仍有非空旧封面说明')
    if (report.counts.column_present)
      await context.db.query('ALTER TABLE content_stories DROP COLUMN cover_label')
  },
  async verify(context) {
    return ! await has_cover_label(context)
  },
})
