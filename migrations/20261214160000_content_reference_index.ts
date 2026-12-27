import type { RowDataPacket } from 'mysql2/promise'
import { parseArchive } from '@stupig/stml'
import { define_migration } from '../scripts/migration/contract'
import { index_content_version } from '../server/services/content/version.repository'

const batchSize = 20

export default define_migration({
  async plan({ db }) {
    const [[row]] = await db.execute<RowDataPacket[]>(`SELECT COUNT(*) AS total FROM content_versions v
      JOIN content_entries e ON e.id=v.entry_id WHERE e.kind='story'`)
    return { summary: '重新建立存量档案正式版及草稿引用的目标绑定', counts: { total: Number(row?.total) } }
  },
  async apply(context) {
    let after = typeof context.checkpoint.value === 'string' ? context.checkpoint.value : '0'
    for (;;) {
      await context.assert_active()
      const [rows] = await context.db.execute<RowDataPacket[]>(`SELECT CAST(v.id AS CHAR) id,CAST(v.entry_id AS CHAR) entry_id,v.source
        FROM content_versions v JOIN content_entries e ON e.id=v.entry_id WHERE e.kind='story' AND v.id>?
        ORDER BY v.id LIMIT ${batchSize}`, [after])
      if (! rows.length)
        return
      after = String(rows.at(- 1)!.id)
      await context.transaction(async (db) => {
        for (const row of rows) {
          const parsed = parseArchive(row.source, { lintFormatting: false })
          const index = await index_content_version(db, row.id, row.entry_id, row.source, parsed, false)
          await db.execute('UPDATE content_versions SET analysis=JSON_SET(COALESCE(analysis,JSON_OBJECT()),\'$.references\',?) WHERE id=?', [index.references, row.id])
        }
        await context.checkpoint.save(after)
      })
    }
  },
  async verify({ db }) {
    const [[row]] = await db.execute<RowDataPacket[]>(`SELECT COUNT(*) AS mismatch FROM content_versions v JOIN content_entries e ON e.id=v.entry_id
      WHERE e.kind='story' AND NOT (v.analysis->>'$.references'<=>(SELECT COUNT(*) FROM content_references r WHERE r.version_id=v.id))`)
    return Number(row?.mismatch) === 0
  },
})
