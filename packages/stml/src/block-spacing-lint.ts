import type { ArchiveDiagnostic, ArchiveDocument, ArchiveElement, ArchiveNode, ArchiveTextNode, SourceRange } from './core.ts'
import type { ArchiveSuppressions } from './lint-suppressions.ts'
import { decodeHTML } from 'entities'
import { archiveBlockCheck, hasSourceLineBoundary, isSourcePlacedWrapper, standsOnOwnLine } from './archive-layout.ts'
import { archiveTags, htmlWhitespaceOnly } from './core.ts'
import { literalTags } from './source-format.ts'
import { archiveFlowWrappers } from './tag-layout.ts'

const phrasingParents = new Set(['dt', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'summary'])
const lineBreak = /[\r\n]/u
const blankLine = /(?:\r\n|\r(?!\n)|\n)[ \t]*[\r\n]/u
const lineEnding = /\r\n|\n|\r/u
const trailingLayoutSpace = /[\t \f\r\n]*$/u

interface Sibling extends SourceRange {
  element?: ArchiveElement
  block?: ArchiveElement
}

interface GapParent extends SourceRange {
  tag: string
  openTo: number
  closeFrom: number
  parent?: GapParent
}

export interface BlockSpacingContext extends SourceRange {
  parent?: GapParent
}

interface BlockSpacingDiagnostic extends ArchiveDiagnostic {
  preserveLayout: true
  spacingContext: BlockSpacingContext
}

export function isBlockSpacingDiagnostic(issue: ArchiveDiagnostic): issue is BlockSpacingDiagnostic {
  return issue.code === 'W31' && 'spacingContext' in issue
}

export function isCompactBlockChild(parent: string | undefined, tag: string | undefined) {
  return tag === 'li' ? parent === 'ul' || parent === 'ol' : parent === 'tr' && (tag === 'th' || tag === 'td')
}

function isStructuralContainer(tag?: string) {
  return tag !== undefined && !! archiveTags[tag]?.children?.length
}

export function lintBlockSpacing(source: string, archive: ArchiveDocument, suppressions?: ArchiveSuppressions, carouselGapStarts?: ReadonlySet<number>) {
  if (! archive.structureValid)
    return []

  const diagnostics: BlockSpacingDiagnostic[] = []
  const newline = lineEnding.exec(source)?.[0] ?? '\n'
  const isIntrinsicBlock = archiveBlockCheck()

  function visibleText(node: ArchiveTextNode, structuralParent: boolean) {
    // ASCII whitespace entities between list and table elements are layout,
    // just like the equivalent literal spaces and tabs.
    if (structuralParent && htmlWhitespaceOnly.test(node.text))
      return undefined
    const raw = source.slice(node.from, node.to)
    const left = raw.replace(/^[ \t\r\n]+/u, '')
    const content = left.replace(/[ \t\r\n]+$/u, '')
    const from = node.from + raw.length - left.length
    return content ? { from, to: from + content.length } : undefined
  }

  function mayMoveWrapper(sibling: Sibling, before: boolean) {
    return !! sibling.element && ! sibling.block && isSourcePlacedWrapper(sibling.element.tag)
      && ! (before ? hasSourceLineBoundary(source, sibling.from - 1, - 1) : hasSourceLineBoundary(source, sibling.to, 1))
  }

  function reportGap(previous: Sibling, next: Sibling, parent: GapParent | undefined, depth: number) {
    if (parent?.tag === 'carousel' && carouselGapStarts?.has(next.from))
      return
    const previousAnchor = previous.block?.closeFrom ?? previous.block?.openFrom
    // Wrapping following prose in a paragraph changes the preferred edge of this
    // same gap. Keep a suppression at its former edge effective across rounds.
    const suppressedAfter = previousAnchor !== undefined && suppressions?.(previousAnchor)?.has('W31')
    const node = (suppressedAfter ? undefined : next.block) ?? previous.block
    if (! node)
      return
    const tag = parent?.tag
    const compact = isCompactBlockChild(tag, previous.block?.tag) && isCompactBlockChild(tag, next.block?.tag)
    const separator = compact ? lineBreak : blankLine
    // Only line breaks outside comments separate siblings.
    const parts = source.slice(previous.to, next.from).split(/<!--[\s\S]*?-->/gu)
    if (parts.some(part => separator.test(part)))
      return
    const afterLastComment = parts.at(- 1)!
    // For allowed ASCII whitespace entities, repair the layout after the
    // entity just as we do after a comment, leaving its spelling intact.
    const gap = isStructuralContainer(tag) && afterLastComment.includes('&') && htmlWhitespaceOnly.test(decodeHTML(afterLastComment))
      ? trailingLayoutSpace.exec(afterLastComment)![0]
      : afterLastComment
    const gapFrom = next.from - gap.length
    const atStart = node === next.block
    const edgeFrom = atStart ? node.openFrom : node.closeFrom ?? node.openFrom
    const edgeTo = atStart ? node.openTo : node.closeTo ?? node.openTo
    // When a comment spans lines after the block, mark the editable gap rather
    // than a closing tag on an earlier line.
    const afterComment = ! atStart && ! suppressedAfter && lineBreak.test(source.slice(edgeTo, gapFrom))
    const diagnostic: typeof diagnostics[number] = {
      from: afterComment ? gapFrom : edgeFrom,
      to: afterComment ? next.from : edgeTo,
      severity: 'warning',
      code: 'W31',
      source: 'format',
      preserveLayout: true,
      spacingContext: { from: previous.from, to: next.to, parent },
      message: `块级元素 <${node.tag}> ${atStart ? '前' : '后'}须${compact ? '换行' : '留空行'}`,
    }
    // Keep comment text byte-for-byte and avoid turning an inline card into a standalone one.
    if (/^[ \t\r\n]*$/u.test(gap) && ! mayMoveWrapper(previous, false) && ! mayMoveWrapper(next, true)) {
      const existing = lineEnding.exec(gap)
      const ending = existing?.[0] ?? newline
      const indent = existing ? gap.slice(existing.index + ending.length) : '  '.repeat(depth)
      diagnostic.fix = [{ from: gapFrom, to: next.from, insert: ending.repeat(compact ? 1 : 2) + indent }]
    }
    diagnostics.push(diagnostic)
  }

  function walk(nodes: readonly ArchiveNode[], parent?: GapParent, inline = false, depth = 0) {
    const structuralParent = isStructuralContainer(parent?.tag)
    let previous: Sibling | undefined
    for (const node of nodes) {
      const next = node.type === 'text'
        ? visibleText(node, structuralParent)
        : {
            from: node.from,
            to: node.to,
            element: node,
            block: ! inline && (isIntrinsicBlock(node) || (node.tag === 'carousel' && standsOnOwnLine(source, node))) ? node : undefined,
          }
      if (next) {
        if (previous)
          reportGap(previous, next, parent, depth)
        previous = next
      }
      if (node.type === 'element' && ! literalTags.has(node.tag) && node.closeFrom !== undefined && node.closeTo !== undefined) {
        const childParent = { tag: node.tag, from: node.openFrom, openTo: node.openTo, closeFrom: node.closeFrom, to: node.closeTo, parent }
        walk(node.children, childParent, inline || phrasingParents.has(node.tag) || (! archiveTags[node.tag]?.block && ! archiveFlowWrappers.has(node.tag)), depth + 1)
      }
    }
  }

  walk(archive.nodes)
  return diagnostics.sort((left, right) => left.from - right.from)
}
