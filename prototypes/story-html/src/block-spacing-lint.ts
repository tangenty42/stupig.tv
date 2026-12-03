import type { ArchiveDiagnostic, ArchiveDocument, ArchiveElement, ArchiveNode, SourceRange } from './core.ts'
import { archiveTags } from './core.ts'
import { literalTags } from './source-format.ts'
import { archiveFlowWrappers } from './tag-layout.ts'

const phrasingParents = new Set(['dt', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'summary'])
const horizontalSpace = /[^\S\r\n]/u
const lineBreak = /[\r\n]/u
const blankLine = /(?:\r\n|\r(?!\n)|\n)[ \t]*[\r\n]/u
const lineEnding = /\r\n|\n|\r/u

interface Sibling extends SourceRange {
  element?: ArchiveElement
  block?: ArchiveElement
}

export function isCompactBlockChild(parent: string | undefined, tag: string | undefined) {
  return tag === 'li' ? parent === 'ul' || parent === 'ol' : parent === 'tr' && (tag === 'th' || tag === 'td')
}

export function lintBlockSpacing(source: string, archive: ArchiveDocument) {
  if (! archive.structureValid)
    return []

  const diagnostics: (ArchiveDiagnostic & { preserveLayout: true })[] = []
  const newline = lineEnding.exec(source)?.[0] ?? '\n'
  const intrinsicBlocks = new WeakMap<ArchiveElement, boolean>()

  function isIntrinsicBlock(node: ArchiveNode): boolean {
    if (node.type === 'text')
      return false
    const cached = intrinsicBlocks.get(node)
    if (cached !== undefined)
      return cached
    const block = archiveTags[node.tag]?.block === true || (archiveFlowWrappers.has(node.tag) && node.children.some(isIntrinsicBlock))
    intrinsicBlocks.set(node, block)
    return block
  }

  function standsAlone(node: ArchiveElement) {
    return node.tag === 'carousel' && hasLineBoundary(node.from - 1, - 1)
      && (hasLineBoundary(node.to, 1) || lineBreak.test(source.slice(node.from, node.to)))
  }

  function hasLineBoundary(position: number, step: 1 | - 1) {
    while (position >= 0 && position < source.length && horizontalSpace.test(source[position]!))
      position += step
    return position < 0 || position >= source.length || lineBreak.test(source[position]!)
  }

  function visibleText(node: SourceRange) {
    const raw = source.slice(node.from, node.to)
    const left = raw.replace(/^[ \t\r\n]+/u, '')
    const content = left.replace(/[ \t\r\n]+$/u, '')
    const from = node.from + raw.length - left.length
    return content ? { from, to: from + content.length } : undefined
  }

  function mayMoveWrapper(sibling: Sibling, before: boolean) {
    return !! sibling.element && ! sibling.block && (sibling.element.tag === 'carousel' || sibling.element.tag === 'good')
      && ! (before ? hasLineBoundary(sibling.from - 1, - 1) : hasLineBoundary(sibling.to, 1))
  }

  function reportGap(previous: Sibling, next: Sibling, parent: string | undefined, depth: number) {
    const node = next.block ?? previous.block
    if (! node)
      return
    const compact = isCompactBlockChild(parent, previous.block?.tag) && isCompactBlockChild(parent, next.block?.tag)
    const separator = compact ? lineBreak : blankLine
    // Only line breaks outside comments separate siblings.
    const parts = source.slice(previous.to, next.from).split(/<!--[\s\S]*?-->/gu)
    if (parts.some(part => separator.test(part)))
      return
    const atStart = !! next.block
    const from = atStart ? node.openFrom : node.closeFrom ?? node.openFrom
    const to = atStart ? node.openTo : node.closeTo ?? node.openTo
    const diagnostic: typeof diagnostics[number] = {
      from,
      to,
      severity: 'warning',
      code: 'W31',
      source: 'format',
      preserveLayout: true,
      message: `块级元素 <${node.tag}> ${atStart ? '前' : '后'}须${compact ? '换行' : '留空行'}`,
    }
    const gap = parts.at(- 1)!
    // Keep comment text byte-for-byte and avoid turning an inline card into a standalone one.
    if (/^[ \t\r\n]*$/u.test(gap) && ! mayMoveWrapper(previous, false) && ! mayMoveWrapper(next, true)) {
      const existing = lineEnding.exec(gap)
      const ending = existing?.[0] ?? newline
      const indent = existing ? gap.slice(existing.index + ending.length) : '  '.repeat(depth)
      diagnostic.fix = [{ from: next.from - gap.length, to: next.from, insert: ending.repeat(compact ? 1 : 2) + indent }]
    }
    diagnostics.push(diagnostic)
  }

  function walk(nodes: readonly ArchiveNode[], parent?: string, inline = false, depth = 0) {
    let previous: Sibling | undefined
    for (const node of nodes) {
      const next = node.type === 'text'
        ? visibleText(node)
        : {
            from: node.from,
            to: node.to,
            element: node,
            block: ! inline && (isIntrinsicBlock(node) || standsAlone(node)) ? node : undefined,
          }
      if (next) {
        if (previous)
          reportGap(previous, next, parent, depth)
        previous = next
      }
      if (node.type === 'element' && ! literalTags.has(node.tag))
        walk(node.children, node.tag, inline || phrasingParents.has(node.tag) || (! archiveTags[node.tag]?.block && ! archiveFlowWrappers.has(node.tag)), depth + 1)
    }
  }

  walk(archive.nodes)
  return diagnostics.sort((left, right) => left.from - right.from)
}
