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
// Only these wrappers inherit block placement from their contents. A card
// occupies one inline position even when its caption contains several blocks.
export const archiveFlowWrappers: ReadonlySet<string> = new Set(['a', 'carousel', 'good'])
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

  function isStructuralContainer(tag: string) {
    return !! tags[tag]?.children?.length
  }

  function nestedWrapper(pair: TagPair) {
    if (isStructuralContainer(pair.tag) || (literalTags.has(pair.tag) && pair.tag !== 'pre'))
      return undefined
    const children = pair.element.getChildren('Element')
    const child = children.length === 1 ? readPair(children[0]!) : undefined
    if (! child || (pair.tag === 'pre' && child.tag !== 'code'))
      return undefined
    const head = slice(pair.open.to, child.open.from)
    const tail = slice(child.close.to, pair.close.from)
    // Keep authored table and list boundary lines, including already joined edges.
    const structuralBreak = (isStructuralContainer(pair.tag) || isStructuralContainer(child.tag))
      && (lineBreak.test(head) || lineBreak.test(tail))
    if (! structuralBreak && layoutPadding.test(head) && layoutPadding.test(tail))
      return child
  }

  function wrapperGroup(first: TagPair) {
    const group = [first]
    for (let child = nestedWrapper(first); child; child = nestedWrapper(child))
      group.push(child)
    return group
  }

  function intrinsicBlock(element: SyntaxNode): boolean {
    const name = tagName(element.getChild('OpenTag') ?? element.getChild('SelfClosingTag'))
    return !! name && ((Object.hasOwn(tags, name) && tags[name]?.block === true)
      || (archiveFlowWrappers.has(name) && element.getChildren('Element').some(intrinsicBlock)))
  }

  function canChangeEdges(pair: TagPair) {
    return ! dynamicWrappers.has(pair.tag) || pair.element.getChildren('Element').some(intrinsicBlock)
      || (pair.tag === 'good' && insideParagraph(pair.element))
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

  function contentLayout(group: readonly TagPair[]) {
    const inner = group.at(- 1)!
    let first = inner.open.to
    let last = inner.close.from
    while (first < last && layoutSpace.test(source[bodyFrom + first]!))
      first ++
    while (last > first && layoutSpace.test(source[bodyFrom + last - 1]!))
      last --
    const head = slice(inner.open.to, first)
    const tail = slice(last, inner.close.from)
    // At most one break on either side of code serves as structural padding.
    const literal = group.some(pair => literalTags.has(pair.tag))
    const pre = group.find(pair => pair.tag === 'pre')
    const rawPre = pre && ! normalizedPre?.has(bodyFrom + pre.open.from) ? pre : undefined
    const headOnOwnLine = lineBreak.test(head)
    const tailOnOwnLine = lineBreak.test(tail)
    const expandedStructure = (headOnOwnLine || tailOnOwnLine) && (isStructuralContainer(inner.tag)
      || inner.element.getChildren('Element').some(child => isStructuralContainer(tagName(child.getChild('OpenTag')) ?? '')))
    const multiline = lineBreak.test(slice(first, last))
      || expandedStructure
      || (rawPre ? headOnOwnLine || tailOnOwnLine : literal && (headOnOwnLine !== tailOnOwnLine || lineBreak.test(head.replace(lineBreak, '')) || lineBreak.test(tail.replace(lineBreak, ''))))
    return { first, last, literal, pre, rawPre, headOnOwnLine, tailOnOwnLine, multiline }
  }

  function hasMultilineTag(group: readonly TagPair[]) {
    return group.some(pair => lineBreak.test(slice(pair.open.from, pair.open.to)) || lineBreak.test(slice(pair.close.from, pair.close.to)))
  }

  function lintChildLayout(pair: TagPair, canFix: boolean) {
    const children = pair.element.getChildren('Element')
    if (! children.length)
      return

    let separate = true
    if (pair.tag === 'tr' && children.length === 1) {
      const cell = readPair(children[0]!)
      if (! cell)
        return
      const group = wrapperGroup(cell)
      // Attribute line breaks are checked by tag syntax lint.
      if (hasMultilineTag([pair, ... group]))
        return
      const inner = group.at(- 1)!
      const layout = contentLayout(group)
      const keepsContentBreaks = layout.first === layout.last || (layout.literal && ! layout.pre)
      separate = layout.multiline
        || (isStructuralContainer(inner.tag) && inner.element.getChildren('Element').length > 0)
        || (keepsContentBreaks && (layout.headOnOwnLine || layout.tailOnOwnLine))
    }

    const first = children[0]!.from
    const last = children.at(- 1)!.to
    const head = slice(pair.open.to, first)
    const tail = slice(last, pair.close.from)
    // Keep comments and entities in their existing order. Only join a row
    // across plain whitespace when there is nothing else on its edges.
    if (! separate && (! layoutPadding.test(head) || ! layoutPadding.test(tail)))
      return
    const wrongHead = lineBreak.test(head) !== separate
    const wrongTail = lineBreak.test(tail) !== separate
    if (! wrongHead && ! wrongTail)
      return

    // Leave outer boundaries alone. An ancestor can share the tag line, and
    // changing a gap outside a list or table can affect its carousel spacing.
    const fixes: ArchiveSourceEdit[] = []
    if (canFix) {
      const indent = indentAt(pair.open.from)
      const trailingPadding = /[\t\f ]*$/u
      if (wrongHead) {
        const from = separate ? first - trailingPadding.exec(head)![0].length : pair.open.to
        fixes.push(edit(from, first, separate ? newline + indent + archiveIndentUnit : ''))
      }
      if (wrongTail) {
        const from = separate ? pair.close.from - trailingPadding.exec(tail)![0].length : last
        fixes.push(edit(from, pair.close.from, separate ? newline + indent : ''))
      }
    }

    const affected = wrongHead ? pair.open : pair.close
    const content = pair.tag === 'tr' ? '单元格' : pair.tag === 'ul' || pair.tag === 'ol' ? '列表项' : '直属子项'
    diagnostics.push({
      from: bodyFrom + affected.from,
      to: bodyFrom + affected.to,
      code: separate ? 'W22' : 'W23',
      message: `<${pair.tag}> 的首尾标签须与${content}${separate ? '分行' : '同行'}`,
      severity: 'warning',
      source: 'format',
      preserveLayout: true,
      fix: fixes.length ? fixes : undefined,
    })
  }

  function lintGroup(group: readonly TagPair[], canFix: boolean) {
    const outer = group[0]!
    const inner = group.at(- 1)!
    const { first, last, literal, pre, rawPre, headOnOwnLine, tailOnOwnLine, multiline } = contentLayout(group)
    if (first === last)
      return

    const fixes: ArchiveSourceEdit[] = []
    const contentTag = pre ?? inner
    let wrongHead: TagPair | undefined
    let wrongTail: TagPair | undefined

    if (multiline) {
      const ownHead = outerLineIsClear(outer, true)
      const ownTail = outerLineIsClear(outer, false)
      wrongHead = ! ownHead ? outer : ! headOnOwnLine ? contentTag : undefined
      wrongTail = ! ownTail ? outer : ! tailOnOwnLine ? contentTag : undefined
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
    else if (! hasMultilineTag(group)) {
      const preEdits = canFix && literal ? compactPre(group) : undefined
      if (preEdits)
        fixes.push(... preEdits)
      // For inline wrappers, the old newline can be the only visible word separator.
      const separator = intrinsicBlock(outer.element) ? '' : ' '
      function compact(from: number, to: number, allowed: boolean) {
        if (! lineBreak.test(slice(from, to)))
          return false
        if (allowed)
          fixes.push(edit(from, to, separator))
        return true
      }
      if (compact(inner.open.to, first, canFix && ! literal))
        wrongHead = contentTag
      if (compact(last, inner.close.from, canFix && ! literal))
        wrongTail = contentTag
      // A single-line inline code span can keep its exact contents while its
      // outer wrapping tags are joined.
      const canJoin = canFix && (! literal || !! preEdits || (! pre && ! headOnOwnLine && ! tailOnOwnLine))
      for (let index = 1; index < group.length; index ++) {
        const child = group[index]!
        const parent = group[index - 1]!
        if (compact(parent.open.to, child.open.from, canJoin))
          wrongHead ??= parent
        if (compact(child.close.to, parent.close.from, canJoin))
          wrongTail ??= parent
      }
    }

    const target = wrongHead ?? wrongTail ?? pre
    if (target && (wrongHead || wrongTail || fixes.length)) {
      const affected = wrongHead ? target.open : target.close
      const onlyIndent = ! wrongHead && ! wrongTail
      diagnostics.push({
        from: bodyFrom + affected.from,
        to: bodyFrom + affected.to,
        code: onlyIndent ? 'W21' : multiline ? 'W22' : 'W23',
        message: onlyIndent
          ? '<pre> 的代码缩进须与首尾标签对齐'
          : `<${target.tag}> 的${multiline ? '多行内容须与首尾标签分行' : '单行内容须与首尾标签同行'}`,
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
    const group = wrapperGroup(first)
    const inner = group.at(- 1)!
    const safe = canFix && group.every(canChangeEdges)
    if (isStructuralContainer(inner.tag))
      lintChildLayout(inner, safe)
    else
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
