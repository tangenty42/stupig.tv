import type { RowDataPacket } from 'mysql2/promise'
import type { MigrationReadContext } from '../scripts/migration/contract'
import { parseArchiveReference } from '@stupig/stml/references'
import { define_migration } from '../scripts/migration/contract'
import { migrateStoryReference, migrateStorySource } from '../scripts/migration/story-reference-cutover'

const batchSize = 25
const sources = [
  {
    table: 'content_stories',
    update: 'UPDATE content_stories SET markdown=?,public_html_body=NULL,updated_at=updated_at WHERE id=?',
  },
  {
    table: 'content_story_drafts',
    update: `UPDATE content_story_drafts SET markdown=?,draft_revision=draft_revision+1,lease_until=NULL,
      unpublished_changes=NOT EXISTS (SELECT 1 FROM content_stories s WHERE s.id=content_story_drafts.story_id AND BINARY s.markdown=BINARY ?)
      WHERE id=?`,
  },
] as const

async function sourceBatch({ db }: MigrationReadContext, table: typeof sources[number]['table'], after: string | null) {
  const [rows] = await db.execute<(RowDataPacket & { cursor_id: string, markdown: string })[]>(
    `SELECT CAST(id AS CHAR) cursor_id,markdown FROM ${table}${after === null ? '' : ' WHERE id>?'} ORDER BY id LIMIT ${batchSize}`,
    after === null ? [] : [after],
  )
  return rows
}

async function journalBatch({ db }: MigrationReadContext, after: { revision: string, index: number } | null) {
  const [rows] = await db.execute<RowDataPacket[]>(
    `SELECT CAST(revision AS CHAR) AS cursor_revision,entry_index,from_ref,to_ref
     FROM content_reference_journals WHERE scope_id=0
     ${after ? 'AND (revision>? OR (revision=? AND entry_index>?))' : ''}
     ORDER BY revision,entry_index LIMIT ${batchSize}`,
    after ? [after.revision, after.revision, after.index] : [],
  )
  return rows
}

function journalReference(value: string | null) {
  return value === null ? value : migrateStoryReference(value)
}

export default define_migration({
  async plan({ db }) {
    const [[row]] = await db.execute<RowDataPacket[]>(`SELECT
      (SELECT COUNT(*) FROM content_stories) stories,
      (SELECT COUNT(*) FROM content_story_drafts) drafts,
      (SELECT COUNT(*) FROM content_reference_journals WHERE scope_id=0) journal_entries`)
    return { summary: '按 STML 属性范围转换档案与草稿引用，保留其余源码字节', counts: { stories: Number(row?.stories), drafts: Number(row?.drafts), journal_entries: Number(row?.journal_entries) } }
  },
  async apply(context) {
    const checkpoint = context.checkpoint.value as { step: number, after?: string, journal?: { revision: string, index: number } } | null
    for (const [step, source] of sources.entries()) {
      if (step < (checkpoint?.step ?? 0))
        continue
      let after = checkpoint?.step === step ? checkpoint.after ?? null : null
      for (;;) {
        await context.assert_active()
        const rows = await sourceBatch(context, source.table, after)
        if (! rows.length)
          break
        after = rows.at(- 1)!.cursor_id
        const changes = rows.map(row => ({ ... row, migrated: migrateStorySource(row.markdown) })).filter(row => row.markdown !== row.migrated)
        await context.transaction(async (db) => {
          for (const row of changes) {
            await db.execute(source.update, source.table === 'content_story_drafts'
              ? [row.migrated, row.migrated, row.cursor_id]
              : [row.migrated, row.cursor_id])
          }
          await context.checkpoint.save({ step, after })
        })
      }
    }

    let after = checkpoint?.journal ?? null
    for (;;) {
      await context.assert_active()
      const rows = await journalBatch(context, after)
      if (! rows.length)
        break
      const last = rows.at(- 1)!
      after = { revision: last.cursor_revision, index: last.entry_index }
      await context.transaction(async (db) => {
        for (const row of rows) {
          const from = journalReference(row.from_ref)
          const to = journalReference(row.to_ref)
          if (from === row.from_ref && to === row.to_ref)
            continue
          await db.execute(`UPDATE content_reference_journals SET from_ref=?,to_ref=?,
            from_key=IF(?, ?, from_key),to_key=IF(?, ?, to_key) WHERE scope_id=0 AND revision=? AND entry_index=?`,
          [from, to, from !== row.from_ref, parseArchiveReference(from ?? '')?.key ?? null,
            to !== row.to_ref, parseArchiveReference(to ?? '')?.key ?? null, row.cursor_revision, row.entry_index])
        }
        await context.checkpoint.save({ step: sources.length, journal: after })
      })
    }
  },
  async verify(context) {
    for (const source of sources) {
      let after: string | null = null
      for (;;) {
        context.signal.throwIfAborted()
        const rows = await sourceBatch(context, source.table, after)
        if (! rows.length)
          break
        if (rows.some(row => migrateStorySource(row.markdown) !== row.markdown))
          return false
        after = rows.at(- 1)!.cursor_id
      }
    }
    let after: { revision: string, index: number } | null = null
    for (;;) {
      context.signal.throwIfAborted()
      const rows = await journalBatch(context, after)
      if (! rows.length)
        return true
      if (rows.some(row => journalReference(row.from_ref) !== row.from_ref || journalReference(row.to_ref) !== row.to_ref))
        return false
      const last = rows.at(- 1)!
      after = { revision: last.cursor_revision, index: last.entry_index }
    }
  },
})
