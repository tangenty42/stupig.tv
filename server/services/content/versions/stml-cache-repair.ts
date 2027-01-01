import type { ContentHtmlDocument } from '@shared/content-html-view'
import type { ArchiveDocument, ArchiveMeta } from '@stupig/stml'
import type { Connection, PoolConnection, RowDataPacket } from 'mysql2/promise'
import { db } from '@server/lib/db'
import { log_warn } from '@server/lib/log'
import { transaction } from '@server/lib/transaction'
import { buildPublicContentHtmlBody } from '@shared/content-html-view'
import { build_stml_version, read_stml_version, stml_source_hash } from '../stml-version'

type Executor = Pick<Connection, 'execute'>
interface VersionBody {
  document: ContentHtmlDocument
  privateFlow: Set<number>
  repair?: (connection: Executor) => Promise<void>
}

/** Only a successfully projected, committed read may try to fill its cache. */
export async function read_content_version<T>(read: (connection: PoolConnection) => Promise<{ data: T, repair?: VersionBody['repair'] }>) {
  const { data, repair } = await transaction(read)
  await repair?.(db)
  return data
}

/** Read a verified projection. A missing or oversized cache must not hide a valid publication. */
export async function load_version_body(connection: Executor, version: {
  id: string
  source_revision: string
  parser_version: number
  cached: unknown
  metadata?: ArchiveMeta | null
  visibility: 'full' | 'public'
  parse: (source: string) => ArchiveDocument
  verify?: (document: ContentHtmlDocument) => boolean
}): Promise<VersionBody | null> {
  const { id, source_revision, parser_version, cached, metadata, visibility, parse, verify } = version
  const hit = metadata && read_stml_version(cached, visibility, source_revision, parser_version, metadata)
  if (hit && (! verify || verify(hit.document)))
    return hit

  const [[original]] = await connection.execute<RowDataPacket[]>('SELECT source,source_hash FROM content_versions WHERE id=? AND source_revision=?', [id, source_revision])
  if (! original || ! stml_source_hash(original.source).equals(original.source_hash))
    return null
  const document = parse(original.source)
  if (verify && ! verify(document))
    return null
  const column = visibility === 'public' ? 'ast_public' : 'ast'
  const compiled = build_stml_version(original.source, source_revision, document)
  const rebuilt = document.meta && read_stml_version(compiled[column], visibility, source_revision, compiled.parser_version, document.meta)
  if (rebuilt) {
    return {
      ... rebuilt,
      async repair(c) {
        try {
          await repair_stml_version(c, compiled, id, source_revision, parser_version, column, cached)
        }
        catch {
          log_warn('STML cache repair failed', { version_id: id })
        }
      },
    }
  }
  if (visibility === 'full')
    return { document, privateFlow: new Set() }
  const redacted = buildPublicContentHtmlBody(document)
  return redacted && { document: { ... document, nodes: redacted.nodes }, privateFlow: new Set(redacted.privateFlow) }
}

async function repair_stml_version(connection: Executor, cache: ReturnType<typeof build_stml_version>,
  version_id: string, revision: string, previous_parser: number, column: 'ast' | 'ast_public', previous: unknown) {
  if (! cache.ast || ! cache.ast_public)
    return
  if (previous_parser !== cache.parser_version) {
    await connection.execute(`UPDATE content_versions SET ast=?,ast_public=?,parser_version=?
      WHERE id=? AND source_revision=? AND source_hash=? AND parser_version=?`,
    [cache.ast, cache.ast_public, cache.parser_version, version_id, revision, cache.source_hash, previous_parser])
    return
  }
  await connection.execute(`UPDATE content_versions SET ${column}=? WHERE id=? AND source_revision=? AND source_hash=?
    AND ${column}<=>CAST(? AS JSON) AND parser_version=?`, [cache[column], version_id, revision, cache.source_hash,
    previous == null ? null : typeof previous === 'string' ? previous : JSON.stringify(previous), previous_parser])
}
