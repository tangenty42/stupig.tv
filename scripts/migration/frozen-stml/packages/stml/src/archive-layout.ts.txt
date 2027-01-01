import type { ArchiveNode, SourceRange } from './core.ts'
import { archiveTags } from './core.ts'
import { archiveFlowWrappers } from './tag-layout.ts'

const phrasingTags = new Set('abbr b bdi bdo cite code del dt em h1 h2 h3 h4 h5 h6 i ins kbd mark p pre q rp rt ruby s samp small span strong sub summary sup time u var'.split(' '))
const lineBreak = /[\r\n]/u
const whitespace = /\s/u

function nativeBlock(tag: string) {
  return archiveTags[tag]?.block === true
}

function renderedBlock(tag: string) {
  // A summary lays out inside a prose item in the carousel.
  return tag !== 'summary' && nativeBlock(tag)
}

export function archiveChildrenInline(tag: string, inline: boolean) {
  return inline || phrasingTags.has(tag)
}

export function isSourcePlacedWrapper(tag: string) {
  return tag === 'good' || tag === 'carousel'
}

export function hasSourceLineBoundary(source: string, position: number, step: 1 | - 1) {
  for (let at = position; at >= 0 && at < source.length; at += step) {
    const char = source[at]!
    if (lineBreak.test(char))
      return true
    if (! whitespace.test(char))
      return false
  }
  return true
}

export function standsOnOwnLine(source: string, { from, to }: SourceRange) {
  return hasSourceLineBoundary(source, from - 1, - 1)
    && (hasSourceLineBoundary(source, to, 1) || lineBreak.test(source.slice(from, to)))
}

export function archiveBlockCheck(isBlockTag = nativeBlock, redactedFlow?: ReadonlySet<number>) {
  const blocks = new WeakMap<ArchiveNode, boolean>()
  function isBlock(node: ArchiveNode): boolean {
    if (node.type === 'text')
      return false
    const cached = blocks.get(node)
    if (cached !== undefined)
      return cached
    const result = isBlockTag(node.tag) || !! redactedFlow?.has(node.from)
      || (archiveFlowWrappers.has(node.tag) && node.children.some(isBlock))
    blocks.set(node, result)
    return result
  }
  return isBlock
}

/** Classify the authored flow before resolving resource URLs or choosing placeholders. */
export function createArchiveLayout({ source, redactedFlow }: { source?: string, redactedFlow?: ReadonlySet<number> } = {}) {
  const hasBlock = archiveBlockCheck(renderedBlock, redactedFlow)

  function blockPlacement(nodes: readonly ArchiveNode[], index: number, inline: boolean) {
    const node = nodes[index]!
    if (inline || node.type !== 'element')
      return false
    if (redactedFlow?.has(node.from) || node.children.some(hasBlock))
      return true
    if (source !== undefined)
      return standsOnOwnLine(source, node)
    const previous = nodes[index - 1]
    const next = nodes[index + 1]
    return (! previous || (previous.type === 'text' && (/\n[\t ]*$/u.test(previous.text) || (index === 1 && ! previous.text.trim()))))
      && (! next || (next.type === 'text' && (/^[\t \r]*\n/u.test(next.text) || (index === nodes.length - 2 && ! next.text.trim()))))
  }

  function isBlock(nodes: readonly ArchiveNode[], index: number, inline: boolean, keepsChildren = true) {
    const node = nodes[index]!
    return node.type === 'element' && (
      renderedBlock(node.tag)
      || (isSourcePlacedWrapper(node.tag) && blockPlacement(nodes, index, inline))
      || (keepsChildren && archiveFlowWrappers.has(node.tag) && node.children.some(hasBlock))
    )
  }

  return { hasBlock, blockPlacement, isBlock }
}
