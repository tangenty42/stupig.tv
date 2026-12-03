import type { ArchiveDiagnostic, ArchiveDocument, ArchiveElement, ArchiveNode, SourceRange } from './core.ts'
import { archiveTags } from './core.ts'
import { literalTags } from './source-format.ts'
import { archiveFlowWrappers } from './tag-layout.ts'

const paragraphParents = new Set(['article', 'aside', 'blockquote', 'details', 'div', 'section'])
const compactParents = new Set(['dd', 'li', 'td', 'th'])
const structuralParents = new Set(['dl', 'figure', 'ol', 'table', 'tbody', 'tfoot', 'thead', 'tr', 'ul'])
const layoutSpace = /[\t\n\f\r ]/u
const lineBreak = /[\r\n]/u
const blankLine = /(?:\r\n|\r(?!\n)|\n)[\t\f ]*(?:\r\n|\r(?!\n)|\n)/gu
const comment = /<!--[\s\S]*?-->/gu

interface Part extends SourceRange {
  kind: 'block' | 'prose' | 'inline-carousel'
}

export function lintBareParagraphs(source: string, archive: ArchiveDocument) {
  const diagnostics: (ArchiveDiagnostic & { wrapParagraph: true })[] = []
  if (! archive.structureValid)
    return diagnostics

  const blockCache = new WeakMap<ArchiveElement, boolean>()
  function isIntrinsicBlock(node: ArchiveNode): boolean {
    if (node.type === 'text')
      return false
    const cached = blockCache.get(node)
    if (cached !== undefined)
      return cached
    const block = archiveTags[node.tag]?.block === true || (archiveFlowWrappers.has(node.tag) && node.children.some(isIntrinsicBlock))
    blockCache.set(node, block)
    return block
  }

  function atLineBoundary(position: number, step: - 1 | 1) {
    while (position >= 0 && position < source.length && /[\t\f ]/u.test(source[position]!))
      position += step
    return position < 0 || position >= source.length || lineBreak.test(source[position]!)
  }

  function isStandaloneCarousel(node: ArchiveElement) {
    return node.tag === 'carousel' && atLineBoundary(node.from - 1, - 1)
      && (atLineBoundary(node.to, 1) || lineBreak.test(source.slice(node.from, node.to)))
  }

  function acceptsSiblingParagraphs(node: ArchiveElement) {
    return paragraphParents.has(node.tag) || compactParents.has(node.tag) || structuralParents.has(node.tag) || node.tag === 'carousel' || node.tag === 'good'
  }

  function collectParts(nodes: readonly ArchiveNode[]): Part[] {
    const parts: Part[] = []
    function appendText(from: number, to: number) {
      while (from < to && layoutSpace.test(source[from]!))
        from ++
      while (from < to && layoutSpace.test(source[to - 1]!))
        to --
      if (from < to)
        parts.push({ kind: 'prose', from, to })
    }
    for (const node of nodes) {
      if (node.type === 'element') {
        const block = isIntrinsicBlock(node) || isStandaloneCarousel(node)
        const inlineKind = node.tag === 'carousel' ? 'inline-carousel' : 'prose'
        parts.push({ kind: block ? 'block' : inlineKind, from: node.from, to: node.to })
      }
      else {
        let from = node.from
        for (const match of source.slice(node.from, node.to).matchAll(blankLine)) {
          const at = node.from + match.index
          appendText(from, at)
          from = at + match[0].length
        }
        appendText(from, node.to)
      }
    }
    return parts
  }

  function gapMatches(previous: SourceRange, next: SourceRange, pattern: RegExp) {
    return source.slice(previous.to, next.from).split(comment).some(part => part.search(pattern) >= 0)
  }

  function paragraphRuns(nodes: readonly ArchiveNode[]) {
    const parts = collectParts(nodes)
    const runs: Part[] = []
    let run: Part | undefined
    for (const part of parts) {
      if (part.kind === 'block') {
        run = undefined
        continue
      }
      if (run && ! gapMatches(run, part, blankLine)) {
        run.to = part.to
        if (part.kind === 'prose')
          run.kind = 'prose'
      }
      else {
        run = { ... part }
        runs.push(run)
      }
    }
    return runs
  }

  function visit(nodes: readonly ArchiveNode[], parent?: ArchiveElement, styled = false) {
    const compact = parent && compactParents.has(parent.tag)
    if (! parent || compact || paragraphParents.has(parent.tag)) {
      const runs = paragraphRuns(nodes)
      if (! compact || runs.length > 1 || nodes.some(node => node.type === 'element' && node.tag === 'p')) {
        for (const { from, to, kind } of runs) {
          // Wrapping a run made solely of inline carousels changes how it sits next to other blocks.
          const canWrap = ! styled && kind !== 'inline-carousel'
          diagnostics.push({
            from,
            to,
            severity: 'warning',
            code: 'W30',
            source: 'format',
            message: '行内正文须放在 <p> 段落内',
            wrapParagraph: true,
            ... (canWrap ? { fix: [{ from, to: from, insert: '<p>' }, { from: to, to, insert: '</p>' }] } : {}),
          })
        }
      }
    }
    for (const node of nodes) {
      if (node.type === 'element' && ! literalTags.has(node.tag) && acceptsSiblingParagraphs(node))
        visit(node.children, node, styled || !! node.attrs.class)
    }
  }

  visit(archive.nodes)
  return diagnostics.sort((left, right) => left.from - right.from)
}
