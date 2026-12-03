import type { ArchiveSnapshot } from './archive-snapshot.ts'
/* eslint-disable perfectionist/sort-imports -- Frozen cutover bundles depend on this import order. */
import { rewritePlayerUrls } from '../../../migrations/20261202134000_content_https_player_urls.ts'
import { map_content_refs } from '../../../server/shared/content-markdown.ts'
import { parseArchive as parseLegacyTarget } from '../../../packages/stml/src/core.cutover-20261130.ts'
import { parseArchive } from '@stupig/stml'
import { assessSnapshot } from './archive-snapshot.ts'
import { finalizeLegacyArchive } from './legacy-dry-run.ts'
import { readLegacyFrontMatter } from './legacy-front-matter.ts'
import { auditPermissionProjection } from './permission-audit.ts'
/* eslint-enable perfectionist/sort-imports */

const listEnd = '</li></ul>'

/** Move the displaced closes of a complete legacy image caption list into its label. */
export function normalizeLegacyImageCaptions(markdown: string) {
  const frontMatter = readLegacyFrontMatter(markdown)
  if (! frontMatter.valid || markdown.includes('THIS IS A GOOD') || ! markdown.includes(`)${listEnd}`))
    return { markdown, repaired: 0 }

  const body = markdown.slice(frontMatter.bodyFrom)
  const edits: { from: number, to: number, insert: string }[] = []
  // The existing scanner skips fences, literal HTML, comments and inline code.
  map_content_refs(body, (destination, from, to, image) => {
    if (! image || ! destination.startsWith('att://') || body.slice(from - 2, from) !== '](' || ! body.startsWith(`)${listEnd}`, to))
      return destination

    const end = to + 1 + listEnd.length
    const restOfLine = body.slice(end).match(/^[^\r\n]*/u)?.[0]
    const startOfLine = body.lastIndexOf('\n', from) + 1
    const caption = /^ {0,3}!\[(<ul><li>.*<\/li><li>.*)$/u.exec(body.slice(startOfLine, from - 2))?.[1]
    if (restOfLine?.trim() || ! caption)
      return destination

    // Verify that the moved pair closes an actual list and leaves balanced HTML.
    const preview = parseLegacyTarget(`---\ntitle: caption\n---\n${caption}${listEnd}`)
    const list = preview.nodes[0]
    if (preview.structureValid && ! preview.diagnostics.some(issue => issue.severity === 'error')
      && preview.nodes.length === 1 && list?.type === 'element' && list.tag === 'ul') {
      edits.push({ from: from - 2, to: end, insert: listEnd + body.slice(from - 2, to + 1) })
    }
    return destination
  })

  let cursor = 0
  const parts = [markdown.slice(0, frontMatter.bodyFrom)]
  for (const { from, to, insert } of edits.sort((left, right) => left.from - right.from)) {
    parts.push(body.slice(cursor, from), insert)
    cursor = to
  }
  parts.push(body.slice(cursor))
  return { markdown: parts.join(''), repaired: edits.length }
}

/** Audit the legacy input first, then validate the current STML that will be stored. */
export function assessStmlSnapshot(snapshot: ArchiveSnapshot, candidates?: Map<string, string>, resolverIntegrated = false) {
  const repaired = new Map<string, number>()
  function normalizeRows<T extends { id: string, markdown: string }>(kind: 'published' | 'draft', rows: T[]) {
    return rows.map((row) => {
      const normalization = normalizeLegacyImageCaptions(row.markdown)
      if (! normalization.repaired)
        return row
      repaired.set(`${kind}:${row.id}`, normalization.repaired)
      return { ... row, markdown: normalization.markdown }
    })
  }
  const legacyCandidates = new Map<string, string>()
  const report = assessSnapshot({ ... snapshot, published: normalizeRows('published', snapshot.published), drafts: normalizeRows('draft', snapshot.drafts) }, legacyCandidates, resolverIntegrated)
  const stories = snapshot.published.map(({ id, title }) => ({ id, title }))
  const attachments = Map.groupBy(snapshot.attachments.filter(row => row.file_name), row => row.story_id)
  const changes = { imageCaptionLists: 0, storyCards: 0, playerUrls: 0 }

  for (const row of report.documents) {
    const key = `${row.kind}:${row.id}`
    const legacy = legacyCandidates.get(key)
    if (legacy === undefined)
      continue
    if (row.emptyDraft) {
      candidates?.set(key, legacy)
      continue
    }
    const finalized = finalizeLegacyArchive(legacy)
    const player = rewritePlayerUrls(finalized.source)
    const document = parseArchive(player.source, { lintFormatting: false })
    if (player.protectedContent || ! document.meta || ! document.structureValid || document.diagnostics.some(issue => issue.severity === 'error')) {
      row.findings.push({ code: 'stml_target_diagnostics', count: 1, severity: 'blocked' })
      continue
    }
    const local = row.storyId === null ? [] : attachments.get(row.storyId) ?? []
    const projection = auditPermissionProjection(document, {
      stories,
      attachments: local.map(row => ({ id: row.id, path: row.file_name, isFolder: !! row.is_folder, isPrivate: !! row.is_private })),
    }, player.source)
    if (! projection.checked || projection.mismatches || projection.privateRouteLeaks) {
      row.findings.push({ code: 'stml_permission_projection_mismatch', count: 1, severity: 'blocked' })
      continue
    }
    candidates?.set(key, player.source)
    changes.imageCaptionLists += repaired.get(key) ?? 0
    changes.storyCards += finalized.storyCards
    changes.playerUrls += player.edits
  }
  return { ... report, changes }
}
