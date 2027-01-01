import type { ArchiveDiagnostic, ArchiveNode, ArchiveTagSpec } from './core.ts'
import { literalTags } from './source-format.ts'
import { archiveFlowWrappers } from './tag-layout.ts'

export const cardTags = new Set(['a', 'carousel', 'file-card', 'good', 'iframe', 'iframe-card', 'image-card', 'img', 'link-card', 'content-card'])
export const fullwidthPunctuation = /[‘’“”·—…–・～]|(?=\p{P})[\u3000-\u303F\uFE10-\uFE1F\uFE30-\uFE4F\uFF01-\uFF60]/u
export const emoji = /^\p{RGI_Emoji}$/v
let cached_segmenter: Intl.Segmenter | undefined
// Legacy engines have no native Segmenter; the client polyfill loads before
// prose spacing first runs, so construct lazily instead of at module scope.
export function graphemes() {
  return cached_segmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' })
}

type Boundary = 'card' | 'separator' | { text: string, index: number, checked?: true }

interface Boundaries {
  start?: Boundary
  end?: Boundary
  contentStart?: Boundary
  contentEnd?: Boundary
  block: boolean
}

function needsGap(boundary: Boundary) {
  if (typeof boundary === 'string')
    return boundary === 'card'
  const { text, index } = boundary
  const char = text[index]!
  if (/\s/u.test(char) || fullwidthPunctuation.test(char))
    return false
  const cluster = graphemes().segment(text).containing(index)?.segment
  return ! cluster || ! emoji.test(cluster)
}

function isChecked(boundary: Boundary) {
  return boundary === 'card' || (typeof boundary !== 'string' && boundary.checked === true)
}

function inlineBoundary(edge: Boundary | undefined): Boundary {
  if (typeof edge !== 'object')
    return 'card'
  return { ... edge, checked: true }
}

function boxBoundaries(start: Boundary, end: Boundary, block: boolean): Boundaries {
  return { start, end, contentStart: start, contentEnd: end, block }
}

export function lintCardSpacing(nodes: readonly ArchiveNode[], tags: Readonly<Record<string, ArchiveTagSpec>>, checkedInline?: (tag: string) => boolean): ArchiveDiagnostic[] {
  const diagnostics: ArchiveDiagnostic[] = []

  function walkSiblings(siblings: readonly ArchiveNode[], literal = false): Boundaries {
    let start: Boundary | undefined
    let end: Boundary | undefined
    let contentStart: Boundary | undefined
    let contentEnd: Boundary | undefined
    let block = false
    for (const node of siblings) {
      const next = nodeBoundaries(node, literal)
      block ||= next.block
      if (next.start === undefined)
        continue

      const leftChecked = end !== undefined && isChecked(end)
      const rightChecked = isChecked(next.start)
      if (end && (leftChecked || rightChecked) && needsGap(end) && needsGap(next.start)) {
        const side = leftChecked && rightChecked ? '卡片之间' : leftChecked ? '卡片后' : '卡片前'
        diagnostics.push({
          from: node.from,
          to: node.from,
          severity: 'warning',
          code: 'W27',
          source: 'format',
          message: `${side}应留空白（全角标点或 emoji 旁可省略）`,
          fix: literal ? undefined : [{ from: node.from, to: node.from, insert: ' ' }],
        })
      }
      start ??= next.start
      end = next.end
      contentStart ??= next.contentStart
      contentEnd = next.contentEnd ?? contentEnd
    }
    return { start, end, contentStart, contentEnd, block }
  }

  function nodeBoundaries(node: ArchiveNode, literal: boolean): Boundaries {
    if (node.type === 'text') {
      const text = node.text
      if (! text)
        return { block: false }
      const start = { text, index: 0 }
      const end = { text, index: text.length - 1 }
      if (! checkedInline)
        return { start, end, block: false }

      // Padding inside a formatting tag is checked separately. Use the first
      // and last visible characters to decide whether its outer gap is optional.
      const first = text.search(/\S/u)
      if (first < 0)
        return { start, end, block: false }
      return {
        start, end, block: false,
        contentStart: { text, index: first },
        contentEnd: { text, index: text.trimEnd().length - 1 },
      }
    }

    // Boxes separate their own content from the enclosing flow. Ordinary inline
    // tags expose their text edges so wrapping an unspaced card cannot hide it.
    const children = walkSiblings(node.children, literal || literalTags.has(node.tag))
    const block = tags[node.tag]?.block === true || (children.block && archiveFlowWrappers.has(node.tag))
    if (block || node.tag === 'br')
      return boxBoundaries('separator', 'separator', block)
    if (cardTags.has(node.tag))
      return boxBoundaries('card', 'card', block)
    if (checkedInline?.(node.tag))
      return boxBoundaries(inlineBoundary(children.contentStart), inlineBoundary(children.contentEnd), block)
    return children
  }

  walkSiblings(nodes)
  return diagnostics.sort((left, right) => left.from - right.from)
}
