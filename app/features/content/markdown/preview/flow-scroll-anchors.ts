import type { ContentHtmlNode, ContentHtmlView } from '@shared/content-html-view'
import type { ArchiveDocument, ArchiveNode } from '../../../../../prototypes/story-html/src/core'

interface SourceSpan { start: number, end: number }
export type FlowScrollSpans = ReadonlyMap<ContentHtmlNode, SourceSpan>
export interface FlowScrollAnchor { line: number, y: number, edge: 'start' | 'end' }

/** Both scroll directions interpolate the same samples, so both axes must increase. */
export function monotonic_scroll_anchors(samples: readonly FlowScrollAnchor[], end?: FlowScrollAnchor): FlowScrollAnchor[] {
  const anchors: FlowScrollAnchor[] = [{ line: 0, y: 0, edge: 'start' }]
  const start_y_by_line = new Map<number, number>()
  for (const sample of samples) {
    if (sample.edge === 'start')
      start_y_by_line.set(sample.line, Math.min(start_y_by_line.get(sample.line) ?? Infinity, sample.y))
  }
  const ordered = samples.map((sample) => {
    // An exclusive end can share a source line with the next block's entry.
    // Leave the second half of the closing line for the visible gap between them.
    const next_y = start_y_by_line.get(sample.line)
    return sample.edge === 'end' && next_y !== undefined && next_y > sample.y + 1
      ? { ... sample, line: sample.line - 0.5 }
      : sample
  }).sort((a, b) => a.line - b.line || Number(a.edge === 'end') - Number(b.edge === 'end') || a.y - b.y)
  for (const sample of ordered) {
    const previous = anchors.at(- 1)!
    if (sample.line <= previous.line || (end && (sample.line >= end.line || sample.y >= end.y - 1)))
      continue
    if (sample.y > previous.y + 1) {
      anchors.push(sample)
    }
    else if (sample.edge === 'start' && previous.edge === 'end' && Math.abs(sample.y - previous.y) <= 1) {
      // Keep the next block's entry if it touches the preceding flow's end.
      anchors[anchors.length - 1] = { ... sample, y: Math.max(sample.y, previous.y) }
    }
  }
  if (end)
    anchors.push(end)
  return anchors
}

export const flow_scroll_end = '/archive-scroll'
// Only these tags can expose their children as a sequence of vertical boxes.
// Tables, code, media and cards contribute their outer box, including captions.
const flow_containers = new Set(['article', 'aside', 'blockquote', 'dd', 'details', 'div', 'dl', 'figcaption', 'figure', 'li', 'ol', 'section', 'ul'])

export function flow_scroll_start({ start, end }: SourceSpan) {
  return `archive-scroll:${start}:${end}`
}

export function flow_scroll_spans(source: string, archive: ArchiveDocument, view: ContentHtmlView): FlowScrollSpans {
  const body = archive.frontMatter.bodyFrom
  const starts = [body]
  for (const ending of source.slice(body).matchAll(/\r\n?|\n/gu))
    starts.push(body + ending.index + ending[0].length)

  function line_at(pos: number) {
    let low = 0
    let high = starts.length
    while (low + 1 < high) {
      const middle = (low + high) >>> 1
      if (starts[middle]! <= pos)
        low = middle
      else
        high = middle
    }
    return low
  }

  const spans = new Map<ContentHtmlNode, SourceSpan>()
  function visit(raw: readonly ArchiveNode[], rendered: readonly ContentHtmlNode[]) {
    // Projection preserves sibling order. Redaction can remove descendants.
    if (raw.length !== rendered.length)
      return
    for (const [index, node] of raw.entries()) {
      const projected = rendered[index]!
      if (node.type === 'text') {
        if (projected.type !== 'text' || ! /[^\t\n\f\r ]/u.test(projected.text))
          continue
        const text = source.slice(node.from, node.to)
        const from = node.from + /^[\t\n\f\r ]*/u.exec(text)![0].length
        const to = node.to - /[\t\n\f\r ]*$/u.exec(text)![0].length
        spans.set(projected, { start: line_at(from), end: line_at(to - 1) + 1 })
      }
      else {
        if (projected.type === 'text' || (projected.type === 'element' && projected.tag !== node.tag))
          continue
        spans.set(projected, { start: line_at(node.from), end: line_at(node.to - 1) + 1 })
        if (projected.type === 'element' && flow_containers.has(projected.tag))
          visit(node.children, projected.children)
      }
    }
  }
  visit(archive.nodes, view.nodes)
  return spans
}

interface FlowBox extends SourceSpan { top: number, bottom: number }

/** Source ranges are comments so measuring them does not create a box or change line wrapping. */
export function measure_flow_scroll_anchors(body: Element, origin: number): FlowScrollAnchor[] {
  const anchors: FlowScrollAnchor[] = []
  const range = body.ownerDocument.createRange()

  function push(box: FlowBox) {
    anchors.push({ line: box.start, y: box.top - origin, edge: 'start' }, { line: box.end, y: box.bottom - origin, edge: 'end' })
  }

  function visit(parent: Element) {
    let inline: FlowBox | undefined
    let opening: { marker: ChildNode, span: SourceSpan } | undefined
    const flush = () => {
      if (inline)
        push(inline)
      inline = undefined
    }

    for (const child of parent.childNodes) {
      if (child.nodeType === Node.COMMENT_NODE) {
        const match = /^archive-scroll:(\d+):(\d+)$/u.exec(child.nodeValue ?? '')
        if (match) {
          opening = { marker: child, span: { start: Number(match[1]), end: Number(match[2]) } }
          continue
        }
        if (child.nodeValue !== flow_scroll_end || ! opening)
          continue
        const { marker, span } = opening
        opening = undefined
        let element: Element | undefined
        for (let node = marker.nextSibling; node && node !== child; node = node.nextSibling) {
          if (node.nodeType === Node.ELEMENT_NODE) {
            element = node as Element
            break
          }
        }
        const style = element && getComputedStyle(element)
        const display = style?.display ?? 'inline'
        if (display === 'none' || style?.position === 'absolute' || style?.position === 'fixed')
          continue
        // CSS's outer display determines participation. A div with inline-block
        // (including a private box) still belongs to its siblings' inline flow.
        const is_inline = /^(?:inline(?:$|[- ])|ruby)/u.test(display) || display === 'contents'
        if (! is_inline)
          flush()
        let rect: DOMRect
        if (element && display !== 'contents') {
          rect = element.getBoundingClientRect()
        }
        else {
          range.setStartAfter(marker)
          range.setEndBefore(child)
          rect = range.getBoundingClientRect()
        }
        if (rect.height <= 0)
          continue
        const box = { ... span, top: rect.top, bottom: rect.bottom }
        if (is_inline) {
          inline = inline
            ? { start: inline.start, end: box.end, top: Math.min(inline.top, box.top), bottom: Math.max(inline.bottom, box.bottom) }
            : box
        }
        else {
          push(box)
          // A collapsed details can still report nonzero rects for hidden children.
          if (element?.firstElementChild && flow_containers.has(element.localName) && /^(?:block|flow-root|list-item)$/u.test(display)
            && (element.localName !== 'details' || element.hasAttribute('open')) && style?.contentVisibility !== 'hidden') {
            visit(element)
          }
        }
      }
      else if (! opening && child.nodeType === Node.ELEMENT_NODE && (child as Element).classList.contains('story-section')) {
        flush()
        visit(child as Element)
      }
    }
    flush()
  }

  visit(body)
  return anchors
}
