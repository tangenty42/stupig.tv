import type { ArchiveElement, ArchiveNode } from './core.ts'
import { decodeHTML } from 'entities'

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

function dedentCode(source: string, container: ArchiveElement, openerIndent: string, closerIndent: string, reportIndent: ReportIndent) {
  const [text] = container.children
  // The full raw span must be one text node. A comment or element in the span
  // keeps its existing projection instead of becoming visible code text.
  if (container.children.length !== 1 || text?.type !== 'text' || text.from !== container.openTo || text.to !== container.closeFrom)
    return undefined

  const parts = source.slice(text.from, text.to).split(/(\r\n|[\r\n])/u)
  if (parts.length < 5 || parts[0] !== '' || parts.at(- 1) !== closerIndent)
    return undefined

  const contentIndent = `${openerIndent}  `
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
          reportIndent(lineFrom, lineFrom + Math.max(leading, 1), contentIndent.length)
      }
    }
    lineFrom += line.length + parts[index + 1]!.length
  }
  return aligned ? { ... text, text: decodeHTML(parts.slice(2, - 2).join('')) } : undefined
}

function isPadding(source: string, node: ArchiveNode | undefined, from: number, to: number, indent: string) {
  return node?.type === 'text' && node.from === from && node.to === to && isNewlineAndIndent(source.slice(from, to), indent)
}

/** Remove the editor's structural padding while retaining the original source ranges. */
export function normalizePreLayout(source: string, pre: ArchiveElement, reportIndent: ReportIndent): ArchiveElement {
  const indent = openingIndent(source, pre.openFrom)
  if (indent === undefined || pre.closeFrom === undefined || pre.closeTo === undefined)
    return pre
  let after = pre.closeTo
  while (isHorizontalSpace(source[after]))
    after ++
  if (after < source.length && ! isLineBreak(source[after]))
    return pre

  const [first, second] = pre.children
  const code = first?.type === 'element' ? first : second?.type === 'element' ? second : undefined
  if (code?.tag !== 'code') {
    const text = dedentCode(source, pre, indent, indent, reportIndent)
    return text ? { ... pre, children: [text] } : pre
  }

  if (code.closeTo === undefined)
    return pre
  const splitOpen = first !== code
  const splitClose = code.closeTo !== pre.closeFrom
  const codeIndent = `${indent}  `
  if (pre.children.length !== 1 + Number(splitOpen) + Number(splitClose)
    || (splitOpen ? ! isPadding(source, first, pre.openTo, code.openFrom, codeIndent) : code.openFrom !== pre.openTo)
    || (splitClose && ! isPadding(source, pre.children.at(- 1), code.closeTo, pre.closeFrom, indent))) {
    return pre
  }
  const text = dedentCode(source, code, splitOpen ? codeIndent : indent, splitOpen || splitClose ? codeIndent : indent, reportIndent)
  return text
    ? { ... pre, children: pre.children.map(child => child.type === 'text' ? { ... child, text: '' } : { ... child, children: [text] }) }
    : pre
}
