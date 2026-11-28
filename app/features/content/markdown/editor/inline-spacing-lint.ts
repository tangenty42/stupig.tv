import type { Diagnostic } from '@codemirror/lint'
import { content_markdown_container_ranges, create_content_markdown_parser } from '@shared/content-markdown-syntax'
import { parse_content_ref } from '@shared/content-reference'
import { scan_reference_definitions } from '@shared/content-reference-definitions-live'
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

// Include Chinese typographic punctuation with ambiguous East Asian width,
// and only punctuation within the fullwidth and CJK punctuation ranges.
const separator = /[\s‘’“”·—…–・～]|(?=\p{P})[\u3000-\u303F\uFE10-\uFE1F\uFE30-\uFE4F\uFF01-\uFF60]/u
const syntax_marks = new Set(['EmphasisMark', 'StrikethroughMark', 'QuoteMark', 'HTMLTag'])
const media_nodes = new Set(['Link', 'Autolink', 'Image'])
const link_parser = create_content_markdown_parser()

export function inline_spacing_diagnostics(source: string): Diagnostic[] {
  const tree = editor_markdown_lang.language.parser.parse(source)
  const front_matter_end = tree.topNode.getChild('FrontMatter')?.to ?? 0
  const has_reference_definitions = source.includes(']:')
  let references: ReturnType<typeof scan_reference_definitions> | undefined

  function link_destination(node: SyntaxNode) {
    const [open, close, paren] = node.getChildren('LinkMark')
    if (! open || ! close)
      return undefined
    if (paren) {
      const url = node.getChild('URL')
      if (! url)
        return ''
      const { ok, str } = link_parser.helpers.parseLinkDestination(source, url.from, url.to)
      if (ok && link_parser.validateLink(link_parser.normalizeLink(str)))
        return str
      return undefined
    }
    if (! has_reference_definitions)
      return undefined
    const reference = node.getChild('LinkLabel')
    const identifier = reference && source.slice(reference.from + 1, reference.to - 1)
    references ??= scan_reference_definitions(source, front_matter_end)
    return references.resolve(identifier || source.slice(open.to, close.from))?.destination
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

  function separated(span: InlineFormat, before: boolean) {
    const edge = before ? span.from : span.to
    const char = source[before ? edge - 1 : edge]
    if (! char || separator.test(char) || (before ? open_edges : close_edges).has(edge))
      return true
    const node = span.node ?? edge_node(edge, before)
    const parent = node?.parent
    if (edge === (before ? parent?.from : parent?.to))
      return true
    const neighbors = (before ? ends : starts).get(edge)
    if (neighbors) {
      return neighbors.some(neighbor => (span.card && neighbor.card)
        || (span.media && neighbor.media && carousels.some(carousel =>
          carousel.from <= Math.min(span.from, neighbor.from) && Math.max(span.to, neighbor.to) <= carousel.to)))
    }
    const sibling = before ? node?.prevSibling : node?.nextSibling
    if (sibling && edge === (before ? sibling.to : sibling.from)) {
      if (syntax_marks.has(sibling.name))
        return true
      if (sibling.name === 'LinkMark' && (parent?.name === 'Link' || parent?.name === 'Image'))
        return link_destination(parent) !== undefined
    }
    // MultiMarkdown captions have their own surrounding brackets.
    return parent?.name === 'TableCaption' && (before ? edge === parent.from + 1 : char === ']')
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
        if (node.name === 'Image' && destination.startsWith('iframe://'))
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
  spans.sort((a, b) => a.from - b.from || b.to - a.to)
  for (const span of spans) {
    const before = ! separated(span, true)
    const after = ! separated(span, false)
    if (! before && ! after)
      continue
    const place = before && after ? '前后' : before ? '前' : '后'
    diagnostics.push({
      from: span.from,
      to: span.to,
      severity: 'warning',
      source: 'inline-spacing',
      message: `${span.format}${place}应留空白（全角标点旁可省略）`,
    })
  }
  return diagnostics
}
