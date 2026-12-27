import type { Connection } from 'mysql2/promise'
import type { build_stml_version } from '../stml-version'

export async function repair_stml_version(connection: Pick<Connection, 'execute'>, cache: ReturnType<typeof build_stml_version>,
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
