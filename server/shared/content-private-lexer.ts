import type Token from 'markdown-it/lib/token.mjs'
import { commonmarkLanguage, markdown } from '@codemirror/lang-markdown'
import MarkdownIt from 'markdown-it'
import multimd_table from 'markdown-it-multimd-table'
import { isMdAsciiPunct } from 'markdown-it/lib/common/utils.mjs'
import { read_html_tag } from './content-carousel'
import { html_no_markdown_tags, html_table_tags, html_void_tags } from './content-html'

interface SourceRange {
  from: number
  to: number
}

export interface PrivateMarkupTag extends SourceRange {
  name: string
  closing: boolean
  self_closing: boolean
  has_attributes: boolean
  malformed?: boolean
}

export const private_markup_candidate = /<\/?good(?![\w:-])/i

const block_parser = markdown({ base: commonmarkLanguage, extensions: { remove: ['HTMLBlock'] } }).language.parser
const inline_parser = new MarkdownIt({ html: true, linkify: false }).use(multimd_table, { rowspan: true, autolabel: false })
const reference_parser = new MarkdownIt({ html: true, linkify: false })
inline_parser.block.ruler.disable('html_block')
const parse_link_label = inline_parser.helpers.parseLinkLabel
inline_parser.helpers.parseLinkLabel = (state, start) => parse_link_label(state, start, false)

const html_head = /<(\/?)([a-z][\w:-]*)/iy
const reference_break = /\n[ \t]*(?:>[ \t]*)*\n/
const raw_text_elements = new Set(['script', 'style', 'textarea', 'title', 'iframe', 'xmp'])
const custom_wrappers = new Set(['good', 'carousel'])
const html_literals = [['<!--', '-->'], ['<![CDATA[', ']]>'], ['<?', '?>']] as const

export function create_container_line_start_check(source: string) {
  const prefix = /[\t >]+|(?:[-+*]|\d{1,9}[.)])(?=[ \t])/y
  let start = - 1
  let end = - 1
  let content_start = 0
  return (from: number) => {
    if (start < 0 || from < start || from > end) {
      start = from ? source.lastIndexOf('\n', from - 1) + 1 : 0
      const newline = source.indexOf('\n', from)
      end = newline === - 1 ? source.length : newline
      content_start = start
      prefix.lastIndex = start
      while (prefix.test(source))
        content_start = prefix.lastIndex
    }
    return from === content_start
  }
}

function raw_close(source: string, tag: { name: string, end: number }) {
  const boundary = new RegExp(`</${tag.name}\\s*>`, 'gi')
  boundary.lastIndex = tag.end
  const match = boundary.exec(source)
  return match ? { from: match.index, to: boundary.lastIndex } : null
}

function malformed_end(source: string, from: number) {
  let quote = ''
  for (let cursor = from; cursor < source.length; cursor ++) {
    const character = source[cursor]!
    if (quote) {
      if (character === quote)
        quote = ''
    }
    else if (character === '"' || character === '\'') {
      quote = character
    }
    else if (character === '<') {
      return cursor
    }
    else if (character === '>') {
      return cursor + 1
    }
  }
  return source.length
}

function table_ranges(tokens: Token[], source: string) {
  const cells: SourceRange[] = []
  const captions: SourceRange[] = []
  const line_starts = [0]
  for (let index = source.indexOf('\n'); index >= 0; index = source.indexOf('\n', index + 1))
    line_starts.push(index + 1)
  for (const token of tokens) {
    if (token.type !== 'table_open')
      continue
    const meta = token.meta as { tr?: { meta: { bounds: number[] } }[], cap?: { map: number[], text: string } } | null
    for (const row of meta?.tr ?? []) {
      const bounds = row.meta.bounds
      for (let index = 0; index + 1 < bounds.length; index ++)
        cells.push({ from: bounds[index]! + 1, to: bounds[index + 1]! })
    }
    const caption = meta?.cap
    if (caption?.text) {
      const line = caption.map[0]!
      const from = source.indexOf(caption.text, line_starts[line])
      const to = from + caption.text.length
      if (from >= 0 && to <= (line_starts[line + 1] ?? source.length))
        captions.push({ from, to })
    }
  }
  return { cells, captions }
}

