import type { RowDataPacket } from 'mysql2/promise'
import type { MigrationReadContext } from '../scripts/migration/contract'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { parseArchive } from '@stupig/stml'
import { parseArchiveReference } from '@stupig/stml/references'
import { define_migration } from '../scripts/migration/contract'
import { build_stml_version, stml_parser_version, stml_source_hash } from '../server/services/content/stml-version'
import { projectContentHtml } from '../server/shared/content-html-view'
import { has_private_story_html, story_html_references } from '../server/shared/content-story-html'
import { parse_policy_stml, policy_stml_source, policy_text, render_policy } from '../server/shared/policies'

const batchSize = 20

async function column_exists({ db }: MigrationReadContext, table: string, column: string) {
  const [rows] = await db.execute<RowDataPacket[]>(
    'SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name=? AND column_name=?',
    [table, column],
  )
  return rows.length > 0
}

export default define_migration({
  async plan({ db }) {
    const [[row]] = await db.execute<RowDataPacket[]>(`SELECT
      (SELECT COUNT(*) FROM content_stories) stories,
      (SELECT COUNT(*) FROM content_story_drafts) drafts,
      (SELECT COUNT(*) FROM policy_versions WHERE version IS NOT NULL) policies,
      (SELECT COUNT(*) FROM account_policy_decisions) decisions`)
    return { summary: '保留档案 ID、协议版本 ID、签署材料及草稿，生成统一版本', counts: { stories: Number(row?.stories), drafts: Number(row?.drafts), policies: Number(row?.policies), decisions: Number(row?.decisions) } }
  },
  async apply(context) {
    if (! await column_exists(context, 'policies', 'entry_id'))
      await context.db.query('ALTER TABLE policies ADD COLUMN entry_id BIGINT UNSIGNED NULL, ADD UNIQUE KEY policy_entry (entry_id), ADD UNIQUE KEY policy_owner (id,entry_id)')
    if (! await column_exists(context, 'content_story_drafts', 'entry_id'))
      await context.db.query('ALTER TABLE content_story_drafts ADD COLUMN entry_id BIGINT UNSIGNED NULL, ADD UNIQUE KEY content_draft_entry (entry_id)')

    const saved = context.checkpoint.value as { step: number, cursor: string } | null
    let cursor = saved?.step === 0 ? saved.cursor : '0'
    for (;;) {
      if ((saved?.step ?? 0) > 0)
        break
      await context.assert_active()
      const [rows] = await context.db.execute<RowDataPacket[]>(`SELECT CAST(id AS CHAR) id,created_by,created_at FROM content_stories
        WHERE id>? ORDER BY id LIMIT ${batchSize}`, [cursor])
      if (! rows.length)
        break
      cursor = rows.at(- 1)!.id
      await context.transaction(async (db) => {
        for (const row of rows)
          await db.execute('INSERT INTO content_entries(id,kind,created_by,created_at) VALUES (?,\'story\',?,?)', [row.id, row.created_by, row.created_at])
        await context.checkpoint.save({ step: 0, cursor })
      })
    }

    cursor = saved?.step === 1 ? saved.cursor : '0'
    for (;;) {
      if ((saved?.step ?? 0) > 1)
        break
      await context.assert_active()
      const [rows] = await context.db.execute<RowDataPacket[]>(`SELECT CAST(id AS CHAR) id,policy_key,created_at FROM policies
        WHERE id>? ORDER BY id LIMIT ${batchSize}`, [cursor])
      if (! rows.length)
        break
      cursor = rows.at(- 1)!.id
      await context.transaction(async (db) => {
        for (const row of rows) {
          await db.execute('INSERT INTO content_entries(kind,`key`,created_at) VALUES (\'legal\',?,?)', [row.policy_key, row.created_at])
          await db.execute('UPDATE policies SET entry_id=LAST_INSERT_ID() WHERE id=?', [row.id])
        }
        await context.checkpoint.save({ step: 1, cursor })
      })
    }

    cursor = saved?.step === 2 ? saved.cursor : '0'
    for (;;) {
      if ((saved?.step ?? 0) > 2)
        break
      await context.assert_active()
      const [rows] = await context.db.execute<RowDataPacket[]>(`SELECT v.*,CAST(v.id AS CHAR) row_id,CAST(v.base_version_id AS CHAR) base_row,
        CAST(v.restored_from AS CHAR) restored_row,CAST(p.entry_id AS CHAR) entry_id,p.kind,p.policy_key,p.created_at
        FROM policy_versions v JOIN policies p ON p.id=v.policy_id WHERE v.id>? ORDER BY v.id LIMIT ${batchSize}`, [cursor])
      if (! rows.length)
        break
      cursor = rows.at(- 1)!.row_id
      await context.transaction(async (db) => {
        for (const row of rows) {
          const text = policy_text.parse({ title: row.title, summary: row.summary, source: row.source, change_summary: row.change_summary, scope: row.scope })
          const source = policy_stml_source(text)
          let document = parseArchive(source, { kind: 'legal', lintFormatting: false })
          let metadata = { ... document.meta, title: text.title, summary: text.summary, change_summary: text.change_summary, scope: text.scope }
          const signing = { format: row.format_version, key: row.policy_key, kind: row.kind, ... text, options: row.answer_options }
          if (row.version !== null) {
            if (row.format_version !== 1 || createHash('sha256').update(JSON.stringify(signing)).digest('hex') !== row.content_hash)
              throw new Error('Legacy policy signing material does not match its stored digest')
            const parsed = parse_policy_stml(source, row.kind)
            document = parsed.document
            metadata = parsed.metadata
            const view = projectContentHtml(document, { canReadPrivate: false })
            if (! view || ! isDeepStrictEqual(view.nodes, row.body_tree) || ! isDeepStrictEqual(view.nodes, render_policy(text.source)))
              throw new Error('Legacy policy rendering differs from the STML version')
          }
          const cache = build_stml_version(source, '1', document)
          if (row.version !== null && (! cache.ast || ! cache.ast_public))
            throw new Error('A published policy could not build both AST caches')
          await db.execute(`INSERT INTO content_versions (id,entry_id,version,base_version_id,restored_from,revision,source,
            source_revision,source_hash,metadata,analysis,ast,ast_public,parser_version,created_by,updated_by,created_at,updated_at,published_by,published_at,effective_at,cancelled_by,cancelled_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [row.row_id, row.entry_id, row.version, row.base_row, row.restored_row, row.draft_revision, source, 1, cache.source_hash, JSON.stringify(metadata),
            JSON.stringify({ confidential: false, references: 0, complete: Boolean(cache.ast) }), cache.ast, cache.ast_public, cache.parser_version,
            row.updated_by, row.updated_by, row.published_at ?? row.created_at, row.published_at ?? row.created_at, row.published_by, row.published_at, row.effective_at, row.cancelled_by, row.cancelled_at])
          if (row.version !== null) {
            await db.execute(`INSERT INTO policy_version_settings (version_id,version,policy_id,entry_id,confirmation_epoch,answer_options,content_hash,hash_version,
              legacy_signing_material,confirmation_reason,published_by,publish_id,publish_hash,notified_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            [row.row_id, row.version, row.policy_id, row.entry_id, row.confirmation_epoch, JSON.stringify(row.answer_options), row.content_hash, row.format_version,
              JSON.stringify(signing),
              row.confirmation_reason, row.published_by, row.publish_id, row.publish_hash, row.notified_at])
          }
        }
        await context.checkpoint.save({ step: 2, cursor })
      })
    }

    cursor = saved?.step === 3 ? saved.cursor : '0'
    for (;;) {
      if ((saved?.step ?? 0) > 3)
        break
      await context.assert_active()
      const [rows] = await context.db.execute<RowDataPacket[]>(`SELECT s.*, CAST(s.id AS CHAR) entry_id,CAST(s.body_revision AS CHAR) source_revision
        FROM content_stories s WHERE s.id>? ORDER BY s.id LIMIT ${batchSize}`, [cursor])
      if (! rows.length)
        break
      cursor = rows.at(- 1)!.entry_id
      await context.transaction(async (db) => {
        for (const row of rows) {
          const document = parseArchive(row.markdown, { lintFormatting: false })
          const cache = build_stml_version(row.markdown, row.source_revision, document)
          const references = story_html_references(row.markdown, document)
          const metadata = {
            archive: document.meta, title: row.title, label: row.label, desc: row.description,
            cover: row.cover, cover_version: row.cover_version, event_precision: row.event_precision, event_dates: row.event_dates,
          }
          await db.execute(`INSERT INTO content_versions (entry_id,version,revision,source,source_revision,source_hash,metadata,analysis,
            ast,ast_public,parser_version,created_by,updated_by,created_at,updated_at,published_by,published_at,effective_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [row.entry_id, row.revision, row.revision, row.markdown, row.source_revision, cache.source_hash, JSON.stringify(metadata),
            JSON.stringify({ confidential: has_private_story_html(row.markdown, document),
              references: references.length, complete: Boolean(cache.ast) }),
            cache.ast, cache.ast_public, cache.parser_version, row.created_by, null, row.created_at, row.updated_at, row.created_by, row.updated_at, row.updated_at])
          const [[version]] = await db.query<RowDataPacket[]>('SELECT CAST(LAST_INSERT_ID() AS CHAR) id')
          for (const item of references) {
            const reference = parseArchiveReference(item.destination)!
            await db.execute(`INSERT INTO content_references (version_id,source_from,source_to,scheme,destination,context,confidential)
              VALUES (?,?,?,?,?,?,?)`, [version!.id, item.from, item.to, reference.scheme, item.destination,
              item.cover ? 'cover' : item.media ? 'media' : item.folderCard ? 'directory' : 'link', item.confidential])
          }
        }
        await context.checkpoint.save({ step: 3, cursor })
      })
    }

    cursor = saved?.step === 4 ? saved.cursor : ''
    for (;;) {
      if ((saved?.step ?? 0) > 4)
        break
      await context.assert_active()
      const [rows] = await context.db.execute<RowDataPacket[]>(`SELECT d.*, CAST(d.story_id AS CHAR) published_entry, CAST(v.id AS CHAR) base_id
        FROM content_story_drafts d LEFT JOIN content_versions v ON v.entry_id=d.story_id AND v.version=d.published_main_revision
        WHERE d.id>? ORDER BY d.id LIMIT ${batchSize}`, [cursor])
      if (! rows.length)
        break
      cursor = rows.at(- 1)!.id
      await context.transaction(async (db) => {
        for (const row of rows) {
          let entry = row.published_entry
          if (! entry) {
            await db.execute('INSERT INTO content_entries(kind,created_by,created_at) VALUES (\'story\',?,?)', [row.created_by, row.created_at])
            const [[created]] = await db.query<RowDataPacket[]>('SELECT CAST(LAST_INSERT_ID() AS CHAR) id')
            entry = created!.id
          }
          await db.execute('UPDATE content_story_drafts SET entry_id=? WHERE id=?', [entry, row.id])
          await db.execute(`INSERT INTO content_versions (entry_id,base_version_id,revision,source,source_revision,source_hash,metadata,
            parser_version,created_by,updated_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
          [entry, row.base_id, row.draft_revision, row.markdown, row.draft_revision, stml_source_hash(row.markdown), null,
            stml_parser_version, row.created_by, row.updated_by, row.created_at, row.updated_at])
        }
        await context.checkpoint.save({ step: 4, cursor })
      })
    }
  },
  async verify({ db }) {
    const [[row]] = await db.execute<RowDataPacket[]>(`SELECT
      (SELECT COUNT(*) FROM content_stories s WHERE NOT EXISTS
        (SELECT 1 FROM content_versions v WHERE v.entry_id=s.id AND v.version=s.revision AND BINARY v.source=BINARY s.markdown)) story_mismatch,
      (SELECT COUNT(*) FROM content_story_drafts d WHERE NOT EXISTS
        (SELECT 1 FROM content_versions v WHERE v.entry_id=d.entry_id AND v.version IS NULL AND BINARY v.source=BINARY d.markdown)) draft_mismatch,
      (SELECT COUNT(*) FROM policy_versions p WHERE NOT EXISTS
        (SELECT 1 FROM content_versions v LEFT JOIN policy_version_settings ps ON ps.version_id=v.id
         WHERE v.id=p.id AND v.version<=>p.version AND ps.content_hash<=>p.content_hash)) policy_mismatch,
      (SELECT COUNT(*) FROM account_policy_decisions d WHERE NOT EXISTS
        (SELECT 1 FROM policy_version_settings ps WHERE ps.version_id=d.policy_version_id AND ps.policy_id=d.policy_id)) decision_mismatch`)
    return Object.values(row ?? {}).every(value => Number(value) === 0)
  },
})
