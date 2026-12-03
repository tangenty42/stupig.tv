import type { SyntaxNode, Tree } from '@lezer/common'
import type { ArchiveDiagnostic, ArchiveSourceEdit, SourceRange } from './core.ts'

export const literalTags = new Set(['code', 'pre', 'script', 'style', 'textarea'])

function horizontalSpace(char: string | undefined) {
  return char === ' ' || char === '\t'
}

function whitespaceBoundary(char: string | undefined) {
  return char === undefined || /[\t\n\f\r ]/u.test(char)
}

export function lintSourceFormat(source: string, bodyFrom: number, tree?: Tree, structureValid = false, headerLiterals: readonly SourceRange[] = []): ArchiveDiagnostic[] {
  const diagnostics: ArchiveDiagnostic[] = []
  const lines: SourceRange[] = []
  let start = 0
  for (const ending of source.matchAll(/\r\n|\n|\r/g)) {
    lines.push({ from: start, to: ending.index })
    start = ending.index + ending[0].length
  }
  lines.push({ from: start, to: source.length })

  function warn(from: number, to: number, message: string, fix?: ArchiveSourceEdit) {
    const diagnostic: ArchiveDiagnostic = { from, to, message, source: 'format', severity: 'warning' }
    if (fix)
      diagnostic.fix = [fix]
    diagnostics.push(diagnostic)
  }

  function lineIndexAt(pos: number) {
    let first = 0
    let last = lines.length
    while (first + 1 < last) {
      const middle = Math.floor((first + last) / 2)
      if (lines[middle]!.from <= pos)
        first = middle
      else
        last = middle
    }
    return first
  }

  const protectedRanges: SourceRange[] = [... headerLiterals]
  const preLayoutLines = new Set<number>()
  const indentation = new Int32Array(lines.length + 1)

  function indentLines(first: number, end: number) {
    if (first < end) {
      indentation[first]! ++
      indentation[end]! --
    }
  }

  function lintTagEdges(tag: string, open: SyntaxNode, close: SyntaxNode, closingLine: number) {
    const from = bodyFrom + open.to
    const to = bodyFrom + close.from
    let head = from
    while (head < to && horizontalSpace(source[head]))
      head ++
    if (head === to) {
      if (head > from) {
        const labelOrCaption = tag === 'a' || tag === 'link-card' || tag === 'image-card' || tag === 'iframe-card'
        warn(from, head, `<${tag}> 内有多余空白`, ! labelOrCaption ? { from, to: head, insert: '' } : undefined)
      }
      return
    }
    // The line-tail rule already covers spaces before the first newline.
    if (head > from && source[head] !== '\r' && source[head] !== '\n') {
      const fix = whitespaceBoundary(source[bodyFrom + open.from - 1]) ? { from, to: head, insert: '' } : undefined
      warn(from, head, `<${tag}> 后有多余空白`, fix)
    }

    let tail = to
    while (tail > from && horizontalSpace(source[tail - 1]))
      tail --
    if (tail < to && tail !== lines[closingLine]!.from) {
      const fix = whitespaceBoundary(source[bodyFrom + close.to]) ? { from: tail, to, insert: '' } : undefined
      warn(tail, to, `</${tag}> 前有多余空白`, fix)
    }
  }

  function firstOnLine(pos: number) {
    const index = lineIndexAt(pos)
    if (/^[\t ]*$/u.test(source.slice(lines[index]!.from, pos)))
      return index
  }

  function preCodeWrapper(node: SyntaxNode, open: SyntaxNode, close: SyntaxNode) {
    const elements = node.getChildren('Element')
    const code = elements[0]
    if (elements.length !== 1 || ! code)
      return undefined
    const codeOpen = code.getChild('OpenTag')
    const codeClose = code.getChild('CloseTag')
    const codeName = codeOpen?.getChild('TagName')
    if (! codeOpen?.getChild('EndTag') || ! codeClose?.getChild('EndTag') || ! codeName
      || source.slice(bodyFrom + codeName.from, bodyFrom + codeName.to).toLowerCase() !== 'code'
      || ! /^[\t \r\n]*$/u.test(source.slice(bodyFrom + open.to, bodyFrom + codeOpen.from))
      || ! /^[\t \r\n]*$/u.test(source.slice(bodyFrom + codeClose.to, bodyFrom + close.from))) {
      return undefined
    }
    return { start: codeOpen.from + bodyFrom, end: codeClose.from + bodyFrom, joined: codeOpen.from === open.to && codeClose.to === close.from }
  }

  function preClosingIndent(node: SyntaxNode, open: SyntaxNode, close: SyntaxNode) {
    const wrapper = preCodeWrapper(node, open, close)
    const closeFrom = close.from + bodyFrom
    const closingIndentFrom = wrapper?.joined ? wrapper.end : closeFrom
    // Whitespace around the outer code tags is layout. Code text stays protected.
    for (const pos of wrapper ? [wrapper.start, wrapper.end, closingIndentFrom] : [closeFrom]) {
      const line = firstOnLine(pos)
      if (line !== undefined)
        preLayoutLines.add(line)
    }
    return closingIndentFrom
  }

  let literalContent: SourceRange | undefined
  tree?.iterate({
    enter({ name, node, from: relativeFrom, to: relativeTo }) {
      const from = relativeFrom + bodyFrom
      const to = relativeTo + bodyFrom
      if (literalContent && literalContent.from <= from && to <= literalContent.to)
        return false
      if (name === 'Comment' || name === 'AttributeValue') {
        const delimiter = name === 'Comment' ? 4 : 1
        const closing = name === 'Comment' ? '-->' : source[from]!
        const contentEnd = source.slice(to - closing.length, to) === closing ? to - closing.length : to
        if (from + delimiter < contentEnd)
          protectedRanges.push({ from: from + delimiter, to: contentEnd })
        return false
      }
      if (name !== 'Element')
        return

      const open = node.getChild('OpenTag') ?? node.getChild('SelfClosingTag')
      const tagName = open?.getChild('TagName')
      if (! open || ! tagName)
        return
      const tag = source.slice(tagName.from + bodyFrom, tagName.to + bodyFrom).toLowerCase()
      const openTo = open.to + bodyFrom
      const openFirstLine = lineIndexAt(open.from + bodyFrom)
      const openLastLine = lineIndexAt(openTo - 1)
      if (openFirstLine < openLastLine) {
        const lastOpenLine = source.slice(lines[openLastLine]!.from, openTo).trim()
        indentLines(openFirstLine + 1, openLastLine + (lastOpenLine === '>' || lastOpenLine === '/>' ? 0 : 1))
      }

      const close = node.getChild('CloseTag')
      const closeFrom = (close?.from ?? node.to) + bodyFrom
      if (literalTags.has(tag) && openTo < closeFrom) {
        literalContent = { from: openTo, to: closeFrom }
        protectedRanges.push(literalContent)
      }
      if (! close?.getChild('EndTag'))
        return
      const closingLine = lineIndexAt(closeFrom)
      if (openLastLine < closingLine) {
        const closingIndentFrom = tag === 'pre' ? preClosingIndent(node, open, close) : closeFrom
        const hasContentBeforeClose = !! source.slice(lines[closingLine]!.from, closingIndentFrom).trim()
        indentLines(openLastLine + 1, closingLine + (hasContentBeforeClose ? 1 : 0))
      }
      if (! literalTags.has(tag))
        lintTagEdges(tag, open, close, closingLine)
    },
  })

  protectedRanges.sort((a, b) => a.from - b.from)
  let nextRange = 0
  function isProtected(pos: number) {
    while (nextRange < protectedRanges.length && protectedRanges[nextRange]!.to <= pos)
      nextRange ++
    const range = protectedRanges[nextRange]
    return range && range.from <= pos
  }

  let depth = 0
  for (const [index, { from, to }] of lines.entries()) {
    depth += indentation[index]!
    const line = source.slice(from, to)
    const leading = /^[ \t]*/u.exec(line)![0]
    if (from >= bodyFrom && line.length > leading.length && (preLayoutLines.has(index) || ! isProtected(from))) {
      const wrongIndent = structureValid ? leading !== ' '.repeat(depth * 2) : leading.length % 2 !== 0 || leading.includes('\t')
      if (wrongIndent) {
        const message = structureValid ? `本行应缩进 ${depth * 2} 个空格` : '缩进应使用每层两个空格'
        const fix = structureValid && ! preLayoutLines.has(index) ? { from, to: from + leading.length, insert: ' '.repeat(depth * 2) } : undefined
        warn(from, from + Math.max(leading.length, 1), message, fix)
      }
    }
    let tail = to
    while (tail > from && horizontalSpace(source[tail - 1]))
      tail --
    if (tail < to && ! isProtected(tail))
      warn(tail, to, '行尾有多余空白', { from: tail, to, insert: '' })
  }

  return diagnostics
}
