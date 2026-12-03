import type { SyntaxNode, Tree } from '@lezer/common'
import type { ArchiveDiagnostic, ArchiveElement, ArchiveSourceEdit, ArchiveTagSpec } from './core.ts'
import { decodeHTML } from 'entities'
import { literalTags } from './source-format.ts'
import { archiveIndentUnit } from './source-indent.ts'

const layoutSpace = /[\t\n\f\r ]/u
const inlinePadding = /^[\t\f ]*$/u
const layoutPadding = /^[\t\n\f\r ]*$/u
const lineBreak = /\r\n|\r|\n/u
const dynamicWrappers = new Set(['carousel', 'good'])
export const archiveFlowWrappers: ReadonlySet<string> = new Set(['a', 'carousel', 'file-card', 'good', 'iframe-card', 'image-card', 'link-card', 'story-card'])
const textNodes = new Set(['Text', 'EntityReference', 'CharacterReference', 'InvalidEntity'])

interface TagPair {
  element: SyntaxNode
  open: SyntaxNode
  close: SyntaxNode
  tag: string
}

export function lintTagLayout(source: string, tree: Tree, bodyFrom: number, tags: Readonly<Record<string, ArchiveTagSpec>>, normalizedPre?: ReadonlyMap<number, ArchiveElement>): ArchiveDiagnostic[] {
  const diagnostics: (ArchiveDiagnostic & { preserveLayout: true })[] = []
  const newline = lineBreak.exec(source)?.[0] ?? '\n'
  const slice = (from: number, to: number) => source.slice(bodyFrom + from, bodyFrom + to)

  function tagName(tag: SyntaxNode | null) {
    const name = tag?.getChild('TagName')
    return name && slice(name.from, name.to).toLowerCase()
  }

  function readPair(element: SyntaxNode): TagPair | undefined {
    const open = element.getChild('OpenTag')
    const close = element.getChild('CloseTag')
    const tag = tagName(open)
    if (tag && open?.getChild('EndTag') && close?.getChild('EndTag') && tag === tagName(close))
      return { element, open, close, tag }
  }

  function nestedWrapper(pair: TagPair) {
    if (literalTags.has(pair.tag) && pair.tag !== 'pre')
      return undefined
    const children = pair.element.getChildren('Element')
    const child = children.length === 1 ? readPair(children[0]!) : undefined
    if (child && (pair.tag !== 'pre' || child.tag === 'code')
      && layoutPadding.test(slice(pair.open.to, child.open.from))
      && layoutPadding.test(slice(child.close.to, pair.close.from))) {
      return child
    }
  }

  function intrinsicBlock(element: SyntaxNode): boolean {
    const name = tagName(element.getChild('OpenTag') ?? element.getChild('SelfClosingTag'))
    return !! name && ((Object.hasOwn(tags, name) && tags[name]?.block === true)
      || (archiveFlowWrappers.has(name) && element.getChildren('Element').some(intrinsicBlock)))
  }

  function canChangeEdges(pair: TagPair) {
    const keepsPlacement = ! dynamicWrappers.has(pair.tag) || pair.element.getChildren('Element').some(intrinsicBlock)
      || (pair.tag === 'good' && insideParagraph(pair.element))
    return keepsPlacement && ! pair.open.getChildren('Attribute').some((attribute) => {
      const name = attribute.getChild('AttributeName')
      return name && slice(name.from, name.to).toLowerCase() === 'class'
    })
  }

  function insideParagraph(element: SyntaxNode) {
    for (let parent = element.parent; parent?.name === 'Element'; parent = parent.parent) {
      if (tagName(parent.getChild('OpenTag')) === 'p')
        return true
    }
    return false
  }

  function outerLineIsClear(pair: TagPair, before: boolean) {
    let at = before ? pair.open.from : pair.close.to
    for (let ancestor = pair.element.parent; ancestor?.name === 'Element'; ancestor = ancestor.parent) {
      const edge = ancestor.getChild(before ? 'OpenTag' : 'CloseTag')
      if (! edge || ! (before ? inlinePadding.test(slice(edge.to, at)) : inlinePadding.test(slice(at, edge.from))))
        break
      at = before ? edge.from : edge.to
    }
    return lineIsClear(at, before)
  }

  function lineIsClear(at: number, before: boolean) {
    const step = before ? - 1 : 1
    let pos = bodyFrom + at - Number(before)
    while (pos >= bodyFrom && pos < source.length && /[\t\f ]/u.test(source[pos]!))
      pos += step
    return pos < bodyFrom || pos >= source.length || lineBreak.test(source[pos]!)
  }

  function edit(from: number, to: number, insert: string): ArchiveSourceEdit {
    return { from: bodyFrom + from, to: bodyFrom + to, insert }
  }

  function indentAt(at: number) {
    const start = bodyFrom + at
    const lineStart = Math.max(source.lastIndexOf('\n', start - 1), source.lastIndexOf('\r', start - 1)) + 1
    return /^[\t ]*/u.exec(source.slice(lineStart, start))![0]
  }

  function moveOffNeighbor(pair: TagPair, before: boolean, indent: string) {
    const at = before ? pair.open.from : pair.close.to
    const absolute = bodyFrom + at
    const line = before
      ? source.slice(Math.max(source.lastIndexOf('\n', absolute - 1), source.lastIndexOf('\r', absolute - 1)) + 1, absolute)
      : source.slice(absolute).split(lineBreak, 1)[0]!
    const gap = (before ? /[\t ]*$/u : /^[\t ]*/u).exec(line)![0].length
    const onlyComments = /^[\t ]*(?:<!--(?:(?!-->)[^\r\n])*-->[\t ]*)+$/u.test(line)
    if (gap || onlyComments)
      return edit(before ? at - gap : at, before ? at : at + gap, newline + indent)
  }

  function compactPre(group: readonly TagPair[]) {
    const pre = group.find(pair => pair.tag === 'pre')
    const projected = pre && normalizedPre?.get(bodyFrom + pre.open.from)
    if (! projected)
      return undefined
    const inner = group.at(- 1)!
    const code = inner.tag === 'code' ? projected.children.find(node => node.type === 'element' && node.openFrom === bodyFrom + inner.open.from) : projected
    const text = code?.type === 'element' && code.children[0]
    const line = /^(\r\n|\r|\n)([^\r\n]*)(?:\r\n|\r|\n)[\t ]*$/u.exec(slice(inner.open.to, inner.close.from))
    if (! line || ! text || text.type !== 'text')
      return undefined
    const ending = line[1]!
    const raw = line[2]!
    // Projection confirms how much of the original line was HTML indentation.
    const indent = decodeHTML(raw).length - text.text.length
    if (indent < 0 || ! /^[\t ]*$/u.test(raw.slice(0, indent)) || decodeHTML(raw.slice(indent)) !== text.text)
      return undefined
    const start = inner.open.to + ending.length
    return [edit(inner.open.to, start + indent, ''), edit(start + raw.length, inner.close.from, '')]
  }

  function expandPre(pre: TagPair, inner: TagPair) {
    if (! outerLineIsClear(pre, true) || ! outerLineIsClear(pre, false)
      || (pre !== inner && (pre.open.to !== inner.open.from || inner.close.to !== pre.close.from))) {
      return []
    }
    for (let child = inner.open.nextSibling; child && child.from < inner.close.from; child = child.nextSibling) {
      if (! textNodes.has(child.name))
        return []
    }

    const raw = slice(inner.open.to, inner.close.from)
    const indent = indentAt(pre.open.from)
    const codeIndent = indent + archiveIndentUnit
    const ending = lineBreak.exec(raw)?.[0] ?? newline
    // In an unnormalized block, every original newline and space is literal.
    // Add enough structural padding for the parser to project those same bytes.
    const edits = [edit(inner.open.to, inner.open.to, ending + (lineBreak.test(raw[0]!) ? '' : codeIndent))]
    for (const match of raw.matchAll(/\r\n|\r|\n/gu)) {
      const next = match.index + match[0].length
      if (next < raw.length && ! lineBreak.test(raw[next]!)) {
        const at = inner.open.to + next
        edits.push(edit(at, at, codeIndent))
      }
    }
    edits.push(edit(inner.close.from, inner.close.from, ending + indent))
    return edits
  }

  function lintGroup(group: readonly TagPair[], canFix: boolean) {
    const outer = group[0]!
    const inner = group.at(- 1)!
    let first = inner.open.to
    let last = inner.close.from
    while (first < last && layoutSpace.test(source[bodyFrom + first]!))
      first ++
    while (last > first && layoutSpace.test(source[bodyFrom + last - 1]!))
      last --
    if (first === last)
      return

    const head = slice(inner.open.to, first)
    const tail = slice(last, inner.close.from)
    const fixes: ArchiveSourceEdit[] = []
    // At most one break on either side of code serves as structural padding.
    const literal = group.some(pair => literalTags.has(pair.tag))
    const pre = group.find(pair => pair.tag === 'pre')
    const rawPre = pre && ! normalizedPre?.has(bodyFrom + pre.open.from) ? pre : undefined
    const headOnOwnLine = lineBreak.test(head)
    const tailOnOwnLine = lineBreak.test(tail)
    const multiline = lineBreak.test(slice(first, last))
      || (rawPre ? headOnOwnLine || tailOnOwnLine : literal && (headOnOwnLine !== tailOnOwnLine || lineBreak.test(head.replace(lineBreak, '')) || lineBreak.test(tail.replace(lineBreak, ''))))
    let wrongHead = false
    let wrongTail = false

    if (multiline) {
      const ownHead = outerLineIsClear(outer, true)
      const ownTail = outerLineIsClear(outer, false)
      wrongHead = ! ownHead || ! headOnOwnLine
      wrongTail = ! ownTail || ! tailOnOwnLine
      if (canFix && rawPre && ownHead && ownTail) {
        fixes.push(... expandPre(rawPre, inner))
      }
      else if (canFix && ! literal) {
        const indent = indentAt(inner.open.from)
        const headSeparator = ownHead ? undefined : moveOffNeighbor(outer, true, indentAt(outer.open.from))
        const tailSeparator = ownTail ? undefined : moveOffNeighbor(outer, false, indentAt(outer.close.to))
        if ((ownHead || headSeparator) && (ownTail || tailSeparator)) {
          if (headSeparator)
            fixes.push(headSeparator)
          if (! headOnOwnLine)
            fixes.push(edit(inner.open.to, first, newline + indent + archiveIndentUnit))
          if (! tailOnOwnLine)
            fixes.push(edit(last, inner.close.from, newline + indent))
          if (tailSeparator)
            fixes.push(tailSeparator)
        }
      }
    }
    else {
      const preEdits = canFix && literal ? compactPre(group) : undefined
      if (preEdits)
        fixes.push(... preEdits)
      // For inline wrappers, the old newline can be the only visible word separator.
      const separator = ! literal && ! intrinsicBlock(outer.element) ? ' ' : ''
      function compact(from: number, to: number, allowed: boolean) {
        if (! lineBreak.test(slice(from, to)))
          return false
        if (allowed)
          fixes.push(edit(from, to, separator))
        return true
      }
      wrongHead = compact(inner.open.to, first, canFix && ! literal)
      wrongTail = compact(last, inner.close.from, canFix && ! literal)
      const canJoin = canFix && (! literal || !! preEdits)
      for (let index = 1; index < group.length; index ++) {
        const child = group[index]!
        const parent = group[index - 1]!
        wrongHead = compact(parent.open.to, child.open.from, canJoin) || wrongHead
        wrongTail = compact(child.close.to, parent.close.from, canJoin) || wrongTail
      }
    }

    if (wrongHead || wrongTail || fixes.length) {
      const affected = wrongHead ? outer.open : outer.close
      const onlyIndent = ! wrongHead && ! wrongTail
      diagnostics.push({
        from: bodyFrom + affected.from,
        to: bodyFrom + affected.to,
        code: onlyIndent ? 'W21' : multiline ? 'W22' : 'W23',
        message: onlyIndent
          ? '<pre> 的代码缩进须与首尾标签对齐'
          : `<${outer.tag}> 的${multiline ? '多行内容须与首尾标签分行' : '单行内容须与首尾标签同行'}`,
        severity: 'warning',
        source: 'format',
        preserveLayout: true,
        fix: fixes.length ? fixes : undefined,
      })
    }
  }

  function visit(element: SyntaxNode, canFix = true) {
    const first = readPair(element)
    if (! first)
      return
    const group = [first]
    let inner = first
    for (let child = nestedWrapper(inner); child; child = nestedWrapper(inner)) {
      group.push(child)
      inner = child
    }
    const safe = canFix && group.every(canChangeEdges)
    lintGroup(group, safe)
    if (! literalTags.has(inner.tag)) {
      for (const child of inner.element.getChildren('Element'))
        visit(child, safe)
    }
  }

  for (const child of tree.topNode.getChildren('Element'))
    visit(child)
  return diagnostics.sort((left, right) => left.from - right.from)
}
