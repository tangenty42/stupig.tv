import type { ArchiveDocument, ArchiveNode, SourceRange } from './core.ts'
import { decodeHTMLAttribute } from 'entities'
import { stringify } from 'yaml'
import { archiveCardTags } from './core.ts'
import { frontMatterAddressRange, frontMatterValueRange } from './front-matter.ts'
import { referenceProtocol } from './id-references.ts'
import { authoredArchiveUrl } from './urls.ts'

export interface ReferenceOccurrence extends SourceRange {
  destination: string
  tag: string
  context: 'cover' | 'media' | 'link' | 'directory'
  confidential: boolean
  value: SourceRange
  yaml?: 'single' | 'double' | 'plain' | 'block'
  quote?: string
}

type ReferenceDocument = Pick<ArchiveDocument, 'nodes'> & { frontMatter: Partial<Pick<ArchiveDocument['frontMatter'], 'fields' | 'bodyFrom'>> }

/** Include malformed addresses at supported positions for diagnostics and publication checks. */
export function referenceOccurrences(source: string, document: ReferenceDocument, includeBroken: boolean | 'editor' = false): ReferenceOccurrence[] {
  const results: ReferenceOccurrence[] = []
  for (const field of document.frontMatter.fields ?? []) {
    if (field.name !== 'cover' || typeof field.value !== 'string'
      || (includeBroken !== 'editor' && ! referenceProtocol(field.value.trim()) && (! includeBroken || ! field.value || authoredArchiveUrl(field.value, 'cover')))) {
      continue
    }
    const range = frontMatterValueRange(field)
    const yaml = field.blockContent ? 'block' : field.style === 'single' ? 'single' : field.style === 'double' ? 'double' : 'plain'
    const value = frontMatterAddressRange(field)
    results.push({ ... range, value, destination: field.value, context: 'cover', tag: 'cover', confidential: false, yaml })
  }
  function visit(nodes: readonly ArchiveNode[], confidential: boolean) {
    for (const node of nodes) {
      if (node.type !== 'element')
        continue
      const privateNode = confidential || node.tag === 'good'
      if (archiveCardTags.has(node.tag)) {
        for (const attribute of node.attributes) {
          const { valueFrom: from, valueTo: to } = attribute
          if (attribute.name !== 'src' || from === undefined || to === undefined)
            continue
          const destination = source ? decodeHTMLAttribute(source.slice(from, to)) : node.attrs.src
          if (destination === undefined || (includeBroken === 'editor' && node.tag === 'iframe-card') || (includeBroken !== 'editor' && ! referenceProtocol(destination.trim())
            && (! includeBroken || node.tag === 'iframe-card' || authoredArchiveUrl(destination, node.tag)))) {
            continue
          }
          const context = node.tag === 'image-card'
            ? 'media'
            : node.tag === 'file-card' || (node.tag === 'link-card' && ! node.children.some(child => child.type === 'element' || child.text.trim())) ? 'directory' : 'link'
          results.push({ from, to, value: { from, to }, destination, context, confidential: privateNode, tag: node.tag, quote: source[from - 1] })
        }
      }
      visit(node.children, privateNode)
    }
  }
  visit(document.nodes, false)
  return results.sort((a, b) => a.from - b.from || a.to - b.to)
}

export function encodeReferenceReplacement(source: string, occurrence: ReferenceOccurrence, destination: string) {
  if (occurrence.yaml) {
    const newline = source.slice(occurrence.from, occurrence.to).match(/(?:\r?\n)+$/u)?.[0] ?? ''
    if (occurrence.yaml === 'block')
      return destination + newline
    const defaultStringType = occurrence.yaml === 'single' ? 'QUOTE_SINGLE' : occurrence.yaml === 'double' ? 'QUOTE_DOUBLE' : 'PLAIN'
    return stringify(destination, { lineWidth: 0, defaultStringType }).trimEnd() + newline
  }
  const escaped = destination.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  if (occurrence.quote === '\'')
    return escaped.replaceAll('\'', '&#39;')
  if (occurrence.quote === '"')
    return escaped.replaceAll('"', '&quot;')
  return /[\s"'`=]/u.test(destination) ? `"${escaped.replaceAll('"', '&quot;')}"` : escaped
}

export function applyReferenceChanges(source: string, changes: readonly (SourceRange & { insert: string })[]) {
  let cursor = 0
  const chunks: string[] = []
  for (const { from, to, insert } of changes) {
    if (from < cursor || to < from || to > source.length)
      throw new Error('STML reference ranges overlap or fall outside the source')
    chunks.push(source.slice(cursor, from), insert)
    cursor = to
  }
  chunks.push(source.slice(cursor))
  return chunks.join('')
}
