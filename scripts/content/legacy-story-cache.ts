import { build_stml_version } from '@server/services/content/stml-version'
import { parseArchive } from '@stupig/stml'

// Loaded with the frozen content_engine_backfill dependencies by cache-preflight.
export function classify_story_cache(source: string, revision: string) {
  const document = parseArchive(source, { lintFormatting: false })
  if (! document.meta || ! document.structureValid || document.diagnostics.some(issue => issue.severity === 'error'))
    return 'invalid'
  return build_stml_version(source, revision, document).ast_public ? 'cacheable' : 'oversized'
}
