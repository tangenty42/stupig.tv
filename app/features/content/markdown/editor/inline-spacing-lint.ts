import type { Diagnostic } from '@codemirror/lint'
import { fullwidth_punctuation } from '@shared/content-fullwidth-emphasis'
import { content_markdown_container_ranges, create_direct_content_markdown_parser } from '@shared/content-markdown-syntax'
import { parse_content_ref } from '@shared/content-reference'
import { archiveIframeUrl } from '../../../../../prototypes/story-html/src/urls'
import { match_emoji } from './emoji-boundaries.mjs'
import { create_inline_spacing_trial } from './inline-spacing-trial'
import { editor_markdown_lang } from './language'
import { raw_anchor_link_ranges } from './raw-anchor-link-ranges'

type SyntaxNode = ReturnType<typeof editor_markdown_lang.language.parser.parse>['topNode']

interface InlineFormat {
  from: number
  to: number
  format: string
  card?: boolean
  media?: boolean
  node?: SyntaxNode
}

const formats: Record<string, string> = {
  InlineCode: '行内代码',
  StrongEmphasis: '粗体',
  Emphasis: '斜体',
  Strikethrough: '删除线',
  Link: '链接',
  Autolink: '链接',
  Image: '图片卡片',
}

const emphasis_marks: Record<string, string> = {
  Emphasis: 'EmphasisMark',
  StrongEmphasis: 'EmphasisMark',
  Strikethrough: 'StrikethroughMark',
}
const escaped_text_nodes = new Set(['Entity', 'Escape'])

const horizontal_space = /[^\S\r\n\v\f\u2028\u2029]/u
const syntax_marks = new Set(['EmphasisMark', 'StrikethroughMark', 'QuoteMark', 'HTMLTag', 'HeaderMark', 'ListMark'])
const media_nodes = new Set(['Link', 'Autolink', 'Image'])
const link_parser = create_direct_content_markdown_parser()

