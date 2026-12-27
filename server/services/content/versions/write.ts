import type { ArchiveDocument } from '@stupig/stml'
import { build_stml_version } from '../stml-version'

/** Retry only the version row when an optional AST fits in bytes but exceeds MySQL's JSON depth. */
export async function write_stml_version(source: string, revision: string, document: ArchiveDocument,
  write: (cache: ReturnType<typeof build_stml_version>) => Promise<unknown>) {
  const cache = build_stml_version(source, revision, document)
  try {
    await write(cache)
  }
  catch (error) {
    if (! cache.ast || (error as { code?: string } | null)?.code !== 'ER_JSON_DOCUMENT_TOO_DEEP')
      throw error
    await write({ ... cache, ast: null, ast_public: null })
  }
  return cache.source_hash
}
