import type { MarkdownNode, SourceRange } from './core.ts'
import { createMarkdown, hasPrivateMarkupCandidate } from './core.ts'

export type PrivateMarkdownRedactionResult
  = | { ok: true, markdown: string, redacted: boolean }
    | { ok: false, markdown: string, code: 'invalid-private-boundary' }

const privatePlaceholder = '<good></good>'
let parser: ReturnType<typeof createMarkdown> | undefined

function outerPrivateRanges(nodes: readonly MarkdownNode[], ranges: SourceRange[]) {
  for (const node of nodes) {
    if (node.kind === 'good') {
      ranges.push(node)
      continue
    }
    if (node.titleNodes)
      outerPrivateRanges(node.titleNodes, ranges)
    if (node.children)
      outerPrivateRanges(node.children, ranges)
  }
}

function hiddenDocument(): PrivateMarkdownRedactionResult {
  return { ok: false, code: 'invalid-private-boundary', markdown: privatePlaceholder }
}

/** Builds the public Markdown sent to readers, substituting a whole-document placeholder if a boundary is uncertain. */
export function redactPrivateMarkdown(source: string): PrivateMarkdownRedactionResult {
  try {
    if (typeof source !== 'string')
      return hiddenDocument()
    if (! hasPrivateMarkupCandidate(source))
      return { ok: true, markdown: source, redacted: false }

    const document = (parser ??= createMarkdown()).parse(source)
    if (document.unparsedPrivateBoundary !== false)
      return hiddenDocument()

    const ranges: SourceRange[] = []
    outerPrivateRanges(document.nodes, ranges)
    if (! ranges.length)
      return { ok: true, markdown: source, redacted: false }

    ranges.sort((left, right) => left.from - right.from)
    const parts: string[] = []
    let cursor = 0
    for (const { from, to } of ranges) {
      if (! Number.isInteger(from) || ! Number.isInteger(to) || from < cursor || to <= from || to > source.length)
        return hiddenDocument()
      const markup = source.slice(from, to)
      if (! /^<good\s*>/i.test(markup) || ! /<\/good\s*>$/i.test(markup))
        return hiddenDocument()

      parts.push(source.slice(cursor, from), privatePlaceholder)
      cursor = to
    }
    parts.push(source.slice(cursor))
    const markdown = parts.join('')
    return { ok: true, markdown, redacted: markdown !== source }
  }
  catch {
    return hiddenDocument()
  }
}
