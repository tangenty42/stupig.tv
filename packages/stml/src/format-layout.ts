import type { ArchiveElement, ArchiveNode } from './core.ts'
import { archiveChildrenInline, createArchiveLayout, isSourcePlacedWrapper } from './archive-layout.ts'
import { layoutCarouselItems } from './carousel-items.ts'
import { archiveCardTags, archiveTags } from './core.ts'
import { parseArchiveReference } from './references.ts'
import { literalTags } from './source-format.ts'
import { archiveAttachmentRoute, nativeWebUrl } from './urls.ts'

const collapsible = /[ \t\r\n\f]+/gu
const spaceEdges = /^ | $/gu
const boxes = new Set([... archiveCardTags, 'carousel', 'good', 'img', 'wbr'])
const specialTextTags = new Set(['q', 'ruby', 'rp', 'rt'])
const restrictedResourceTags = new Set(['a', 'file-card', 'link-card', 'content-card'])

type CaptionNode
  = | { type: 'text', text: string }
    | { type: 'element', tag: string, children: readonly CaptionNode[] }
    | { type: 'redacted' }

function block(node: CaptionNode) {
  return node.type === 'element' && archiveTags[node.tag]?.block === true
}

function keepsLiteralLayout(node: ArchiveElement) {
  return literalTags.has(node.tag) || specialTextTags.has(node.tag)
}

function literalText(nodes: readonly ArchiveNode[]): string {
  return nodes.map(node => node.type === 'text' ? node.text : literalText(node.children)).join('')
}

/** Derive a plain media label independently of source line breaks between blocks. */
export function mediaCaptionText(nodes: readonly CaptionNode[], hidden?: WeakSet<CaptionNode>) {
  const parts: string[] = []
  function append(node: CaptionNode) {
    if (node.type === 'text') {
      parts.push(node.text)
    }
    else if (node.type === 'element' && ! hidden?.has(node)) {
      const separator = block(node) || node.tag === 'br' ? ' ' : ''
      parts.push(separator)
      node.children.forEach(append)
      parts.push(separator)
    }
  }
  nodes.forEach(append)
  return parts.join('').replace(collapsible, ' ').replace(spaceEdges, '')
}

function canHideForPermissions(node: ArchiveElement) {
  if (node.tag === 'good')
    return true
  if (! restrictedResourceTags.has(node.tag))
    return false
  const value = node.attrs[node.tag === 'a' ? 'href' : 'src']
  if (! value)
    return false
  if (node.tag !== 'a' && parseArchiveReference(value)?.scheme === 'att')
    return true
  const url = nativeWebUrl(value, 'link', true)
  if (url) {
    try {
      const id = Number(archiveAttachmentRoute(new URL(url, 'https://archive.invalid').pathname))
      return Number.isSafeInteger(id) && id > 0
    }
    catch { /* An invalid route cannot resolve to a restricted attachment. */ }
  }
  return false
}

interface LayoutView {
  blocks: WeakSet<ArchiveElement>
  hidden?: WeakSet<CaptionNode>
}

/** Compare rendered separators while retaining the editor's existing structural check. */
export function formatLayoutKey(nodes: readonly ArchiveNode[], source: string): string {
  const layout = createArchiveLayout({ source })
  const blocks = new WeakSet<ArchiveElement>()
  const restrictedBlocks = new WeakSet<ArchiveElement>()
  const hidden = new WeakSet<CaptionNode>()
  let hasRestrictedView = false

  function markBlocks(siblings: readonly ArchiveNode[], inline = false) {
    for (const [index, node] of siblings.entries()) {
      if (node.type !== 'element')
        continue
      const block = layout.isBlock(siblings, index, inline)
      if (block)
        blocks.add(node)
      // Format without looking up attachments. Check the placeholder layout as well.
      let restrictedBlock = block
      if (canHideForPermissions(node)) {
        hasRestrictedView = true
        hidden.add(node)
        restrictedBlock = node.tag === 'good'
          ? layout.blockPlacement(siblings, index, inline)
          : layout.isBlock(siblings, index, inline, false)
      }
      if (restrictedBlock)
        restrictedBlocks.add(node)
      markBlocks(node.children, archiveChildrenInline(node.tag, inline))
    }
  }

  function box(node: ArchiveElement, view: LayoutView): unknown {
    const placement = isSourcePlacedWrapper(node.tag) ? view.blocks.has(node) : null
    if (view.hidden?.has(node))
      return [node.tag, placement]
    // Preformatted text is already dedented by the parser. Save separately checks the exact literal subtree.
    if (node.tag === 'pre')
      return [node.tag, literalText(node.children)]
    if (keepsLiteralLayout(node))
      return [node.tag, source.slice(node.openTo, node.closeFrom ?? node.openTo), placement]
    if (node.tag === 'carousel') {
      const items = layoutCarouselItems(node.children, child => child.type === 'element' && view.blocks.has(child))
      return [node.tag, placement, items.map((item) => {
        if (item.type === 'gap')
          return item.type
        if (item.type === 'prose')
          return [item.type, flow(item.parts.map(part => typeof part === 'string' ? part : part.node), view)]
        return [item.type, flow([item.node], view)]
      })]
    }
    const media = node.tag === 'image-card' || node.tag === 'iframe-card'
    const label = media && ! (node.attrs.alt || node.attrs.title)
      ? mediaCaptionText(node.children, view.hidden)
      : null
    return [node.tag, flow(node.children, view), label, placement]
  }

  function flow(contents: readonly (string | ArchiveNode)[], view: LayoutView) {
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

      const omitted = view.hidden?.has(node)
      const hardBreak = view.blocks.has(node) || node.tag === 'summary' || node.tag === 'br'
      if (hardBreak) {
        flushText()
        parts.push(box(node, view))
        pendingSpace = hasContent = false
      }
      else if (omitted || boxes.has(node.tag) || keepsLiteralLayout(node)) {
        addSpace()
        flushText()
        parts.push(box(node, view))
      }
      else {
        node.children.forEach(visit)
      }
    }

    contents.forEach(visit)
    flushText()
    return parts
  }

  markBlocks(nodes)
  return JSON.stringify([flow(nodes, { blocks }), hasRestrictedView ? flow(nodes, { blocks: restrictedBlocks, hidden }) : null])
}
