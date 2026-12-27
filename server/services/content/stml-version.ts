import type { ArchiveDocument, ArchiveMeta, ArchiveNode } from '@stupig/stml'
import { createHash } from 'node:crypto'
import { buildPublicContentHtmlBody } from '@shared/content-html-view'
import { archiveTags, isArchiveAttribute } from '@stupig/stml'

export const stml_parser_version = 1
// Cache writes fit with metadata and query parameters in the default MySQL packet.
const maxCacheBytes = 8 * 1024 * 1024

interface StoredBody {
  parser: number
  revision: string
  visibility: 'full' | 'public'
  bodyFrom: number
  nodes: readonly ArchiveNode[]
  privateFlow: number[]
}

export function stml_source_hash(source: string) {
  return createHash('sha256').update(source, 'utf8').digest()
}

export function build_stml_version(source: string, revision: string, document: ArchiveDocument) {
  const safe = buildPublicContentHtmlBody(document)
  const common = { parser: stml_parser_version, revision, bodyFrom: document.frontMatter.bodyFrom }
  const full = safe && JSON.stringify({ ... common, visibility: 'full', nodes: document.nodes, privateFlow: [] } satisfies StoredBody)
  const redacted = safe && JSON.stringify({ ... common, visibility: 'public', ... safe } satisfies StoredBody)
  const fits = full && redacted && Buffer.byteLength(full) + Buffer.byteLength(redacted) <= maxCacheBytes
  return { source_hash: stml_source_hash(source), ast: fits ? full : null, ast_public: fits ? redacted : null, parser_version: stml_parser_version }
}

function valid_range(value: unknown): value is { from: number, to: number } {
  if (! value || typeof value !== 'object')
    return false
  const { from, to } = value as { from: number, to: number }
  return Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= 0 && to >= from
}

export function read_stml_version(raw: unknown, visibility: StoredBody['visibility'], revision: string, parser: number, metadata: ArchiveMeta) {
  if (parser !== stml_parser_version || ! raw)
    return null
  let stored: Partial<StoredBody>
  try {
    stored = (typeof raw === 'string' ? JSON.parse(raw) : raw) as Partial<StoredBody>
  }
  catch {
    return null
  }
  if (! stored || stored.parser !== parser || stored.revision !== revision || stored.visibility !== visibility
    || ! Number.isSafeInteger(stored.bodyFrom) || stored.bodyFrom! < 0 || ! Array.isArray(stored.nodes) || ! Array.isArray(stored.privateFlow)) {
    return null
  }

  const privateNodes = new Set<number>()
  function valid_nodes(nodes: unknown[], depth: number): boolean {
    return depth <= 256 && nodes.every((node: unknown) => {
      if (! valid_range(node))
        return false
      const value = node as ArchiveNode
      if (value.type === 'text')
        return typeof value.text === 'string'
      if (value.type !== 'element' || ! Object.hasOwn(archiveTags, value.tag)
        || ! Array.isArray(value.children) || ! Array.isArray(value.attributes)
        || ! value.attrs || typeof value.attrs !== 'object' || Array.isArray(value.attrs)
        || Object.entries(value.attrs).some(([name, attr]) => ! isArchiveAttribute(value.tag, name) || typeof attr !== 'string')
        || ! Number.isSafeInteger(value.openFrom) || ! Number.isSafeInteger(value.openTo) || ! valid_range(value.openName)) {
        return false
      }
      if (value.tag === 'good' && visibility === 'public') {
        privateNodes.add(value.from)
        return ! value.children.length && ! value.attributes.length && ! Object.keys(value.attrs).length
      }
      return valid_nodes(value.children, depth + 1)
    })
  }
  if (! valid_nodes(stored.nodes, 0) || stored.privateFlow.some(from => ! privateNodes.has(from)))
    return null
  return {
    document: { frontMatter: { bodyFrom: stored.bodyFrom! }, meta: metadata, nodes: stored.nodes, structureValid: true, diagnostics: [] },
    privateFlow: new Set(stored.privateFlow),
  }
}
