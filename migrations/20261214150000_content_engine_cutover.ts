import type { RowDataPacket } from 'mysql2/promise'
import type { MigrationReadContext } from '../scripts/migration/contract'
import { define_migration } from '../scripts/migration/contract'

async function table_exists({ db }: MigrationReadContext, table: string) {
  const [[row]] = await db.execute<RowDataPacket[]>('SELECT 1 FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name=?', [table])
  return Boolean(row)
}

async function column_nullable({ db }: MigrationReadContext, table: string, column: string) {
  const [[row]] = await db.execute<RowDataPacket[]>(
    'SELECT is_nullable AS nullable FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name=? AND column_name=?',
    [table, column],
  )
  return row?.nullable === 'YES'
}

async function attachment_owner(context: MigrationReadContext) {
  return await column_nullable(context, 'content_attachments', 'entry_id') ? 'entry_id' : 'story_id'
}

async function fk_exists({ db }: MigrationReadContext, name: string) {
  const [[row]] = await db.execute<RowDataPacket[]>(
    'SELECT 1 FROM information_schema.referential_constraints WHERE constraint_schema=DATABASE() AND constraint_name=?', [name],
  )
  return Boolean(row)
}

export default define_migration({
  async plan(context) {
    const table = await table_exists(context, 'content_attachments') ? 'content_attachments' : 'content_story_attachments'
    const column = table === 'content_attachments' ? await attachment_owner(context) : 'story_id'
    const [[r]] = await context.db.execute<RowDataPacket[]>(`SELECT COUNT(*) AS orphan FROM ${table} a
      WHERE a.${column} IS NOT NULL AND NOT EXISTS(SELECT 1 FROM content_entries e WHERE e.id=a.${column})`)
    const orphan = Number(r?.orphan)
    return { summary: '切换附件归属及档案版本写入，保留旧源码和协议历史供核对', blocked: orphan > 0, counts: { orphan } }
  },
  async apply(context) {
    const { db } = context
    await db.query(`CREATE TABLE IF NOT EXISTS content_legal_workspaces (
      entry_id BIGINT UNSIGNED PRIMARY KEY, namespace_revision BIGINT UNSIGNED NOT NULL DEFAULT 0,
      CONSTRAINT legal_workspace_entry FOREIGN KEY(entry_id) REFERENCES content_entries(id) ON DELETE CASCADE
    ) ENGINE=InnoDB`)
    await db.query(`INSERT INTO content_legal_workspaces(entry_id) SELECT id FROM content_entries e WHERE kind='legal'
      AND NOT EXISTS(SELECT 1 FROM content_legal_workspaces w WHERE w.entry_id=e.id)`)
    if (await table_exists(context, 'content_story_attachments'))
      await db.query('RENAME TABLE content_story_attachments TO content_attachments')
    if (await attachment_owner(context) === 'story_id') {
      await db.query(`ALTER TABLE content_attachments RENAME COLUMN story_id TO entry_id,
        MODIFY scope_id BIGINT UNSIGNED GENERATED ALWAYS AS (IFNULL(entry_id,0)) STORED`)
    }
    if (! await fk_exists(context, 'attachment_content_entry')) {
      await db.query(`ALTER TABLE content_attachments ADD file_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
        ADD CONSTRAINT attachment_content_entry FOREIGN KEY(entry_id) REFERENCES content_entries(id),
        ADD CONSTRAINT attachment_frozen_version FOREIGN KEY(entry_id,frozen_at_version) REFERENCES content_versions(entry_id,version)`)
    }
    if (! await fk_exists(context, 'draft_content_entry')) {
      await db.query(`ALTER TABLE content_story_drafts MODIFY entry_id BIGINT UNSIGNED NOT NULL,
        ADD CONSTRAINT draft_content_entry FOREIGN KEY(entry_id) REFERENCES content_entries(id) ON DELETE CASCADE`)
    }
    if (! await fk_exists(context, 'story_content_entry')) {
      await db.query(`ALTER TABLE content_stories ADD entry_kind ENUM('story','legal') NOT NULL DEFAULT 'story',
        ADD CONSTRAINT story_kind CHECK(entry_kind='story'),
        ADD CONSTRAINT story_content_entry FOREIGN KEY(entry_kind,id) REFERENCES content_entries(kind,id)`)
    }
    if (! await column_nullable(context, 'policies', 'legacy_policy_key')) {
      await db.query(`ALTER TABLE policies CHANGE policy_key legacy_policy_key VARCHAR(48) CHARACTER SET ascii COLLATE ascii_bin NULL`)
    }
    // The historical columns remain available until the data comparison is accepted.
    await db.query('DROP TRIGGER IF EXISTS content_stories_body_revision_before_update')
    if (! await column_nullable(context, 'content_stories', 'markdown')) {
      await db.query(`ALTER TABLE content_stories
        MODIFY title VARCHAR(120) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL,
        MODIFY event_precision ENUM('day','month') NULL,MODIFY event_dates JSON NULL,
        MODIFY markdown MEDIUMTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL`)
    }
    if (! await column_nullable(context, 'content_story_drafts', 'markdown')) {
      await db.query(`ALTER TABLE content_story_drafts MODIFY markdown MEDIUMTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL`)
    }
  },
  async verify(context) {
    return await table_exists(context, 'content_attachments')
      && ! await table_exists(context, 'content_story_attachments')
      && await fk_exists(context, 'attachment_content_entry')
      && await fk_exists(context, 'attachment_frozen_version')
      && await attachment_owner(context) === 'entry_id'
      && await fk_exists(context, 'draft_content_entry')
      && await fk_exists(context, 'story_content_entry')
      && await table_exists(context, 'content_legal_workspaces')
      && await column_nullable(context, 'content_stories', 'markdown')
      && await column_nullable(context, 'content_story_drafts', 'markdown')
  },
})
