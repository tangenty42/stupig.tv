import type { RowDataPacket } from 'mysql2/promise'
import type { MigrationReadContext } from '../scripts/migration/contract'
import { define_migration } from '../scripts/migration/contract'

const snapshots = {
  story: {
    table: 'content_stories',
    entry: 's.id',
    revision: 's.body_revision',
    // Story publications replace their predecessor. Multiple rows would make the match ambiguous.
    version: `v.id=(SELECT MAX(p.id) FROM content_versions p
      WHERE p.entry_id=e.id AND p.version IS NOT NULL HAVING COUNT(*)=1)`,
    binding: `v.version>=s.revision AND v.revision=v.version
      AND v.cancelled_at IS NULL AND v.effective_at<=UTC_TIMESTAMP(6)`,
  },
  draft: {
    table: 'content_story_drafts',
    entry: 's.entry_id',
    revision: 's.draft_revision',
    version: 'v.entry_id=e.id AND v.draft_slot=1',
    binding: '(s.story_id IS NULL OR s.story_id=e.id) AND v.revision>=s.draft_revision',
  },
} as const

type Snapshot = typeof snapshots[keyof typeof snapshots]

async function has_column({ db }: MigrationReadContext, { table }: Snapshot) {
  const [rows] = await db.query<RowDataPacket[]>(`SHOW COLUMNS FROM ${table} WHERE Field='markdown'`)
  return rows.length > 0
}

async function inspect(context: MigrationReadContext, snapshot: Snapshot) {
  if (! await has_column(context, snapshot))
    return { column: 0, total: 0, advanced: 0, invalid: 0 }

  const { table, entry, revision, version, binding } = snapshot
  // Backfill verified both snapshots byte for byte. Subsequent edits and ID, description
  // and card conversions can advance source_revision independently of the version number.
  const [[row]] = await context.db.query<RowDataPacket[]>(`SELECT COUNT(*) AS total,
    COUNT(CASE WHEN v.source_revision>${revision} THEN 1 END) AS advanced,
    COUNT(*) - COUNT(CASE WHEN v.id IS NOT NULL AND ${binding}
      AND v.source_hash=UNHEX(SHA2(CAST(v.source AS BINARY),256))
      AND ((v.source_revision=${revision} AND CAST(v.source AS BINARY)=CAST(s.markdown AS BINARY))
        OR (v.source_revision>${revision} AND EXISTS (
          SELECT 1 FROM migration_runs WHERE filename='20261214130000_content_engine_backfill.ts'
            AND status='completed' AND phase='verify' AND finished_at IS NOT NULL
        ))) THEN 1 END) AS invalid
    FROM ${table} s
    LEFT JOIN content_entries e ON e.id=${entry} AND e.kind='story'
    LEFT JOIN content_versions v ON ${version}
    WHERE s.markdown IS NOT NULL`)
  return { column: 1, total: Number(row!.total), advanced: Number(row!.advanced), invalid: Number(row!.invalid) }
}

async function plan(context: MigrationReadContext) {
  const story = await inspect(context, snapshots.story)
  const draft = await inspect(context, snapshots.draft)
  return {
    summary: '核对档案正式版和草稿的旧源码快照，删除已核对的两列',
    counts: {
      story_column: story.column, story_snapshots: story.total, story_advanced: story.advanced, story_invalid: story.invalid,
      draft_column: draft.column, draft_snapshots: draft.total, draft_advanced: draft.advanced, draft_invalid: draft.invalid,
    },
    blocked: story.invalid !== 0 || draft.invalid !== 0,
  }
}

export default define_migration({
  plan,
  async apply(context) {
    // DDL commits independently. Check both tables before the first drop and reconcile on retry.
    const { counts, blocked } = await plan(context)
    if (blocked)
      throw new Error('档案或草稿的旧源码快照未通过核对')
    for (const kind of ['story', 'draft'] as const) {
      if (counts[`${kind}_column`]) {
        await context.assert_active()
        await context.db.query(`ALTER TABLE ${snapshots[kind].table} DROP COLUMN markdown`)
      }
    }
  },
  async verify(context) {
    return ! await has_column(context, snapshots.story) && ! await has_column(context, snapshots.draft)
  },
})
