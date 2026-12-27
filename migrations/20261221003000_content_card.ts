import type { RowDataPacket } from 'mysql2/promise'
import type { MigrationDatabase, MigrationReadContext } from '../scripts/migration/contract'
import { archiveHtmlParser, parseArchive, scanFrontMatter } from '@stupig/stml'
import { define_migration } from '../scripts/migration/contract'
import { build_stml_version, stml_source_hash } from '../server/services/content/stml-version'

interface Row extends RowDataPacket {
  id: string
  source: string
  source_revision: string
  source_hash: Buffer
  version: number | null
}

const oldTag = 'story-card'
const newTag = 'content-card'
const delta = newTag.length - oldTag.length

// Lezer and the reference index both use UTF-16 offsets in the original source.
export function rename_cards(source: string) {
  const ends: number[] = []
  const { bodyFrom } = scanFrontMatter(source)
  const body = source.slice(bodyFrom)
  const parts: string[] = []
  let cursor = 0
  archiveHtmlParser.parse(body).iterate({
    enter(node) {
      if (node.name !== 'TagName' || body.slice(node.from, node.to).toLowerCase() !== oldTag)
        return
      parts.push(source.slice(cursor, bodyFrom + node.from), newTag)
      cursor = bodyFrom + node.to
      ends.push(cursor)
    },
  })
  parts.push(source.slice(cursor))
  return { source: parts.join(''), ends }
}

async function batch(db: MigrationDatabase, after: string, lock = false) {
  const [rows] = await db.execute<Row[]>(`SELECT CAST(v.id AS CHAR) id, v.source, v.version,
    CAST(v.source_revision AS CHAR) source_revision, v.source_hash
    FROM content_versions v JOIN content_entries e ON e.id=v.entry_id
    WHERE e.kind='story' AND v.id>? AND LOCATE('story-card',LOWER(v.source))>0
    ORDER BY v.id LIMIT 16${lock ? ' FOR UPDATE OF v' : ''}`, [after])
  return rows
}

function prepare(row: Row) {
  const { source, ends } = rename_cards(row.source)
  if (! ends.length)
    return
  if (! stml_source_hash(row.source).equals(row.source_hash))
    throw new Error('hash_mismatch')
  if (Buffer.byteLength(source) > 0xFFFFFF)
    throw new Error('source_too_large')
  const document = parseArchive(source, { lintFormatting: false })
  if (row.version !== null && (! document.meta || ! document.structureValid || document.diagnostics.some(issue => issue.severity === 'error')))
    throw new Error('invalid_publication')
  const revision = (BigInt(row.source_revision) + 1n).toString()
  return { source, ends, revision, cache: build_stml_version(source, revision, document) }
}

async function scan(context: MigrationReadContext) {
  const counts = { versions: 0, tags: 0, blocked: 0 }
  const issues: { scope: number, code: string }[] = []
  let after = '0'
  for (;;) {
    context.signal.throwIfAborted()
    const rows = await batch(context.db, after)
    if (! rows.length)
      break
    for (const row of rows) {
      after = row.id
      try {
        const change = prepare(row)
        if (change) {
          counts.versions ++
          counts.tags += change.ends.length
        }
      }
      catch (error) {
        counts.blocked ++
        const reason = error instanceof Error && /^[a-z_]+$/u.test(error.message) ? error.message : 'invalid_source'
        if (issues.length < 100)
          issues.push({ scope: 0, code: `${reason} version=${row.id}` })
      }
    }
  }
  return { summary: '将档案草稿和正式版中的 story-card 改为 content-card', counts, issues, blocked: counts.blocked > 0 }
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
          const change = prepare(row)
          if (! change)
            continue
          const { source, ends, revision, cache } = change
          // Move disjoint ranges from right to left to avoid primary key collisions.
          // Do not resolve names again: even deleted targets keep their original IDs.
          for (let i = ends.length - 1; i >= 0; i --) {
            const shift = (i + 1) * delta
            await db.execute(`UPDATE content_references SET source_from=source_from+?,source_to=source_to+?
              WHERE version_id=? AND source_from>=? AND source_from<? ORDER BY source_from DESC`,
            [shift, shift, row.id, ends[i], ends[i + 1] ?? row.source.length + 1])
          }
          await db.execute(`UPDATE content_versions SET source=?,source_revision=?,source_hash=?,ast=?,ast_public=?,parser_version=?,
            analysis=JSON_SET(COALESCE(analysis,JSON_OBJECT()),'$.complete',CAST(? AS JSON)),updated_at=updated_at WHERE id=?`,
          [source, revision, cache.source_hash, cache.ast, cache.ast_public, cache.parser_version, JSON.stringify(Boolean(cache.ast)), row.id])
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
    return ! counts.blocked && ! counts.tags
  },
})
