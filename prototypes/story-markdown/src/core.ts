import type { MarkdownModule, MarkdownSyntaxModule } from './syntax.ts'
import { asciiPunctuation, htmlDisablesMarkdown, htmlIsRawText, markdownLanguageFor, readHtmlOpaque, readHtmlTag, storyMarkdownModules } from './syntax.ts'

export type { MarkdownModule, MarkdownSyntaxModule } from './syntax.ts'
export { storyMarkdownModules } from './syntax.ts'

export interface SourceRange { from: number, to: number }

export interface MarkdownDestination extends SourceRange {
  raw: string
  value: string
}

export type MarkdownNodeKind = 'paragraph' | 'heading' | 'text' | 'emphasis' | 'strong' | 'strike' | 'inlineCode' | 'codeBlock' | 'lineBreak' | 'blockquote' | 'list' | 'listItem' | 'thematicBreak' | 'link' | 'image' | 'html' | 'good' | 'carousel' | 'alert' | 'table' | 'tableHead' | 'tableRow' | 'tableCell' | 'custom'

export interface MarkdownNode extends SourceRange {
  kind: MarkdownNodeKind
  children?: MarkdownNode[]
  text?: string
  level?: number
  destination?: MarkdownDestination
  tag?: string
  language?: string
  ordered?: boolean
  start?: number
  header?: boolean
  alertType?: string
  titleNodes?: MarkdownNode[]
}

export interface MarkdownReference extends SourceRange {
  kind: 'link' | 'image'
  destination: MarkdownDestination
}

export interface MarkdownDocument {
  source: string
  nodes: MarkdownNode[]
  references: MarkdownReference[]
  unparsedPrivateBoundary?: boolean
}

type Tree = ReturnType<ReturnType<typeof markdownLanguageFor>['language']['parser']['parse']>
type SyntaxNode = Tree['topNode']

type ProjectNode = (syntax: SyntaxNode, source: string) => MarkdownNode

export interface MarkdownExtension {
  syntax: MarkdownSyntaxModule
  nodes?: Readonly<Record<string, ProjectNode>>
}

export interface MarkdownOptions {
  modules?: readonly MarkdownModule[]
  extensions?: readonly MarkdownExtension[]
}

const namedEntities: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: '\u00A0',
  copy: '©', reg: '®', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', hellip: '…',
}

const entityPattern = /&(#(?:x[\da-f]+|\d+)|[a-z\d]+);/gi
const markdownMarkup = new RegExp(String.raw`\\(${asciiPunctuation.source})|${entityPattern.source}`, 'gi')

function decodeEntity(whole: string, entity?: string) {
  if (! entity?.startsWith('#'))
    return entity && Object.hasOwn(namedEntities, entity) ? namedEntities[entity]! : whole
  const numeric = entity[1]?.toLowerCase() === 'x' ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1))
  return numeric > 0 && numeric <= 0x10FFFF && (numeric < 0xD800 || numeric > 0xDFFF) ? String.fromCodePoint(numeric) : '\uFFFD'
}

function decodeMarkup(text: string) {
  return text.replace(markdownMarkup, (whole, escaped: string | undefined, entity: string | undefined) => {
    if (escaped)
      return escaped
    return decodeEntity(whole, entity)
  })
}

