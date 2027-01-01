import type { ArchiveDiagnostic, ArchiveElement, ArchiveNode } from './core.ts'
import { archiveChildrenInline, createArchiveLayout, hasSourceLineBoundary } from './archive-layout.ts'
import { layoutCarouselItems } from './carousel-items.ts'
import { literalTags } from './source-format.ts'
import { archiveIndentUnit, sourceLines } from './source-indent.ts'

const layoutSpace = /^[\t \r\n]*$/u
const lineEnding = /\r\n|\r|\n/u

interface CarouselFormattingDiagnostic extends ArchiveDiagnostic {
  code: 'SW05'
  carouselFrom: number
  preserveLayout: true
}

export function isCarouselFormattingDiagnostic(issue: ArchiveDiagnostic): issue is CarouselFormattingDiagnostic {
  return issue.code === 'SW05' && 'carouselFrom' in issue
}

export function carouselFormatting(source: string, nodes: readonly ArchiveNode[]) {
  const diagnostics: CarouselFormattingDiagnostic[] = []
  const itemStarts = new Set<number>()
  const blockGapStarts = new Set<number>()
  const shellEdges = new Set<number>()
  const { hasBlock } = createArchiveLayout({ source })
  let sourcePositions: ReturnType<typeof sourceLines> | undefined
  const documentNewline = lineEnding.exec(source)?.[0] ?? '\n'

  function start(node: ArchiveNode) {
    if (node.type === 'element')
      return node.from
    const spaces = /^[\t \r\n]*/u.exec(source.slice(node.from, node.to))![0]
    return node.from + spaces.length
  }

  function end(node: ArchiveNode) {
    if (node.type === 'element')
      return node.to
    const spaces = /[\t \r\n]*$/u.exec(source.slice(node.from, node.to))![0]
    return node.to - spaces.length
  }

  function inspect(node: ArchiveElement, inline: boolean) {
    shellEdges.add(node.openFrom)
    if (node.closeFrom === undefined)
      return
    shellEdges.add(node.closeFrom)

    const items = layoutCarouselItems(node.children, hasBlock).flatMap(item => item.type === 'gap'
      ? []
      : [item.type === 'prose' ? { first: item.first, last: item.last } : { first: item.node, last: item.node }])
    for (const { first } of items.slice(1))
      itemStarts.add(first.from)
    if (items.length < 2 || inline || ! hasSourceLineBoundary(source, node.from - 1, - 1) || ! hasSourceLineBoundary(source, node.to, 1))
      return

    // A direct paragraph can contribute multiple rendered items. Maintain
    // its own boundaries instead of editing the spacing inside that paragraph.
    const paragraphs = new Map<ArchiveNode, ArchiveElement>()
    for (const child of node.children) {
      if (child.type === 'element' && child.tag === 'p') {
        for (const part of child.children)
          paragraphs.set(part, child)
      }
    }
    const directChild = (part: ArchiveNode) => paragraphs.get(part) ?? part

    const { lines, lineIndexAt } = sourcePositions ??= sourceLines(source)
    const line = lineIndexAt(node.openFrom)
    const { from: lineFrom, to: lineTo } = lines[line]!
    const wrapperIndent = source.slice(lineFrom, node.openFrom)
    const newline = lines[line + 1] ? source.slice(lineTo, lines[line + 1]!.from) : documentNewline
    const childIndent = wrapperIndent + archiveIndentUnit

    function report(from: number, to: number, indent: string, message: string) {
      const gap = source.slice(from, to)
      if (from > to || ! layoutSpace.test(gap))
        return
      const existing = lineEnding.exec(gap)
      if (existing && ! lineEnding.test(gap.slice(existing.index + existing[0].length)))
        return
      const insert = (existing?.[0] ?? newline) + indent
      diagnostics.push({ from, to, message, code: 'SW05', source: 'format', severity: 'warning', carouselFrom: node.openFrom, preserveLayout: true, fix: [{ from, to, insert }] })
    }

    report(node.openTo, start(directChild(items[0]!.first)), childIndent, '轮播开标签与首项之间须留一个换行')

    for (let index = 1; index < items.length; index ++) {
      const previous = directChild(items[index - 1]!.last)
      const next = directChild(items[index]!.first)
      if (previous !== next) {
        const nextStart = start(next)
        blockGapStarts.add(nextStart)
        const previousEnd = end(previous)
        // Whitespace presence is meaningful for the preview. Leave tight pairs tight.
        if (previousEnd < nextStart)
          report(previousEnd, nextStart, childIndent, '轮播项目之间须留一个换行')
      }
    }
    report(end(directChild(items.at(- 1)!.last)), node.closeFrom, wrapperIndent, '轮播末项与闭标签之间须留一个换行')
  }

  function walk(children: readonly ArchiveNode[], inline = false) {
    for (const node of children) {
      if (node.type !== 'element' || literalTags.has(node.tag))
        continue
      if (node.tag === 'carousel')
        inspect(node, inline)
      walk(node.children, archiveChildrenInline(node.tag, inline))
    }
  }

  walk(nodes)
  return { diagnostics, itemStarts, blockGapStarts, shellEdges }
}
