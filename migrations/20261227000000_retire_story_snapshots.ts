import type { RowDataPacket } from 'mysql2/promise'
import type { MigrationReadContext } from '../scripts/migration/contract'
import { define_migration } from '../scripts/migration/contract'

const story = {
  table: 'content_stories',
  columns: ['title', 'label', 'description', 'cover', 'cover_version', 'event_precision', 'event_dates',
    'public_html_body', 'revision', 'body_revision'],
  constraints: ['DROP INDEX uq_content_stories_title'],
}
const draft = {
  table: 'content_story_drafts',
  columns: ['draft_revision'],
  constraints: [] as string[],
}

// Each table is altered in a single atomic DDL. A partial set within one table is unexpected.
async function remaining({ db }: MigrationReadContext, group: typeof story) {
  const [columns] = await db.query<RowDataPacket[]>(`SHOW COLUMNS FROM ${group.table}`)
  const names = new Set(columns.map(row => row.Field))
  if (names.has('markdown'))
    throw new Error('必须先完成档案旧源码核对')
  return group.columns.filter(name => names.has(name)).length
}

// An old title identifies a pre-cutover publication. Re-publication replaces the entire
// version. ID conversion can also change a cover without changing the publication number.
async function invalid_stories({ db }: MigrationReadContext) {
  const [[row]] = await db.query<RowDataPacket[]>(`SELECT COUNT(*) - COUNT(CASE WHEN
      v.version>=s.revision AND v.revision=v.version AND v.source_revision>=s.body_revision
      AND v.cancelled_at IS NULL AND v.effective_at<=UTC_TIMESTAMP(6)
      AND v.source_hash=UNHEX(SHA2(CAST(v.source AS BINARY),256))
      AND JSON_CONTAINS_PATH(v.metadata,'all','$.title','$.label','$.description','$.cover',
        '$.cover_version','$.event_precision','$.event_dates')
      AND (v.version>s.revision OR (s.title IS NULL AND s.event_precision IS NULL AND s.event_dates IS NULL
        AND OCTET_LENGTH(s.label)=0 AND OCTET_LENGTH(s.description)=0 AND OCTET_LENGTH(s.cover)=0 AND s.cover_version IS NULL) OR (
        CAST(v.metadata->>'$.title' AS BINARY)=CAST(s.title AS BINARY)
        AND CAST(v.metadata->>'$.label' AS BINARY)=CAST(s.label AS BINARY)
        AND CAST(v.metadata->>'$.description' AS BINARY)=CAST(s.description AS BINARY)
        AND v.metadata->>'$.event_precision'=s.event_precision AND v.metadata->'$.event_dates'=s.event_dates
        AND CAST(v.metadata->>'$.cover_version' AS BINARY)=CAST(COALESCE(s.cover_version,'null') AS BINARY)
        AND (CAST(v.metadata->>'$.cover' AS BINARY)=CAST(s.cover AS BINARY)
          OR (v.source_revision>s.body_revision AND s.cover<>'' AND EXISTS (
            SELECT 1 FROM content_references r WHERE r.version_id=v.id AND r.context='cover' AND r.scheme='att'
              AND r.attachment_id IS NOT NULL AND r.destination=v.metadata->>'$.cover'
          )))
      )) THEN 1 END) AS invalid
    FROM content_stories s
    LEFT JOIN content_entries e ON e.id=s.id AND e.kind='story'
    LEFT JOIN content_versions v ON v.id=(SELECT MAX(p.id) FROM content_versions p
      WHERE p.entry_id=e.id AND p.version IS NOT NULL HAVING COUNT(*)=1)`)
  return Number(row!.invalid)
}

async function invalid_drafts({ db }: MigrationReadContext) {
  // Legal entries also use this table for leases, including when no editable version exists.
  const [[row]] = await db.query<RowDataPacket[]>(`SELECT COUNT(*) - COUNT(CASE WHEN
      (e.kind='legal' AND d.story_id IS NULL)
      OR (e.kind='story' AND (d.story_id IS NULL OR d.story_id=e.id)
        AND v.revision>=d.draft_revision AND v.source_revision>=d.draft_revision
        AND v.source_hash=UNHEX(SHA2(CAST(v.source AS BINARY),256)))
      THEN 1 END) AS invalid
    FROM content_story_drafts d
    LEFT JOIN content_entries e ON e.id=d.entry_id
    LEFT JOIN content_versions v ON v.entry_id=e.id AND v.draft_slot=1`)
  return Number(row!.invalid)
}

async function plan(context: MigrationReadContext) {
  const story_columns = await remaining(context, story)
  const draft_columns = await remaining(context, draft)
  const partial = (story_columns !== 0 && story_columns !== story.columns.length)
    || (draft_columns !== 0 && draft_columns !== draft.columns.length)
  const story_invalid = story_columns === story.columns.length ? await invalid_stories(context) : 0
  const draft_invalid = draft_columns === draft.columns.length ? await invalid_drafts(context) : 0
  return {
    summary: '核对当前正式版摘要和草稿修订，移除档案旧快照列',
    counts: { story_columns, draft_columns, story_invalid, draft_invalid },
    blocked: partial || story_invalid !== 0 || draft_invalid !== 0,
  }
}

export default define_migration({
  plan,
  async apply(context) {
    const { counts, blocked } = await plan(context)
    if (blocked)
      throw new Error('档案旧列结构或内容版本核对未通过')
    for (const [group, count] of [[story, counts.story_columns], [draft, counts.draft_columns]] as const) {
      if (! count)
        continue
      await context.assert_active()
      const clauses = [... group.constraints, ... group.columns.map(name => `DROP COLUMN ${name}`)]
      await context.db.query(`ALTER TABLE ${group.table} ${clauses.join(', ')}`)
    }
  },
  async verify(context) {
    return await remaining(context, story) === 0 && await remaining(context, draft) === 0
  },
})