function htmlHref(opening: string, start: number): MarkdownDestination | undefined {
  for (const attribute of opening.matchAll(/\s+([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/dg)) {
    if (attribute[1]?.toLowerCase() !== 'href')
      continue
    const range = attribute.indices?.slice(2).find(index => index !== undefined)
    if (range) {
      const raw = opening.slice(... range)
      return { from: start + range[0], to: start + range[1], raw, value: raw.replace(entityPattern, decodeEntity) }
    }
    return undefined
  }
}

const blocks: Record<string, MarkdownNodeKind> = {
  Paragraph: 'paragraph', Blockquote: 'blockquote', BulletList: 'list', OrderedList: 'list',
  ListItem: 'listItem', HorizontalRule: 'thematicBreak', Table: 'table', TableRow: 'tableRow', TableCell: 'tableCell',
  FencedCode: 'codeBlock', CodeBlock: 'codeBlock',
}
const inlineKinds: Record<string, MarkdownNodeKind> = {
  Emphasis: 'emphasis', StrongEmphasis: 'strong', Strikethrough: 'strike',
  Link: 'link', Image: 'image', HtmlWrapper: 'html', Good: 'good', Carousel: 'carousel',
}
const blockHtml = new Set(['center', 'details', 'div', 'hr', 'li', 'ol', 'p', 'summary', 'ul'])
const markerNames = new Set(['EmphasisMark', 'StrikethroughMark', 'QuoteMark', 'ListMark', 'HeaderMark', 'LinkMark', 'WrapperMark', 'TableDelimiter'])
const markdownLiteralNodes = new Set(['CodeBlock', 'FencedCode', 'InlineCode', 'Escape', 'URL', 'LinkTitle'])
const htmlOpaqueNodes = new Set(['Comment', 'CommentBlock', 'ProcessingInstructionBlock'])
const privateMarkupCandidate = /<\/?good(?![\w:-])/i
const privateOpening = /^<good\s*>$/i
const privateClosing = /^<\/good\s*>$/i

export function hasPrivateMarkupCandidate(source: string): boolean {
  return privateMarkupCandidate.test(source)
}

function isQuotedHtmlAttribute(source: string, marker: SyntaxNode, index: number) {
  const tag = readHtmlTag(source, marker.from)
  if (! tag || tag.closing || tag.end !== marker.to || index <= marker.from)
    return false
  for (const value of source.slice(marker.from, marker.to).matchAll(/"[^"]*"|'[^']*'/g)) {
    const from = marker.from + value.index
    if (from < index && index < from + value[0].length - 1)
      return true
  }
  return false
}

function hasHtmlMarkupAncestor(source: string, node: SyntaxNode) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.name !== 'HtmlWrapper')
      continue
    const tag = readHtmlTag(source, parent.from)
    if (tag && htmlDisablesMarkdown(tag.name))
      return true
  }
  return false
}

function literalBoundary(source: string, node: SyntaxNode, index: number): boolean | undefined {
  if (node.name === 'WrapperMark' || node.name === 'HTMLTag')
    return isQuotedHtmlAttribute(source, node, index)
  if (htmlOpaqueNodes.has(node.name)) {
    const end = readHtmlOpaque(source, node.from)
    return typeof end === 'number' && end <= node.to && index < end
  }
  if (markdownLiteralNodes.has(node.name))
    return ! hasHtmlMarkupAncestor(source, node)
  if (node.name !== 'HtmlWrapper')
    return
  const tag = readHtmlTag(source, node.from)
  if (tag && htmlIsRawText(tag.name)) {
    const [opening, closing] = node.getChildren('WrapperMark')
    const closingTag = closing && readHtmlTag(source, closing.from)
    return ! tag.selfClosing && opening?.from === node.from && opening.to === tag.end && opening.to <= index
      && !! closing && index < closing.from && closing.to === node.to
      && !! closingTag?.closing && closingTag.name === tag.name && closingTag.end === closing.to
  }
}

