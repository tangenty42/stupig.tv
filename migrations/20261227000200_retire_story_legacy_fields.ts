import type { RowDataPacket } from 'mysql2/promise'
import type { MigrationReadContext } from '../scripts/migration/contract'
import { define_migration } from '../scripts/migration/contract'

const changes = [
  {
    table: 'content_stories',
    columns: ['created_by', 'created_at', 'updated_at', 'namespace_floor'],
    dependencies: ['DROP FOREIGN KEY fk_content_stories_creator', 'DROP INDEX idx_content_stories_created_by', 'DROP INDEX idx_content_stories_updated_at'],
  },
  {
    table: 'content_story_drafts',
    columns: ['updated_by', 'created_at', 'updated_at'],
    dependencies: ['DROP INDEX idx_content_draft_updated'],
  },
  { table: 'content_title_namespace', columns: ['revision_floor'], dependencies: [] },
  { table: 'content_attachments', columns: ['source_display_key', 'is_edited'], dependencies: [] },
]

// The draft creator still identifies retried requests. The counters and rename journal
// survive independently of the retired history floors. Visits must never be imported.
const required = {
  content_stories: ['id', 'entry_kind', 'namespace_revision'],
  content_story_drafts: ['id', 'story_id', 'entry_id', 'created_by', 'create_request_id', 'namespace_revision', 'title_revision', 'published_main_revision', 'lease_epoch'],
  content_title_namespace: ['id', 'revision'],
  content_reference_journals: ['scope_id', 'revision', 'entry_index', 'node_id', 'from_ref', 'to_ref', 'from_key', 'to_key', 'is_folder'],
  content_attachments: ['original_key', 'display_key', 'fallback_key', 'node_revision', 'image_revision', 'read_revision'],
  content_entries: ['created_by', 'created_at'],
  content_versions: ['version', 'revision', 'source_revision', 'created_at', 'updated_at', 'updated_by'],
  content_story_views: ['story_id', 'total'],
  content_story_readers: ['story_id', 'user_id', 'last_viewed_at', 'visits_epoch'],
}
const old_visits = ['story_id', 'visitor_key', 'user_id', 'last_viewed_at']

async function inspect({ db }: MigrationReadContext) {
  const tables = [... Object.keys(required), 'content_story_visits']
  const [rows] = await db.execute<RowDataPacket[]>(`SELECT table_name AS tbl, column_name AS col
    FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name IN (${tables.map(() => '?').join(',')})`, tables)
  const fields = new Set(rows.map(row => `${row.tbl}.${row.col}`))
  const count = (table: string, columns: string[]) => columns.filter(column => fields.has(`${table}.${column}`)).length
  const missing = Object.entries(required).filter(([table, columns]) => count(table, columns) !== columns.length).length
  const pending = changes.filter(change => count(change.table, change.columns) > 0)
  // A single InnoDB ALTER commits a whole group. A subset indicates schema drift.
  const partial = pending.filter(change => count(change.table, change.columns) !== change.columns.length).length
  const visits = rows.filter(row => row.tbl === 'content_story_visits').length
  const unexpected_visits = visits > 0 && (visits !== old_visits.length || count('content_story_visits', old_visits) !== old_visits.length)
  const report = {
    summary: '移除档案旧时间与人员字段、历史下限、图片编辑标记及旧访客表',
    counts: {
      pending_columns: pending.reduce((total, change) => total + count(change.table, change.columns), 0),
      old_visits_table: Number(visits > 0), missing_dependencies: missing, partial_groups: partial, unexpected_visits: Number(unexpected_visits),
    },
    blocked: missing > 0 || partial > 0 || unexpected_visits,
  }
  return { report, pending, visits }
}

export default define_migration({
  async plan(context) {
    return (await inspect(context)).report
  },
  async apply(context) {
    const { report, pending, visits } = await inspect(context)
    if (report.blocked)
      throw new Error('档案结构与预期不符，已停止清理旧字段')
    for (const { table, columns, dependencies } of pending) {
      await context.assert_active()
      const clauses = [... dependencies, ... columns.map(column => `DROP COLUMN ${column}`)]
      await context.db.query(`ALTER TABLE ${table} ${clauses.join(', ')}`)
    }
    if (visits) {
      await context.assert_active()
      await context.db.query('DROP TABLE content_story_visits')
    }
  },
  async verify(context) {
    const { report, pending, visits } = await inspect(context)
    return ! report.blocked && pending.length === 0 && visits === 0
  },
})
