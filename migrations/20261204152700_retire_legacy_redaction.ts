import type { RowDataPacket } from 'mysql2/promise'
import type { MigrationReadContext } from '../scripts/migration/contract'
import { define_migration } from '../scripts/migration/contract'

async function attachment_schema({ db }: MigrationReadContext) {
  const [columns] = await db.query<(RowDataPacket & { name: string })[]>(`SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'content_story_attachments'
      AND COLUMN_NAME IN ('redacted_display_key', 'redacted_fallback_key', 'redacted_metadata', 'redacted_lqip', 'redacted_revision', 'link_version_seed')`)
  if (columns.length === 1 && columns[0]!.name === 'link_version_seed')
    return 'current'
  if (columns.length === 5 && ! columns.some(column => column.name === 'link_version_seed'))
    return 'legacy'
  return 'unexpected'
}

async function plan(context: MigrationReadContext) {
  const schema = await attachment_schema(context)
  if (schema === 'current')
    return { summary: '旧删减版字段已退役' }
  if (schema !== 'legacy')
    return { summary: '附件表结构不符合预期', blocked: true }
  const [[row]] = await context.db.query<RowDataPacket[]>(`SELECT
    (SELECT COUNT(*) FROM content_story_attachments WHERE redacted_display_key IS NOT NULL OR redacted_fallback_key IS NOT NULL OR redacted_metadata IS NOT NULL OR redacted_lqip IS NOT NULL) AS legacy_attachments,
    (SELECT COUNT(*) FROM content_transfer_sessions WHERE status NOT IN ('completed', 'cancelled', 'expired')
      AND (intent->>'$.purpose' = 'redact' OR intent->>'$.image.mode' = 'redacted'
        OR intent->>'$.redacted_policy' IN ('keep', 'discard') OR intent->>'$.image.redacted_policy' IN ('keep', 'discard'))) AS legacy_transfers,
    (SELECT COUNT(*) FROM content_image_jobs WHERE status NOT IN ('completed', 'cancelled')
      AND (intent->>'$.mode' = 'redacted' OR intent->>'$.redacted_policy' IN ('keep', 'discard'))) AS legacy_image_jobs`)
  const counts = {
    legacy_attachments: Number(row!.legacy_attachments),
    legacy_transfers: Number(row!.legacy_transfers),
    legacy_image_jobs: Number(row!.legacy_image_jobs),
  }
  return { summary: '检查旧删减版数据和未结束的旧任务', counts, blocked: Object.values(counts).some(count => count > 0) }
}

export default define_migration({
  plan,
  async apply(context) {
    if (await attachment_schema(context) === 'current')
      return
    if ((await plan(context)).blocked)
      throw new Error('旧删减版数据或任务仍需处理')
    // Maintenance stops app and worker writes. Rename the seed in the same DDL to preserve links.
    await context.db.query(`ALTER TABLE content_story_attachments
      DROP COLUMN redacted_display_key, DROP COLUMN redacted_fallback_key,
      DROP COLUMN redacted_metadata, DROP COLUMN redacted_lqip,
      RENAME COLUMN redacted_revision TO link_version_seed`)
  },
  async verify(context) {
    return await attachment_schema(context) === 'current'
  },
})
