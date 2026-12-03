import type { ArchiveElement, ArchiveNode } from './core.ts'
import type { SourceIndentation } from './source-indent.ts'
import { decodeHTML } from 'entities'
import { archiveIndentUnit } from './source-indent.ts'

type ReportIndent = (from: number, to: number, expectedSpaces: number) => void

function isHorizontalSpace(char: string | undefined) {
  return char === ' ' || char === '\t'
}

function isLineBreak(char: string | undefined) {
  return char === '\r' || char === '\n'
}

function isNewlineAndIndent(raw: string, indent: string) {
  return isLineBreak(raw[0]) && raw.slice(raw.startsWith('\r\n') ? 2 : 1) === indent
}

function openingIndent(source: string, from: number) {
  let start = from
  while (isHorizontalSpace(source[start - 1]))
    start --
  return start === 0 || isLineBreak(source[start - 1]) ? source.slice(start, from) : undefined
}

function dedentCode(source: string, container: ArchiveElement, contentIndent: string, closerIndent: string, reportIndent: ReportIndent | undefined) {
  const [text] = container.children
  // The full raw span must be one text node. A comment or element in the span
  // keeps its existing projection instead of becoming visible code text.
  if (container.children.length !== 1 || text?.type !== 'text' || text.from !== container.openTo || text.to !== container.closeFrom)
    return undefined

  const parts = source.slice(text.from, text.to).split(/(\r\n|[\r\n])/u)
  if (parts.length < 5 || parts[0] !== '' || parts.at(- 1) !== closerIndent)
    return undefined

  const checkSpaces = ! contentIndent.includes('\t')
  let lineFrom = text.from + parts[1]!.length
  let aligned = true
  for (let index = 2; index < parts.length - 2; index += 2) {
    const line = parts[index]!
    if (line.startsWith(contentIndent)) {
      parts[index] = line.slice(contentIndent.length)
    }
    else {
      const leading = /^[\t ]*/u.exec(line)![0].length
      if (leading < line.length) {
        aligned = false
        if (checkSpaces)
          reportIndent?.(lineFrom, lineFrom + Math.max(leading, 1), contentIndent.length)
      }
    }
    lineFrom += line.length + parts[index + 1]!.length
  }
  return aligned ? { ... text, text: decodeHTML(parts.slice(2, - 2).join('')) } : undefined
}

function isPadding(source: string, node: ArchiveNode | undefined, from: number, to: number, indent: string) {
  return node?.type === 'text' && node.from === from && node.to === to && isNewlineAndIndent(source.slice(from, to), indent)
}

interface PreFrame {
  content: string
  contentCloser: string
  codeOpener: string
  preCloser: string
}

function normalizeFrame(source: string, pre: ArchiveElement, frame: PreFrame, reportIndent: ReportIndent | undefined) {
  const [first, second] = pre.children
  const code = first?.type === 'element' ? first : second?.type === 'element' ? second : undefined
  if (code?.tag !== 'code') {
    const text = dedentCode(source, pre, frame.content, frame.contentCloser, reportIndent)
    return text ? { ... pre, children: [text] } : undefined
  }

  if (code.closeTo === undefined || pre.closeFrom === undefined)
    return undefined
  const splitOpen = first !== code
  const splitClose = code.closeTo !== pre.closeFrom
  if (pre.children.length !== 1 + Number(splitOpen) + Number(splitClose)
    || (splitOpen ? ! isPadding(source, first, pre.openTo, code.openFrom, frame.codeOpener) : code.openFrom !== pre.openTo)
    || (splitClose && ! isPadding(source, pre.children.at(- 1), code.closeTo, pre.closeFrom, frame.preCloser))) {
    return undefined
  }
  const text = dedentCode(source, code, frame.content, frame.contentCloser, reportIndent)
  return text
    ? { ... pre, children: pre.children.map(child => child.type === 'text' ? { ... child, text: '' } : { ... child, children: [text] }) }
    : undefined
}

/** Remove the editor's structural padding while retaining the original source ranges. */
export function normalizePreLayout(source: string, pre: ArchiveElement, reportIndent: ReportIndent | undefined, indentation?: SourceIndentation): ArchiveElement {
  if (pre.closeFrom === undefined || pre.closeTo === undefined)
    return pre

  const code = pre.children.find((node): node is ArchiveElement => node.type === 'element' && node.tag === 'code')
  const container = code ?? pre
  const pending: Parameters<ReportIndent>[] = []
  if (indentation && container.closeFrom !== undefined) {
    const lineAt = indentation.lineIndexAt
    const indentAt = (line: number) => archiveIndentUnit.repeat(indentation.depthAt(line))
    const openLine = lineAt(pre.openFrom)
    const codeLine = lineAt(container.openFrom)
    const closeLine = lineAt(pre.closeFrom)
    const closingEnd = indentation.leadingClosingEnd(closeLine)
    const leading = /^[\t ]*/u.exec(source.slice(indentation.lines[openLine]!.from, pre.openFrom))![0]
    if (indentation.isOpeningLine(openLine) && indentation.isOpeningLine(codeLine) && leading === indentAt(openLine)
      && closingEnd !== undefined && closingEnd >= pre.closeTo
      && /^[\t ]*$/u.test(source.slice(closingEnd, indentation.lines[closeLine]!.to))) {
      const normalized = normalizeFrame(source, pre, {
        content: indentAt(codeLine + 1),
        contentCloser: indentAt(lineAt(container.closeFrom)),
        codeOpener: indentAt(codeLine),
        preCloser: indentAt(closeLine),
      }, reportIndent ? (... args) => pending.push(args) : undefined)
      if (normalized)
        return normalized
    }
  }

  // Existing archives can have independent, valid code indentation relative to their tag's authored margin.
  const legacyIndent = openingIndent(source, pre.openFrom)
  if (legacyIndent !== undefined) {
    let after = pre.closeTo
    while (isHorizontalSpace(source[after]))
      after ++
    if (after >= source.length || isLineBreak(source[after])) {
      const codeIndent = legacyIndent + archiveIndentUnit
      const splitOpen = !! code && pre.children[0] !== code
      const splitClose = !! code && code.closeTo !== pre.closeFrom
      const legacy = normalizeFrame(source, pre, {
        content: splitOpen ? codeIndent + archiveIndentUnit : codeIndent,
        contentCloser: splitOpen || splitClose ? codeIndent : legacyIndent,
        codeOpener: codeIndent,
        preCloser: legacyIndent,
      }, pending.length ? undefined : reportIndent)
      if (legacy)
        return legacy
    }
  }
  for (const args of pending)
    reportIndent?.(... args)
  return pre
}
