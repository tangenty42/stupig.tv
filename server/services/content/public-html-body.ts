import type { ArchiveDocument } from '../../../prototypes/story-html/src/core'
import { buildPublicContentHtmlBody } from '@shared/content-html-view'
import { parseArchive, parseArchiveFrontMatter } from '../../../prototypes/story-html/src/core'

// Bump when parser validation or the stored body layout changes.
const snapshotVersion = 6
const maxSnapshotBytes = 16_777_215 // MEDIUMTEXT byte limit.

export function serializePublicContentHtmlBody(source: string, bodyRevision: string, document = parseArchive(source, { lintFormatting: false })) {
  const body = buildPublicContentHtmlBody(document)
  if (! body)
    return null
  const snapshot = JSON.stringify({ version: snapshotVersion, body_revision: bodyRevision, ... body })
  return Buffer.byteLength(snapshot) <= maxSnapshotBytes ? snapshot : null
}

export function readPublicContentHtmlBody(source: string, bodyRevision: string, snapshot: string | null | undefined) {
  if (! snapshot)
    return null
  let body: { version: number, body_revision: string, nodes: ArchiveDocument['nodes'], privateFlow: number[] }
  try {
    body = JSON.parse(snapshot)
  }
  catch {
    return null
  }
  if (body?.version !== snapshotVersion || typeof body.body_revision !== 'string' || body.body_revision !== bodyRevision || ! Array.isArray(body.nodes) || ! Array.isArray(body.privateFlow))
    return null
  return {
    document: { ... parseArchiveFrontMatter(source, { lintFormatting: false }), structureValid: true, nodes: body.nodes } satisfies ArchiveDocument,
    redactedFlow: new Set(body.privateFlow),
  }
}
