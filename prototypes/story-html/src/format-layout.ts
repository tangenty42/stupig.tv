import type { ArchiveElement, ArchiveNode } from './core.ts'
import { layoutCarouselItems } from './carousel-items.ts'
import { archiveCardTags, archiveTags, htmlWhitespaceOnly } from './core.ts'
import { literalTags } from './source-format.ts'

const collapsible = /[ \t\r\n\f]+/gu
const spaceEdges = /^ | $/gu
const boxes = new Set([... archiveCardTags, 'carousel', 'good', 'img', 'wbr'])
const specialTextTags = new Set(['q', 'ruby', 'rp', 'rt'])

function block(node: ArchiveNode) {
  return node.type === 'element' && archiveTags[node.tag]?.block === true
}

function keepsLiteralLayout(node: ArchiveElement) {
  return !! node.attrs.class || literalTags.has(node.tag) || specialTextTags.has(node.tag)
}

function captionText(nodes: readonly ArchiveNode[], publicView: boolean): string {
  return nodes.map(node => node.type === 'text' ? node.text : publicView && node.tag === 'good' ? '' : captionText(node.children, publicView)).join('')
}

/** Compare rendered separators while retaining the editor's existing structural check. */
export function formatLayoutKey(nodes: readonly ArchiveNode[], source: string): string {
  function caption(node: ArchiveElement) {
    if (! node.children.some(child => child.type === 'element' || ! htmlWhitespaceOnly.test(child.text)))
      return null
    const text = (publicView: boolean) => {
      const value = captionText(node.children, publicView)
      return value ? value.replace(collapsible, ' ').replace(spaceEdges, '') : null
    }
    return node.attrs.alt || node.attrs.title ? [] : [text(false), text(true)]
  }

  function box(node: ArchiveElement): unknown {
    // Preformatted text is already dedented by the parser. Save separately checks the exact literal subtree.
    if (node.tag === 'pre' && ! node.attrs.class)
      return [node.tag, captionText(node.children, false)]
    if (keepsLiteralLayout(node))
      return [node.tag, source.slice(node.openTo, node.closeFrom ?? node.openTo)]
    if (node.tag === 'carousel') {
      // <summary> groups with prose in the viewer and lays out as a block within it.
      const items = layoutCarouselItems(node.children, child => child.type === 'element' && child.tag !== 'summary' && block(child))
      return [node.tag, items.map((item) => {
        if (item.type === 'gap')
          return item.type
        if (item.type === 'prose')
          return [item.type, flow(item.parts.map(part => typeof part === 'string' ? part : part.node))]
        return [item.type, flow([item.node])]
      })]
    }
    const cardCaption = archiveCardTags.has(node.tag) && node.tag !== 'link-card' ? caption(node) : null
    return [node.tag, flow(node.children), cardCaption]
  }

  function flow(contents: readonly (string | ArchiveNode)[]) {
    const parts: unknown[] = []
    let text: string[] = []
    let hasContent = false
    let pendingSpace = false

    function flushText() {
      if (text.length) {
        parts.push(text.join(''))
        text = []
      }
    }

    function addSpace() {
      if (hasContent && pendingSpace)
        text.push(' ')
      pendingSpace = false
      hasContent = true
    }

    function visit(node: string | ArchiveNode) {
      if (typeof node === 'string' || node.type === 'text') {
        const value = (typeof node === 'string' ? node : node.text).replace(collapsible, ' ')
        pendingSpace ||= value.startsWith(' ')
        const visible = value.replace(spaceEdges, '')
        if (visible) {
          addSpace()
          text.push(visible)
        }
        pendingSpace ||= value.endsWith(' ')
        return
      }

      const hardBreak = ! node.attrs.class && (block(node) || node.tag === 'br')
      if (hardBreak) {
        flushText()
        parts.push(box(node))
        pendingSpace = hasContent = false
      }
      else if (boxes.has(node.tag) || keepsLiteralLayout(node)) {
        addSpace()
        flushText()
        parts.push(box(node))
      }
      else {
        node.children.forEach(visit)
      }
    }

    contents.forEach(visit)
    flushText()
    return parts
  }

  return JSON.stringify(flow(nodes))
}