/** Identify authored tags and regions in which their spelling is literal. */
export function scan_private_markup(source: string) {
  const tags: PrivateMarkupTag[] = []
  const literal_ranges: SourceRange[] = []
  const link_label_ranges: SourceRange[] = []
  const container_ranges: SourceRange[] = []
  const starts_container_line = create_container_line_start_check(source)
  const wrappers: { name: string, block: boolean }[] = []
  const label_ends: number[] = []
  const suffixes = new Map<number, number>()
  const ignored = new Map<number, { to: number, indented: boolean }>()
  const opaque = (from: number, to: number) => {
    if (to > from)
      literal_ranges.push({ from, to })
    return to
  }

  const tree = block_parser.parse(source)
  tree.iterate({ enter(node) {
    if (node.name === 'FencedCode' || node.name === 'CodeBlock') {
      ignored.set(node.from, { to: node.to, indented: node.name === 'CodeBlock' })
      return false
    }
    if (node.name === 'Blockquote' || node.name === 'ListItem')
      container_ranges.push({ from: node.from, to: node.to })
  } })

  const original_tree = commonmarkLanguage.parser.parse(source)
  const original_code = new Map<number, number>()
  original_tree.iterate({ enter(node) {
    if (node.name === 'CodeBlock')
      original_code.set(node.from, node.to)
    if (node.name === 'LinkReference')
      ignored.set(node.from, { to: node.to, indented: false })
  } })
  const env = {}
  // The HTML-disabled scan finds table boundaries inside custom wrappers,
  // but must not turn declarations inside raw HTML into live references.
  if (source.includes(']:'))
    reference_parser.block.parse(source, reference_parser, env, [])
  const blocks: Token[] = []
  inline_parser.block.parse(source, inline_parser, {}, blocks)
  const has_links = source.includes('](') || 'references' in env
  const { cells, captions } = table_ranges(blocks, source)
  container_ranges.push(... cells, ... captions)
  let cell_index = 0
  let markdown_enabled = true
  let ambiguous_code_end = 0
  const ambiguous_closings = new Set<number>()
  let state: InstanceType<typeof inline_parser.inline.State> | undefined

  function inline_end(from: number) {
    const label_end = label_ends.at(- 1)
    if (label_end !== undefined)
      return label_end
    const cell = cells[cell_index]
    if (cell && cell.from <= from && from < cell.to)
      return cell.to
    for (let node = tree.resolve(from, 1); node; node = node.parent!) {
      if (/^(?:Paragraph|(?:ATX|Setext)Heading\d)$/.test(node.name))
        return node.to
    }
    const newline = source.indexOf('\n', from)
    return newline < 0 ? source.length : newline
  }

  function inline_state(from: number) {
    const end = inline_end(from)
    if (! state || state.posMax !== end) {
      // markdown-it's backticks rule searches the entire src for a matching
      // run, even if posMax is smaller than src.length.
      state = new inline_parser.inline.State(source.slice(0, end), inline_parser, env, [])
    }
    state.pos = from
    return state
  }

  function code_end(from: number, to: number) {
    const active = wrappers.filter(wrapper => wrapper.block && ! custom_wrappers.has(wrapper.name))
    if (! active.length)
      return to
    for (let node = original_tree.resolve(from, 1); node; node = node.parent!) {
      if (node.from === from && node.to === to && ['FencedCode', 'CodeBlock', 'InlineCode'].includes(node.name))
        return to
    }
    const closing = /<\/([a-z][\w:-]*)[\t\n\f\r ]*>/gi
    closing.lastIndex = from
    for (let match = closing.exec(source); match && match.index < to; match = closing.exec(source)) {
      if (active.some(wrapper => wrapper.name === match![1]!.toLowerCase())) {
        // A raw HTML wrapper may end before the enclosing Markdown code
        // range in the HTML-disabled parse. Inspect the source from there.
        ambiguous_closings.add(match.index)
        return match.index
      }
    }
    return to
  }

  let cursor = 0
  while (cursor < source.length) {
    while (cells[cell_index] && cells[cell_index]!.to <= cursor)
      cell_index ++
    while (label_ends.length && cursor >= label_ends.at(- 1)!)
      label_ends.pop()
    const block = ignored.get(cursor)
    if (markdown_enabled && block) {
      // Ordinary HTML block wrappers may remove cosmetic indentation, unlike
      // the custom containers. Keep ambiguous closes from ending a range.
      const dedents = wrappers.some(wrapper => wrapper.block && ! custom_wrappers.has(wrapper.name))
      if (! block.indented || ! dedents || original_code.get(cursor) === block.to) {
        const to = block.indented && original_code.get(cursor) === block.to ? block.to : code_end(cursor, block.to)
        if (to > cursor) {
          cursor = opaque(cursor, to)
          continue
        }
      }
      ambiguous_code_end = block.to
    }
    const suffix_end = suffixes.get(cursor)
    if (suffix_end !== undefined) {
      cursor = opaque(cursor, suffix_end)
      continue
    }
    if (markdown_enabled && source[cursor] === '\\' && isMdAsciiPunct(source.charCodeAt(cursor + 1))) {
      cursor = opaque(cursor, cursor + 2)
      continue
    }
    if (markdown_enabled && source[cursor] === '`') {
      const inline = inline_state(cursor)
      inline_parser.inline.skipToken(inline)
      // The backticks rule only consumes a span if it finds a matching run.
      const run = /^`+/.exec(source.slice(cursor, inline.pos))![0].length
      cursor = inline.pos > cursor + run ? opaque(cursor, code_end(cursor, inline.pos)) : cursor + run
      continue
    }
    if (markdown_enabled && has_links && (source[cursor] === '[' || source.startsWith('![', cursor))) {
      const open = source[cursor] === '[' ? cursor : cursor + 1
      const inline = inline_state(cursor)
      const close = parse_link_label(inline, open, false)
      if (close > open) {
        inline_parser.inline.skipToken(inline)
        if (inline.pos >= close + 1) {
          link_label_ranges.push({ from: open + 1, to: close })
          label_ends.push(close)
          if (inline.pos > close + 1)
            suffixes.set(close + 1, inline.pos)
        }
      }
      cursor = open + 1
      continue
    }
    if (source[cursor] !== '<') {
      cursor ++
      continue
    }

    const opaque_marks = html_literals.find(([open]) => source.startsWith(open, cursor))
    if (opaque_marks) {
      const [open, close] = opaque_marks
      const end = source.indexOf(close, cursor + open.length)
      const block = original_tree.resolve(cursor, 1)
      const literal_block = block.name === 'CommentBlock' || block.name === 'ProcessingInstructionBlock'
        || (block.name === 'HTMLBlock' && end + close.length <= block.to)
        || (starts_container_line(cursor) && wrappers.some(wrapper => custom_wrappers.has(wrapper.name)))
      if (end >= 0 && (! markdown_enabled || (! label_ends.length && literal_block) || end + close.length <= inline_end(cursor))) {
        cursor = opaque(cursor, end + close.length)
        continue
      }
      tags.push({ name: open, from: cursor, to: cursor + open.length, closing: false, self_closing: false, has_attributes: false, malformed: true })
      cursor += open.length
      continue
    }

    html_head.lastIndex = cursor
    const head = html_head.exec(source)
    const tag = read_html_tag(source, cursor)
    if (! tag) {
      // Autolinks begin with '<' but do not have a tag's attribute grammar.
      if (markdown_enabled) {
        const inline = inline_state(cursor)
        inline_parser.inline.skipToken(inline)
        if (inline.pos > cursor + 1) {
          cursor = opaque(cursor, inline.pos)
          continue
        }
      }
      if (head) {
        const head_end = cursor + head[0].length
        const to = malformed_end(source, head_end)
        tags.push({ name: head[2]!.toLowerCase(), from: cursor, to, closing: Boolean(head[1]), self_closing: false, has_attributes: true, malformed: true })
        cursor = to
        continue
      }
      cursor ++
      continue
    }
    const event: PrivateMarkupTag = { name: tag.name, from: cursor, to: tag.end, closing: tag.closing, self_closing: tag.self_closing, has_attributes: Boolean(tag.attrs.length) }
    if (tag.closing && (cursor < ambiguous_code_end || ambiguous_closings.has(cursor)))
      event.malformed = true
    tags.push(event)
    const head_end = cursor + head![0].length
    if (event.has_attributes) {
      const attributes = source.slice(head_end, tag.end - 1)
      if (reference_break.test(attributes) && private_markup_candidate.test(attributes)) {
        tags[tags.length - 1] = { ... event, malformed: true }
        cursor = head_end
        continue
      }
      opaque(head_end, tag.end - 1)
    }
    cursor = tag.end
    if (tag.closing) {
      const open = wrappers.map(wrapper => wrapper.name).lastIndexOf(tag.name)
      if (open >= 0) {
        wrappers.splice(open)
        markdown_enabled = ! wrappers.some(wrapper => html_no_markdown_tags.has(wrapper.name) || html_table_tags.has(wrapper.name))
      }
      continue
    }
    if (tag.self_closing || html_void_tags.has(tag.name))
      continue
    if (raw_text_elements.has(tag.name)) {
      const close = raw_close(source, tag)
      if (close) {
        cursor = opaque(cursor, close.from)
        tags.push({ name: tag.name, ... close, closing: true, self_closing: false, has_attributes: false })
        cursor = close.to
        continue
      }
      tags[tags.length - 1] = { ... event, malformed: true }
    }
    wrappers.push({ name: tag.name, block: starts_container_line(event.from) })
    if (html_no_markdown_tags.has(tag.name) || html_table_tags.has(tag.name))
      markdown_enabled = false
  }
  return { tags, literal_ranges, link_label_ranges, container_ranges }
}
