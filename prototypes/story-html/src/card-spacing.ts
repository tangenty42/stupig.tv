import type { ArchiveDiagnostic, ArchiveNode, ArchiveTagSpec } from './core.ts'
import { literalTags } from './source-format.ts'

export const cardTags = new Set(['a', 'carousel', 'file-card', 'good', 'iframe', 'iframe-card', 'image-card', 'img', 'link-card', 'story-card'])
export const fullwidthPunctuation = /[‘’“”·—…–・～]|(?=\p{P})[\u3000-\u303F\uFE10-\uFE1F\uFE30-\uFE4F\uFF01-\uFF60]/u
export const emoji = /^\p{RGI_Emoji}$/v
export const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

type Boundary = 'card' | 'separator' | { text: string, index: number }

interface Boundaries {
  start?: Boundary
  end?: Boundary
  block: boolean
}

function needsGap(boundary: Boundary) {
  if (typeof boundary === 'string')
    return boundary === 'card'
  const { text, index } = boundary
  const char = text[index]!
  if (/\s/u.test(char) || fullwidthPunctuation.test(char))
    return false
  const cluster = graphemes.segment(text).containing(index)?.segment
  return ! cluster || ! emoji.test(cluster)
}

export function lintCardSpacing(nodes: readonly ArchiveNode[], tags: Readonly<Record<string, ArchiveTagSpec>>): ArchiveDiagnostic[] {
  const diagnostics: ArchiveDiagnostic[] = []

  function walkSiblings(siblings: readonly ArchiveNode[], literal = false): Boundaries {
    let start: Boundary | undefined
    let end: Boundary | undefined
    let block = false
    for (const node of siblings) {
      const next = nodeBoundaries(node, literal)
      block ||= next.block
      if (next.start === undefined)
        continue

      if (end && ((end === 'card' && needsGap(next.start)) || (next.start === 'card' && needsGap(end)))) {
        const side = end === 'card' && next.start === 'card' ? '卡片之间' : end === 'card' ? '卡片后' : '卡片前'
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
    }
    return { start, end, block }
  }

  function nodeBoundaries(node: ArchiveNode, literal: boolean): Boundaries {
    if (node.type === 'text') {
      if (! node.text)
        return { block: false }
      return { start: { text: node.text, index: 0 }, end: { text: node.text, index: node.text.length - 1 }, block: false }
    }

    // Boxes separate their own content from the enclosing flow. Ordinary inline
    // tags expose their text edges so wrapping an unspaced card cannot hide it.
    const children = walkSiblings(node.children, literal || literalTags.has(node.tag))
    const block = children.block || tags[node.tag]?.block === true
    if (block || node.tag === 'br')
      return { start: 'separator', end: 'separator', block }
    if (cardTags.has(node.tag))
      return { start: 'card', end: 'card', block }
    return children
  }

  walkSiblings(nodes)
  return diagnostics.sort((left, right) => left.from - right.from)
}
