import type { ArchiveNode, SourceRange } from '@stupig/stml'
import { parseArchive } from '@stupig/stml'
import { parseArchiveReference } from '@stupig/stml/references'
import { decodeHTMLAttribute } from 'entities'

const oldScheme = 'content://'
const newScheme = 'story://'

export function migrateStoryReference(destination: string) {
  if (! destination.toLowerCase().startsWith(oldScheme))
    return destination
  const migrated = newScheme + destination.slice(oldScheme.length)
  return parseArchiveReference(migrated) ? migrated : destination
}

function prefixRange(raw: string, from: number): SourceRange {
  // Attribute character references can encode any character of the old scheme.
  const tokens = raw.matchAll(/&(?:#[xX][\da-fA-F]+;?|#\d+;?|[a-zA-Z][a-zA-Z\d]*;)|[\s\S]/gu)
  let decodedLength = 0
  for (const token of tokens) {
    decodedLength += decodeHTMLAttribute(token[0]).length
    if (decodedLength === oldScheme.length)
      return { from, to: from + token.index + token[0].length }
    if (decodedLength > oldScheme.length)
      break
  }
  throw new Error('Cannot map the legacy STML scheme to its authored range')
}

export function migrateStorySource(source: string) {
  const changes: SourceRange[] = []
  const { nodes } = parseArchive(source, { lintFormatting: false })

  function visit(children: readonly ArchiveNode[]) {
    for (const node of children) {
      if (node.type !== 'element' || node.tag === 'pre' || node.tag === 'code')
        continue
      if (node.tag === 'story-card' || node.tag === 'link-card') {
        // The first src is authoritative, even when an invalid draft has duplicates.
        const attribute = node.attributes.find(item => item.name === 'src')
        if (attribute?.valueFrom !== undefined && attribute.valueTo !== undefined) {
          const raw = source.slice(attribute.valueFrom, attribute.valueTo)
          const decoded = decodeHTMLAttribute(raw)
          if (migrateStoryReference(decoded) !== decoded)
            changes.push(prefixRange(raw, attribute.valueFrom))
        }
      }
      visit(node.children)
    }
  }

  visit(nodes)
  let end = 0
  const chunks: string[] = []
  for (const range of changes) {
    chunks.push(source.slice(end, range.from), newScheme)
    end = range.to
  }
  chunks.push(source.slice(end))
  return chunks.join('')
}