export function inline_spacing_diagnostics(source: string): Diagnostic[] {
  const tree = editor_markdown_lang.language.parser.parse(source)
  const preserves_syntax = create_inline_spacing_trial(source, tree)
  const front_matter_end = tree.topNode.getChild('FrontMatter')?.to ?? 0
  function link_destination(node: SyntaxNode) {
    const [open, close, paren] = node.getChildren('LinkMark')
    if (! open || ! close || ! paren)
      return undefined
    const url = node.getChild('URL')
    if (! url)
      return ''
    const { ok, str } = link_parser.helpers.parseLinkDestination(source, url.from, url.to)
    return ok && ! /^iframe:/i.test(str) && link_parser.validateLink(link_parser.normalizeLink(str)) ? str : undefined
  }

  function card_format(node: SyntaxNode, destination: string) {
    const [open, close] = node.getChildren('LinkMark')
    if (open?.to !== close?.from)
      return undefined
    const reference = parse_content_ref(destination)
    return reference && (reference.kind === 'story' ? '档案卡片' : '附件卡片')
  }

  const spans: InlineFormat[] = []
  const containers = /<(?:good|carousel)[\s>]/i.test(source)
    ? content_markdown_container_ranges(source, {}, front_matter_end)
    : []
  const carousels = containers.filter(container => container.kind === 'carousel')
  const starts = new Map<number, InlineFormat[]>()
  const ends = new Map<number, InlineFormat[]>()
  const open_edges = new Set<number>()
  const close_edges = new Set<number>()
  for (const { kind, inline, from, to, open_from, close_to } of containers) {
    open_edges.add(from)
    close_edges.add(to)
    if (inline)
      spans.push({ from: open_from, to: close_to, format: kind === 'private' ? '机密标记' : '轮播', card: true, media: true })
  }
  for (const { from, to, inner_from, inner_to } of raw_anchor_link_ranges(source, tree)) {
    open_edges.add(inner_from)
    close_edges.add(inner_to)
    spans.push({ from, to, format: '链接', media: true })
  }

  function edge_node(edge: number, before: boolean) {
    for (let node: SyntaxNode | null = tree.resolveInner(edge, before ? 1 : - 1); node; node = node.parent) {
      if ((node.name === 'HTMLTag' || node.name === 'CarouselMark') && edge === (before ? node.from : node.to))
        return node
    }
    return undefined
  }

  const emoji_starts = new Set<number>()
  const emoji_ends = new Set<number>()
  for (const { 0: emoji, index } of match_emoji(source)) {
    emoji_starts.add(index)
    emoji_ends.add(index + emoji.length)
  }

  function boundary_kind(span: InlineFormat, before: boolean, outer: number) {
    const char = source[before ? outer - 1 : outer]
    if (! char || /\s/u.test(char) || (before ? open_edges : close_edges).has(outer))
      return 'structure'
    if (fullwidth_punctuation.test(char) || (before ? emoji_ends : emoji_starts).has(outer))
      return 'punctuation-or-emoji'
    const edge = before ? span.from : span.to
    const node = span.node ?? edge_node(edge, before)
    const parent = node?.parent
    const parent_edge = before ? parent?.from : parent?.to
    if (edge === parent_edge || outer === parent_edge)
      return 'structure'
    const neighbors = (before ? ends : starts).get(outer)
    if (neighbors) {
      const can_touch = neighbors.some(neighbor => (span.card && neighbor.card)
        || (span.media && neighbor.media && carousels.some(carousel =>
          carousel.from <= Math.min(span.from, neighbor.from) && Math.max(span.to, neighbor.to) <= carousel.to)))
      return can_touch ? 'media' : 'text'
    }
    const sibling = before ? node?.prevSibling : node?.nextSibling
    if (sibling && outer === (before ? sibling.to : sibling.from)) {
      if (syntax_marks.has(sibling.name))
        return 'structure'
      if (sibling.name === 'LinkMark' && (parent?.name === 'Link' || parent?.name === 'Image') && link_destination(parent) !== undefined)
        return 'structure'
    }
    // MultiMarkdown captions have their own surrounding brackets.
    if (parent?.name === 'TableCaption' && (before ? outer === parent.from + 1 : char === ']'))
      return 'structure'
    return 'text'
  }

  function decoded_edge_text(neighbor: SyntaxNode | null, inside: number, before: boolean) {
    const parts: string[] = []
    let edge = inside
    let node = neighbor
    while (node && escaped_text_nodes.has(node.name)) {
      const start = before ? node.from : node.to
      parts.push(source.slice(Math.min(edge, start), Math.max(edge, start)))
      parts.push(link_parser.utils.unescapeAll(source.slice(node.from, node.to)))
      edge = before ? node.to : node.from
      node = before ? node.nextSibling : node.prevSibling
    }
    if (! parts.length)
      return undefined
    const end = (before ? node?.from : node?.to) ?? edge
    parts.push(source.slice(Math.min(edge, end), Math.max(edge, end)))
    return (before ? parts : parts.reverse()).join('')
  }

  function emphasis_has_inner_separator(span: InlineFormat, before: boolean) {
    let node = span.node
    while (node) {
      const mark = before ? node.firstChild : node.lastChild
      if (! mark || mark.name !== emphasis_marks[node.name])
        return false
      const inside = before ? mark.to : mark.from
      const neighbor = before ? mark.nextSibling : mark.prevSibling
      // Nested emphasis can start right against the outer mark, as with ***…***.
      if (neighbor && emphasis_marks[neighbor.name] && inside === (before ? neighbor.from : neighbor.to)) {
        node = neighbor
        continue
      }
      const decoded = decoded_edge_text(neighbor, inside, before)
      if (decoded !== undefined) {
        const char = (before ? decoded[0] : decoded.at(- 1)) ?? ''
        return /\s/u.test(char) || fullwidth_punctuation.test(char)
          || Array.from(match_emoji(decoded)).some(({ 0: emoji, index }) => before ? index === 0 : index + emoji.length === decoded.length)
      }
      const char = source[before ? inside : inside - 1] ?? ''
      return /\s/u.test(char) || fullwidth_punctuation.test(char) || (before ? emoji_starts : emoji_ends).has(inside)
    }
    return false
  }

  // Resolve delimiter positions through the mixed tree so inline syntax
  // inside Markdown-capable HTML wrappers gets its original source range.
  for (const { index } of source.matchAll(/[`*_~[<!]/g)) {
    if (index < front_matter_end)
      continue
    for (let node: SyntaxNode | null = tree.resolveInner(index, 1); node?.from === index; node = node.parent) {
      let format = formats[node.name]
      if (! format)
        continue
      let card = false
      if (node.name === 'Link' || node.name === 'Image') {
        const destination = link_destination(node)
        if (destination === undefined)
          continue
        const card_name = node.name === 'Image' ? format : card_format(node, destination)
        card = card_name !== undefined
        format = card_name ?? format
        if (node.name === 'Image' && archiveIframeUrl(destination))
          format = '嵌入视频卡片'
      }
      spans.push({ from: node.from, to: node.to, format, card, media: media_nodes.has(node.name), node })
    }
  }

  for (const span of spans) {
    for (const [positions, edge] of [[starts, span.from], [ends, span.to]] as const) {
      let at = positions.get(edge)
      if (! at) {
        at = []
        positions.set(edge, at)
      }
      at.push(span)
    }
  }

  const diagnostics: Diagnostic[] = []
  const warned_spaces = new Set<number>()

  function check_boundary(span: InlineFormat, before: boolean) {
    const edge = before ? span.from : span.to
    const step = before ? - 1 : 1
    let outer = edge
    while (horizontal_space.test(source[before ? outer - 1 : outer] ?? ''))
      outer += step
    const kind = boundary_kind(span, before, outer)
    // Preserve indentation, table padding, and the spaces of a Markdown hard break.
    if (kind === 'structure')
      return false

    const inner_separator = emphasis_has_inner_separator(span, before)
    const neighbors = (before ? ends : starts).get(outer) ?? []
    // A shared gap between emphasis spans has one spacing rule. A code span,
    // link, or card still needs its own outside separator if it shares the gap.
    const shared_separator = span.node && emphasis_marks[span.node.name]
      && neighbors.every(neighbor => neighbor.node && emphasis_marks[neighbor.node.name])
      && (inner_separator || neighbors.some(neighbor => emphasis_has_inner_separator(neighbor, ! before)))
    if (outer === edge)
      return kind === 'text' && ! inner_separator && ! shared_separator && preserves_syntax(edge, edge, ' ')

    const start = Math.min(edge, outer)
    const end = Math.max(edge, outer)
    const spacing = source.slice(start, end)
    const exempt = kind === 'punctuation-or-emoji' || shared_separator
    const keep = spacing.includes('\t') || (exempt && preserves_syntax(start, end, '')) ? 0 : 1
    for (const { 0: spaces, index } of spacing.matchAll(/[^\t]+/g)) {
      const from = start + index + keep
      const to = start + index + spaces.length
      if (from >= to || warned_spaces.has(from) || ! preserves_syntax(from, to, ''))
        continue
      warned_spaces.add(from)
      diagnostics.push({ from, to, severity: 'warning', source: 'inline-spacing', message: '此处有多余空格' })
    }
    return false
  }

  spans.sort((a, b) => a.from - b.from || b.to - a.to)
  for (const span of spans) {
    const before = check_boundary(span, true)
    const after = check_boundary(span, false)
    if (! before && ! after)
      continue
    const place = before && after ? '前后' : before ? '前' : '后'
    diagnostics.push({
      from: span.from,
      to: span.to,
      severity: 'warning',
      source: 'inline-spacing',
      message: `${span.format}${place}应留空白（全角标点或 emoji 旁可省略）`,
    })
  }
  return diagnostics.sort((a, b) => a.from - b.from)
}
