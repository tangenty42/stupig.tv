import type { Tag } from '@lezer/highlight'
import type { FrontMatter, SourceRange } from './core.ts'
import { tags } from '@lezer/highlight'
import { parseDocument, visit } from 'yaml'
import { yamlComments } from './front-matter.ts'

export const yamlHighlightTags = [tags.string, tags.number, tags.bool, tags.null, tags.comment]

const scalarTags = { string: tags.string, number: tags.number, boolean: tags.bool }
const highlights = new WeakMap<FrontMatter, readonly (SourceRange & { tag: Tag })[]>()

export function yamlHighlightRanges(header: FrontMatter, yaml: string) {
  const cached = highlights.get(header)
  if (cached)
    return cached

  const ranges: (SourceRange & { tag: Tag })[] = []
  for (const { from, text } of yamlComments(yaml))
    ranges.push({ from: from - 1, to: from + text.length, tag: tags.comment })

  const parsed = parseDocument(yaml, { version: '1.2', keepSourceTokens: true, prettyErrors: false })
  visit(parsed, {
    Scalar(key, node) {
      const [from, to] = node.range ?? [0, 0]
      if (key === 'key' || from === to)
        return
      const { value, srcToken } = node
      if (srcToken?.type === 'block-scalar') {
        // The raw block range includes any comment beside the opening indicator.
        const marker = srcToken.props[0]
        if (marker?.type === 'block-scalar-header')
          ranges.push({ from, to: from + marker.source.length, tag: tags.string })
        const contentFrom = to - srcToken.source.length
        if (contentFrom < to)
          ranges.push({ from: contentFrom, to, tag: tags.string })
        return
      }
      const kind = typeof value
      const tag = value === null ? tags.null : (kind === 'string' || kind === 'number' || kind === 'boolean') ? scalarTags[kind] : undefined
      if (tag)
        ranges.push({ from, to, tag })
    },
  })
  highlights.set(header, ranges)
  return ranges
}