function unparsedHtmlScopeTags(source: string, tree: Tree) {
  const tags: NonNullable<ReturnType<typeof readHtmlTag>>[] = []
  const angleLink = /<(?:[a-z][\da-z+.-]{1,31}:[^\s<>]*|[\w.!#$%&'*+/=?^`{|}~-]+@[\da-z.-]+)>/iy
  for (const { index, 1: name } of source.matchAll(/<(?:\/?([a-z][\w:-]*)|!--|!\[CDATA\[|\?)/gi)) {
    if (! name && readHtmlOpaque(source, index) === undefined)
      continue
    const tag = name ? readHtmlTag(source, index) : undefined
    // Ordinary well-formed HTML tags do not change Markdown literal rules.
    if (tag && ! htmlDisablesMarkdown(tag.name))
      continue
    if (name && ! tag) {
      angleLink.lastIndex = index
      if (angleLink.test(source))
        continue
    }
    const owned = tree.resolveInner(index, 1)
    if (tag && owned.from === index && owned.to === tag.end && (owned.name === 'HTMLTag' || owned.name === 'WrapperMark')) {
      if (owned.name === 'HTMLTag' && ! tag.selfClosing)
        tags.push(tag)
      continue
    }

    // Incomplete HTML can leave no tag or opaque node. Only a confirmed
    // literal can make such an opener harmless before a privacy candidate.
    let literal: boolean | undefined
    for (let node: SyntaxNode | null = owned; node && literal === undefined; node = node.parent)
      literal = literalBoundary(source, node, index)
    if (! literal)
      return { tags, unresolvedFrom: index }
  }
  return { tags, unresolvedFrom: Number.POSITIVE_INFINITY }
}

function linkScope(tree: Tree, index: number) {
  const scopes: number[] = []
  for (let node: SyntaxNode | null = tree.resolveInner(index, 1); node; node = node.parent) {
    if (node.name === 'URL' || node.name === 'LinkTitle')
      return null
    if (node.name === 'Link' || node.name === 'Image')
      scopes.push(node.from, node.to)
  }
  return scopes.join(',')
}

function hasUnscopedHtmlInPrivateContent(tree: Tree) {
  let depth = 0
  let unscoped = false
  tree.iterate({
    enter({ name }) {
      if (unscoped)
        return false
      if (name === 'Good')
        depth ++
      else if (depth && name === 'HTMLTag')
        unscoped = true
    },
    leave({ name }) {
      if (name === 'Good')
        depth --
    },
  })
  return unscoped
}

function hasUnparsedPrivateBoundary(source: string, tree: Tree, nodes: readonly MarkdownNode[], checkLinkScopes?: (source: string) => Tree) {
  if (! hasPrivateMarkupCandidate(source))
    return false
  if (tree.length !== source.length)
    return true

  const projected = new Map<number, number>()
  function collectPrivate(children: readonly MarkdownNode[]) {
    for (const node of children) {
      if (node.kind === 'good')
        projected.set(node.from, node.to)
      if (node.children)
        collectPrivate(node.children)
      if (node.titleNodes)
        collectPrivate(node.titleNodes)
    }
  }
  collectPrivate(nodes)

  const verified = new Map<number, number>()
  const { tags: unparsedTags, unresolvedFrom } = unparsedHtmlScopeTags(source, tree)
  const unparsedScopes: string[] = []
  let nextTag = 0
  for (const { index } of source.matchAll(new RegExp(privateMarkupCandidate, 'gi'))) {
    // A block break can split HTML into separate Markdown nodes. Apparent
    // Markdown code within that unresolved HTML is not a trusted literal.
    if (index >= unresolvedFrom)
      return true
    while (nextTag < unparsedTags.length && unparsedTags[nextTag]!.end <= index) {
      const tag = unparsedTags[nextTag]!
      nextTag ++
      if (! tag.closing)
        unparsedScopes.push(tag.name)
      else if (unparsedScopes.at(- 1) === tag.name)
        unparsedScopes.pop()
    }
    if (unparsedScopes.length)
      return true

    let accounted = false
    for (let node: SyntaxNode | null = tree.resolveInner(index, 1); node; node = node.parent) {
      const good = node.name === 'WrapperMark' && node.parent?.name === 'Good' ? node.parent : null
      if (good) {
        const [opening, closing] = good.getChildren('WrapperMark')
        if (index !== node.from || ! opening || ! closing || projected.get(good.from) !== good.to
          || opening.from !== good.from || opening.to > closing.from || closing.to !== good.to
          || ! privateOpening.test(source.slice(opening.from, opening.to))
          || ! privateClosing.test(source.slice(closing.from, closing.to))) {
          return true
        }
        verified.set(opening.from, closing.from)
        accounted = true
        break
      }
      const literal = literalBoundary(source, node, index)
      if (literal !== undefined) {
        accounted = literal
        break
      }
    }
    if (! accounted)
      return true
  }

  if (projected.size !== verified.size || (verified.size && hasUnscopedHtmlInPrivateContent(tree)))
    return true

  // A claimed container can hide an otherwise complete direct link. Parse
  // without container rules to confirm neither delimiter falls in its target,
  // title, or a label scope that fails to enclose the whole private range.
  if (verified.size && checkLinkScopes && source.includes('](')) {
    const withoutContainers = checkLinkScopes(source)
    for (const [opening, closing] of verified) {
      const openScope = linkScope(withoutContainers, opening)
      if (openScope === null || openScope !== linkScope(withoutContainers, closing))
        return true
    }
  }
  return false
}

function projectDocument(source: string, tree: Tree, modules: readonly MarkdownModule[], projectors: ReadonlyMap<string, ProjectNode>, checkLinkScopes?: (source: string) => Tree): MarkdownDocument {
  const references: MarkdownReference[] = []
  const alerts = modules.includes('alerts')

  function text(from: number, to: number, value?: string): MarkdownNode {
    return { kind: 'text', from, to, text: value ?? source.slice(from, to).replace(/\r?\n[ \t]*/g, ' ') }
  }

  function inline(parent: SyntaxNode, from = parent.from, to = parent.to) {
    const nodes: MarkdownNode[] = []
    let cursor = from
    for (let child = parent.firstChild; child; child = child.nextSibling) {
      if (child.to <= from || child.from >= to)
        continue
      if (child.from > cursor)
        nodes.push(text(cursor, child.from))
      if (! markerNames.has(child.name)) {
        const node = inlineNode(child)
        if (node)
          nodes.push(node)
      }
      cursor = Math.max(cursor, child.to)
    }
    if (cursor < to)
      nodes.push(text(cursor, to))
    return nodes
  }

  function inlineNode(node: SyntaxNode): MarkdownNode | undefined {
    const { from, to } = node
    if (node.name === 'Entity' || node.name === 'Escape')
      return text(from, to, decodeMarkup(source.slice(from, to)))
    if (node.name === 'Comment')
      return undefined
    if (node.name === 'HardBreak')
      return { kind: 'lineBreak', from, to }
    if (node.name === 'InlineCode') {
      const marks = node.getChildren('CodeMark')
      const content = source.slice(marks[0]?.to ?? from, marks.at(- 1)?.from ?? to).replace(/\r?\n/g, ' ')
      return { kind: 'inlineCode', from, to, text: /^ .* $/s.test(content) && /\S/u.test(content) ? content.slice(1, - 1) : content }
    }
    const kind = inlineKinds[node.name]
    if (! kind)
      return projectors.get(node.name)?.(node, source) ?? text(from, to)
    if (kind === 'link' || kind === 'image') {
      const url = node.getChild('URL')
      if (! url)
        return text(from, to)
      const raw = source.slice(url.from, url.to)
      const destination = { from: url.from, to: url.to, raw, value: decodeMarkup(raw) }
      references.push({ kind, from, to, destination })
      const [opening, closing] = node.getChildren('LinkMark')
      return { kind, from, to, destination, children: inline(node, opening?.to ?? from, closing?.from ?? url.from) }
    }
    if (kind === 'html' || kind === 'good' || kind === 'carousel') {
      const tag = readHtmlTag(source, from)?.name
      const [opening, closing] = node.getChildren('WrapperMark')
      const start = opening?.to ?? from
      const end = closing?.from ?? start
      if (tag === 'a') {
        const destination = htmlHref(source.slice(from, start), from)
        if (destination) {
          references.push({ kind: 'link', from, to, destination })
          return { kind: 'link', from, to, tag, destination, children: inline(node, start, end) }
        }
      }
      return { kind, from, to, tag, children: inline(node, start, end) }
    }
    const first = node.firstChild
    const last = node.lastChild
    return { kind, from, to, children: inline(node, first?.to ?? from, last?.from ?? to) }
  }

  function paragraphs(children: MarkdownNode[], from: number, to: number): MarkdownNode[] {
    const nodes: MarkdownNode[] = []
    let run: MarkdownNode[] = []
    const flush = () => {
      if (run.length && run.some(child => child.kind !== 'text' || child.text?.trim()))
        nodes.push({ kind: 'paragraph', from: run[0]!.from, to: run.at(- 1)!.to, children: run })
      run = []
    }
    for (const child of children) {
      if (child.kind === 'image' || child.kind === 'carousel' || (child.kind === 'html' && blockHtml.has(child.tag ?? ''))) {
        flush()
        nodes.push(child)
      }
      else {
        run.push(child)
      }
    }
    if (! nodes.length)
      return [{ kind: 'paragraph', from, to, children }]
    flush()
    return nodes
  }

  function blockChildren(parent: SyntaxNode): MarkdownNode[] {
    const children: MarkdownNode[] = []
    for (let child = parent.firstChild; child; child = child.nextSibling) {
      if (! markerNames.has(child.name))
        children.push(... block(child))
    }
    return children
  }

  function block(node: SyntaxNode): MarkdownNode[] {
    const { from, to } = node
    if (/^(?:ATX|Setext)Heading[1-6]$/.test(node.name)) {
      const marks = node.getChildren('HeaderMark')
      const first = node.name.startsWith('ATX') ? marks[0]?.to ?? from : from
      const last = node.name.startsWith('Setext') || marks.length > 1 ? marks.at(- 1)?.from ?? to : to
      const start = first + (source.slice(first, last).match(/^\s*/u)?.[0].length ?? 0)
      const end = last - (source.slice(start, last).match(/\s*$/u)?.[0].length ?? 0)
      return [{ kind: 'heading', from, to, level: Number(node.name.at(- 1)), children: inline(node, start, end) }]
    }
    if (node.name === 'TableHeader') {
      const cells = node.getChildren('TableCell').map(cell => ({ kind: 'tableCell' as const, from: cell.from, to: cell.to, header: true, children: inline(cell) }))
      return [{ kind: 'tableHead', from, to, children: [{ kind: 'tableRow', from, to, children: cells }] }]
    }
    const kind = blocks[node.name]
    if (kind === 'paragraph')
      return paragraphs(inline(node), from, to)
    if (kind === 'codeBlock') {
      const info = node.getChild('CodeInfo')
      const language = info ? source.slice(info.from, info.to).trim().split(/\s/u)[0] || undefined : undefined
      return [{ kind, from, to, text: node.getChildren('CodeText').map(part => source.slice(part.from, part.to)).join('\n'), language }]
    }
    if (kind === 'blockquote' && alerts) {
      const marker = /^>[ \t]*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]([^\r\n]*)(?:\r?\n|$)/di.exec(source.slice(from, to))
      if (marker) {
        const start = from + marker[0].length
        const [titleStart, titleEnd] = marker.indices![2]!
        const paragraph = node.getChild('Paragraph')
        const title = marker[2]!
        const titleNodes = paragraph && title.trim()
          ? inline(paragraph, from + titleStart + title.length - title.trimStart().length, from + titleEnd - title.length + title.trimEnd().length)
          : undefined
        const children: MarkdownNode[] = []
        for (let child = node.firstChild; child; child = child.nextSibling) {
          if (child.to <= start || markerNames.has(child.name))
            continue
          if (child.name === 'Paragraph' && child.from < start)
            children.push(... paragraphs(inline(child, start), start, child.to))
          else
            children.push(... block(child))
        }
        return [{ kind: 'alert', from, to, alertType: marker[1]!.toLowerCase(), titleNodes, children }]
      }
    }
    if (kind === 'list') {
      const ordered = node.name === 'OrderedList'
      const start = ordered ? Number(/^\d+/.exec(source.slice(from, to))?.[0] ?? '1') : undefined
      return [{ kind, from, to, ordered, start, children: blockChildren(node) }]
    }
    if (kind === 'tableCell')
      return [{ kind, from, to, children: inline(node) }]
    if (kind === 'thematicBreak')
      return [{ kind, from, to }]
    if (kind)
      return [{ kind, from, to, children: blockChildren(node) }]
    if (node.name === 'CommentBlock')
      return []
    const custom = projectors.get(node.name)?.(node, source)
    return [custom ?? { kind: 'paragraph', from, to, children: [text(from, to)] }]
  }

  const nodes = blockChildren(tree.topNode)
  return { source, nodes, references, unparsedPrivateBoundary: hasUnparsedPrivateBoundary(source, tree, nodes, checkLinkScopes) }
}

export function createMarkdown({ modules = storyMarkdownModules, extensions = [] }: MarkdownOptions = {}) {
  const syntax = extensions.map(extension => extension.syntax)
  const language = markdownLanguageFor(modules, syntax)
  const projectors = new Map(extensions.flatMap(extension => Object.entries(extension.nodes ?? {})))
  let linkScopeParser: typeof language.language.parser | undefined
  const checkLinkScopes = modules.includes('directLinks') && modules.includes('storyContainers')
    ? (source: string) => {
        linkScopeParser ??= markdownLanguageFor(modules.filter(module => module !== 'storyContainers'), syntax).language.parser
        return linkScopeParser.parse(source)
      }
    : undefined
  const project = (source: string, tree: Tree) => projectDocument(source, tree, modules, projectors, checkLinkScopes)
  return { language, project, parse: (source: string) => project(source, language.language.parser.parse(source)) }
}
