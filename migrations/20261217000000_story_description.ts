import type { RowDataPacket } from 'mysql2/promise'
import type { MigrationDatabase, MigrationReadContext } from '../scripts/migration/contract'
import { parseArchive, splitFrontMatter } from '@stupig/stml'
import { define_migration } from '../scripts/migration/contract'
import { build_stml_version, stml_source_hash } from '../server/services/content/stml-version'

type Metadata = Record<string, unknown>
interface Row extends RowDataPacket {
  id: string
  source: string
  source_revision: string
  source_hash: Buffer
  metadata: Metadata | null
  version: number | null
}

function rename(meta: Metadata) {
  if (! Object.hasOwn(meta, 'desc'))
    return meta
  if (Object.hasOwn(meta, 'description') && meta.description !== meta.desc)
    throw new Error('metadata_conflict')
  const { desc, ... rest } = meta
  return { ... rest, description: desc }
}

export function convert_description(source: string, metadata: Metadata | null) {
  let next = metadata && rename(metadata)
  if (next?.archive && typeof next.archive === 'object') {
    const archive = rename(next.archive as Metadata)
    if (archive !== next.archive)
      next = { ... next, archive }
  }

  const header = splitFrontMatter(source, false)
  const keys = header.fields.filter(field => field.name === 'desc')
  const key = keys[0]
  if (! key) {
    if (header.status === 'unclosed' && /^\s*["']?desc["']?\s*:/mu.test(source))
      throw new Error('unclosed_header')
    return { source, metadata: next }
  }
  if (keys.length > 1 || header.fields.some(field => field.name === 'description'))
    throw new Error('duplicate_description')
  if (header.diagnostics.some(issue => issue.code === 'E06' || issue.code === 'E05'))
    throw new Error('ambiguous_header')
  const raw = source.slice(key.nameFrom, key.nameTo)
  const replacement = raw === '"desc"' || raw === '\'desc\'' ? raw.replace('desc', 'description') : 'description'
  const updated = source.slice(0, key.nameFrom) + replacement + source.slice(key.nameTo)
  return { source: updated, metadata: next, offset: key.nameTo, delta: updated.length - source.length }
}

async function batch(db: MigrationDatabase, after: string, lock = false) {
  const [rows] = await db.execute<Row[]>(`SELECT CAST(v.id AS CHAR) id, v.source, v.metadata, v.version,
    CAST(v.source_revision AS CHAR) source_revision, v.source_hash
    FROM content_versions v JOIN content_entries e ON e.id=v.entry_id
    WHERE e.kind='story' AND v.id>? ORDER BY v.id LIMIT 16${lock ? ' FOR UPDATE OF v' : ''}`, [after])
  return rows
}

function plan_row(row: Row) {
  if (! stml_source_hash(row.source).equals(row.source_hash))
    throw new Error('hash_mismatch')
  const change = convert_description(row.source, row.metadata)
  if (change.source === row.source)
    return { change }
  const document = parseArchive(change.source, { lintFormatting: false })
  if (row.version !== null && (! document.meta || ! document.structureValid || document.diagnostics.some(issue => issue.severity === 'error')))
    throw new Error('invalid_publication')
  const revision = (BigInt(row.source_revision) + 1n).toString()
  return { change, revision, cache: build_stml_version(change.source, revision, document) }
}

async function scan(context: MigrationReadContext) {
  const counts = { scanned: 0, sources: 0, metadata: 0, blocked: 0 }
  const issues: { scope: number, code: string }[] = []
  let after = '0'
  for (;;) {
    context.signal.throwIfAborted()
    const rows = await batch(context.db, after)
    if (! rows.length)
      break
    for (const row of rows) {
      after = row.id
      counts.scanned ++
      try {
        const { change } = plan_row(row)
        counts.sources += Number(change.source !== row.source)
        counts.metadata += Number(change.metadata !== row.metadata)
      }
      catch (error) {
        counts.blocked ++
        const reason = error instanceof Error && /^[a-z_]+$/u.test(error.message) ? error.message : 'invalid_source'
        if (issues.length < 100)
          issues.push({ scope: 0, code: `${reason} version=${row.id}` })
      }
    }
  }
  return { summary: '将档案版本及草稿的 desc 迁移为 description', counts, issues, blocked: counts.blocked > 0 }
}

export default define_migration({
  plan: scan,
  async apply(context) {
    let after = typeof context.checkpoint.value === 'string' ? context.checkpoint.value : '0'
    for (;;) {
      await context.assert_active()
      context.signal.throwIfAborted()
      const last = await context.transaction(async (db) => {
        const rows = await batch(db, after, true)
        for (const row of rows) {
          const { change, revision, cache } = plan_row(row)
          const metadata = change.metadata === null ? null : JSON.stringify(change.metadata)
          if (! cache) {
            if (change.metadata !== row.metadata)
              await db.execute('UPDATE content_versions SET metadata=?,updated_at=updated_at WHERE id=?', [metadata, row.id])
            continue
          }
          // Offsets are UTF-16 positions. Keep original target identities, including unavailable references.
          if (change.delta) {
            const order = change.delta > 0 ? 'DESC' : 'ASC'
            await db.execute(`UPDATE content_references SET source_from=source_from+?,source_to=source_to+?
              WHERE version_id=? AND source_from>=? ORDER BY source_from ${order}`, [change.delta, change.delta, row.id, change.offset])
          }
          await db.execute(`UPDATE content_versions SET source=?,source_revision=?,source_hash=?,metadata=?,ast=?,ast_public=?,parser_version=?,
            analysis=JSON_SET(COALESCE(analysis,JSON_OBJECT()),'$.complete',CAST(? AS JSON)),updated_at=updated_at WHERE id=?`,
          [change.source, revision, cache.source_hash, metadata, cache.ast, cache.ast_public, cache.parser_version, JSON.stringify(Boolean(cache.ast)), row.id])
        }
        const id = rows.at(- 1)?.id
        if (id)
          await context.checkpoint.save(id)
        return id
      })
      if (! last)
        return
      after = last
    }
  },
  async verify(context) {
    const { counts } = await scan(context)
    return ! counts.blocked && ! counts.sources && ! counts.metadata
  },
})
