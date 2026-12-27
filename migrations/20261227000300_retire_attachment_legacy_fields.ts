import type { RowDataPacket } from 'mysql2/promise'
import type { MigrationReadContext } from '../scripts/migration/contract'
import { define_migration } from '../scripts/migration/contract'

const changes = [
  { table: 'content_transfer_sessions', columns: ['error_code', 'replacement_attachment_id'] },
  { table: 'content_transfer_attempts', columns: ['revision', 'object_etag', 'oss_version_id'] },
  { table: 'content_transfer_parts', columns: ['range_start'] },
  { table: 'content_image_attempts', columns: ['execution_epoch'] },
]

// The verified identity lives in the session receipt. Transfer attempts still fence
// uploads by epoch, while image processing is fenced by the job itself.
const required = {
  content_transfer_sessions: ['id', 'actor_id', 'scope_id', 'operation', 'status', 'intent', 'revision', 'result', 'expected_size', 'execution_epoch', 'executor_id', 'lease_until', 'active_attempt_id', 'source_attachment_id', 'target_parent_id', 'target_name_key', 'reserved_parent_id', 'reserved_name_key', 'reserved_source_id'],
  content_transfer_attempts: ['id', 'session_id', 'execution_epoch', 'target_key', 'upload_id', 'part_size', 'status', 'cleanup_required'],
  content_transfer_parts: ['attempt_id', 'part_number', 'byte_length', 'etag'],
  content_upload_part_grants: ['attempt_id', 'part_number', 'byte_length', 'content_md5'],
  content_image_jobs: ['id', 'status', 'intent', 'execution_epoch', 'active_attempt_id', 'result', 'error_code'],
  content_image_attempts: ['id', 'job_id', 'display_key', 'fallback_key', 'cleanup_required', 'adopted'],
}

async function inspect({ db }: MigrationReadContext) {
  const tables = Object.keys(required)
  const [rows] = await db.execute<RowDataPacket[]>(`SELECT table_name AS tbl, column_name AS col
    FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name IN (${tables.map(() => '?').join(',')})`, tables)
  const fields = new Set(rows.map(row => `${row.tbl}.${row.col}`))
  const count = (table: string, columns: string[]) => columns.filter(column => fields.has(`${table}.${column}`)).length
  const pending = changes.filter(change => count(change.table, change.columns) > 0)
  // Each table is altered in a single atomic DDL. A partial group is schema drift.
  const counts = {
    pending_columns: pending.reduce((total, change) => total + count(change.table, change.columns), 0),
    missing_dependencies: Object.entries(required).filter(([table, columns]) => count(table, columns) !== columns.length).length,
    partial_groups: pending.filter(change => count(change.table, change.columns) !== change.columns.length).length,
    non_null_error_codes: 0,
    legacy_transfers: 0,
    legacy_replacements: 0,
    legacy_image_jobs: 0,
  }
  if (! counts.missing_dependencies && ! counts.partial_groups) {
    const old_session = fields.has('content_transfer_sessions.error_code')
    const active = 'status IN (\'queued\', \'uploading\', \'running\', \'verifying\')'
    // A failed image job can still be retried. Completed intents and receipts
    // remain untouched, including those using the old redaction format.
    const [[row]] = await db.query<RowDataPacket[]>(`SELECT
      ${old_session ? 'COUNT(error_code)' : '0'} AS non_null_error_codes,
      COUNT(CASE WHEN ${active} AND (intent->>'$.purpose' = 'redact' OR intent->>'$.image.mode' = 'redacted'
        OR intent->>'$.redacted_policy' IN ('keep', 'discard') OR intent->>'$.image.redacted_policy' IN ('keep', 'discard')) THEN 1 END) AS legacy_transfers,
      COUNT(CASE WHEN ${active} AND (${old_session ? 'replacement_attachment_id IS NOT NULL OR ' : ''}JSON_CONTAINS_PATH(intent, 'one', '$.replacement')) THEN 1 END) AS legacy_replacements,
      (SELECT COUNT(*) FROM content_image_jobs WHERE status NOT IN ('completed', 'cancelled')
        AND (intent->>'$.mode' = 'redacted' OR intent->>'$.redacted_policy' IN ('keep', 'discard'))) AS legacy_image_jobs
      FROM content_transfer_sessions`)
    counts.non_null_error_codes = Number(row!.non_null_error_codes)
    counts.legacy_transfers = Number(row!.legacy_transfers)
    counts.legacy_replacements = Number(row!.legacy_replacements)
    counts.legacy_image_jobs = Number(row!.legacy_image_jobs)
  }
  const blocked = counts.missing_dependencies > 0 || counts.partial_groups > 0 || counts.non_null_error_codes > 0
    || counts.legacy_transfers > 0 || counts.legacy_replacements > 0 || counts.legacy_image_jobs > 0
  return { report: { summary: '移除附件上传、分片和图片处理的旧字段', counts, blocked }, pending }
}

export default define_migration({
  async plan(context) {
    return (await inspect(context)).report
  },
  async apply(context) {
    const { report, pending } = await inspect(context)
    if (report.blocked)
      throw new Error('附件结构、错误记录或未结束的旧任务需要核对，已停止清理旧字段')
    for (const { table, columns } of pending) {
      await context.assert_active()
      await context.db.query(`ALTER TABLE ${table} ${columns.map(column => `DROP COLUMN ${column}`).join(', ')}`)
    }
  },
  async verify(context) {
    const { report, pending } = await inspect(context)
    return ! report.blocked && pending.length === 0
  },
})
