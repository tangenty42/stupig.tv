import type { ContentMarkdownSource } from './content-markdown-source'
import MarkdownIt from 'markdown-it'

import multimd_table from 'markdown-it-multimd-table'
import { content_carousel_plugin } from './content-carousel'
import { html_no_markdown_tags, html_table_tags } from './content-html'
import { content_markdown_fragment, content_markdown_source, content_markdown_token_body } from './content-markdown-source'
import { content_private_plugin } from './content-private'

export { content_carousel_plugin } from './content-carousel'

export function create_content_markdown_parser() {
  const md = new MarkdownIt({ html: true, linkify: false })
    .use(content_carousel_plugin)
    // Caption-derived IDs can be empty for CJK captions.
    .use(multimd_table, { rowspan: true, autolabel: false })
  const parse_link_label = md.helpers.parseLinkLabel
  // The story dialect allows links in labels. The preview renders their
  // destinations as separate controls so anchors never contain other anchors.
  md.helpers.parseLinkLabel = (state, start) => parse_link_label(state, start, false)
  return md
}

/** Live story Markdown uses direct destinations. The base parser also serves legacy scans. */
export function create_direct_content_markdown_parser() {
  return create_content_markdown_parser().disable('reference')
}

// HTML wrappers that are allowed to contain markdown: every element except
// raw-text/code/embedded ones (see features/content/markdown/html).

// A wrapper whose content is entirely markdown (no blank lines, or the block
// parser would have split it) arrives as one html_block token — but one token
// can also glue several SIBLING elements together (e.g. two `<center>` lines
// with no blank line between them), so it must be split into complete
// top-level elements with same-tag nesting matched. A single lazy
// `<tag>...</tag>` match would span siblings and strand their close tags.
const html_element_open_pattern = /^<([a-z][\w-]*)\b([^>]*?)(\/?)>/i

interface HtmlWrapperChunk {
  tag: string
  attrs: string
  inner: string
  /** Exact source text of the whole element, for raw passthrough. */
  source: string
  closed: boolean
}

export function split_html_wrappers(content: string): HtmlWrapperChunk[] | null {
  const chunks: HtmlWrapperChunk[] = []
  let rest = content
  while (rest.trim()) {
    rest = rest.replace(/^\s+/, '')
    const open = html_element_open_pattern.exec(rest)
    if (! open) {
      return null
    }
    const tag = open[1]!.toLowerCase()
    if (open[3]) { // self-closing: nothing to parse inside
      chunks.push({ tag, attrs: '', inner: '', source: open[0], closed: false })
      rest = rest.slice(open[0].length)
      continue
    }
    const boundary = new RegExp(String.raw`<${tag}\b[^>]*>|<\/${tag}\s*>`, 'gi')
    boundary.lastIndex = open[0].length
    let depth = 1
    let close: RegExpExecArray | null = null
    for (let match = boundary.exec(rest); match !== null; match = boundary.exec(rest)) {
      if (match[0].startsWith('</')) {
        depth --
      }
      else if (! match[0].endsWith('/>')) {
        depth ++
      }
      if (depth === 0) {
        close = match
        break
      }
    }
    if (! close) {
      return null
    }
    const end = close.index + close[0].length
    chunks.push({ tag, attrs: open[2]!, inner: rest.slice(open[0].length, close.index), source: rest.slice(0, end), closed: true })
    rest = rest.slice(end)
  }
  return chunks
}

// HTML wrapper indentation is cosmetic whitespace, not markdown structure.
// Without this, `    [](tmp.jpg)` inside a wrapper would parse as an indented
// code block instead of a link/file card.
export function dedent_html_inner(text: string) {
  const lines = text.split('\n')
  let min_indent = Infinity
  for (const line of lines) {
    if (! line.trim()) {
      continue
    }
    const leading = /^[ \t]*/.exec(line)![0].length
    min_indent = Math.min(min_indent, leading)
  }
  if (! Number.isFinite(min_indent) || min_indent === 0) {
    return text.trim()
  }
  return lines.map(line => line.slice(min_indent)).join('\n').trim()
}

function scan_content_markdown_ranges(source: string, env: object, front_matter_end: number) {
  const containers: { kind: 'carousel' | 'private', inline: boolean, from: number, to: number, open_from: number, close_to: number, content: string, offsets: number[] }[] = []
  const literal_html: { from: number, to: number }[] = []
  let carousel_depth = 0
  const md = create_direct_content_markdown_parser().use(content_private_plugin, () => carousel_depth > 0)
  const rules = md.inline.ruler.getRules('')
  md.inline.ruler.disable('image')
  const remaining = md.inline.ruler.getRules('')
  const image_rule = rules.find(rule => ! remaining.includes(rule))!
  md.inline.ruler.enable('image')
  md.inline.ruler.at('image', (state, silent) => {
    const start = state.pos
    const accepted = image_rule(state, silent)
    if (accepted && ! silent) {
      // Image children are parsed against a fresh buffer starting at the label.
      state.tokens.at(- 1)!.meta = { label_start: start + 2, end: state.pos }
    }
    return accepted
  })
  const container = (current: ContentMarkdownSource, token: ReturnType<typeof md.parse>[number], start = 0) => {
    const body = content_markdown_token_body(current, token, start)
    const kind = token.type.startsWith('content_carousel') ? 'carousel' : 'private'
    const is_inline = token.type.endsWith('_inline')
    containers.push({ kind, inline: is_inline, from: body.from, to: body.to, open_from: body.open_from, close_to: body.close_to, content: token.content, offsets: body.source.offsets })
    carousel_depth += Number(kind === 'carousel')
    if (is_inline)
      inline(body.source, md.parseInline(body.source.text, env)[0]?.children ?? [])
    else
      scan(body.source)
    carousel_depth -= Number(kind === 'carousel')
    return body.end
  }
  function inline(current: ContentMarkdownSource, children: ReturnType<typeof md.parse>) {
    let cursor = 0
    for (const child of children) {
      if (['content_carousel_inline', 'content_private_inline'].includes(child.type)) {
        cursor = container(current, child, cursor)
      }
      else if (child.type === 'image' && child.meta && child.children) {
        const { label_start, end } = child.meta as { label_start: number, end: number }
        inline(content_markdown_fragment(current, child.content, label_start), child.children)
        cursor = end
      }
      else if (child.type === 'html_inline') {
        const at = current.text.indexOf(child.content, cursor)
        if (at >= 0)
          cursor = at + child.content.length
      }
    }
  }
  function scan(current: ContentMarkdownSource) {
    const starts = [0]
    for (let index = 0; index < current.text.length; index ++) {
      if (current.text[index] === '\n')
        starts.push(index + 1)
    }
    const inline_starts = new Map<number, number>()
    for (const token of md.parse(current.text, env)) {
      if (! token.map)
        continue
      const [line, end_line] = token.map
      if (token.type === 'content_carousel_block' || token.type === 'content_private_block') {
        inline_starts.set(end_line - 1, container(current, token, starts[line]))
      }
      else if (token.type === 'inline') {
        const start = inline_starts.get(line) ?? starts[line]
        const fragment = content_markdown_fragment(current, token.content, start)
        inline(fragment, token.children ?? [])
        // Multiple table cells can share a source line and contain identical markup.
        inline_starts.set(line, current.offsets.indexOf(fragment.offsets.at(- 1)!, start))
      }
      else if (token.type === 'html_block') {
        const block = content_markdown_fragment(current, token.content, starts[line])
        const chunks = split_html_wrappers(block.text)
        if (! chunks) {
          literal_html.push({ from: block.offsets[0]!, to: block.offsets.at(- 1)! })
          continue
        }
        let cursor = 0
        for (const chunk of chunks) {
          const at = block.text.indexOf(chunk.source, cursor)
          cursor = at + chunk.source.length
          if (! chunk.closed || html_no_markdown_tags.has(chunk.tag) || html_table_tags.has(chunk.tag)) {
            literal_html.push({ from: block.offsets[at]!, to: block.offsets[cursor]! })
            continue
          }
          scan(content_markdown_fragment(block, dedent_html_inner(chunk.inner), at + chunk.source.indexOf('>') + 1))
        }
      }
    }
  }
  scan(content_markdown_source(source, front_matter_end))
  return { containers, literal_html }
}

/** Rendered containers, mapped back through wrappers, captions and Markdown containers. */
export function content_markdown_container_ranges(source: string, env: object = {}, front_matter_end = 0) {
  return scan_content_markdown_ranges(source, env, front_matter_end).containers
}

/** Skip raw block HTML when discovering direct Markdown destinations. */
export function content_markdown_literal_html_ranges(source: string, front_matter_end = 0) {
  if (! source.includes('<'))
    return []
  return scan_content_markdown_ranges(source, {}, front_matter_end).literal_html.sort((a, b) => a.from - b.from)
}

/** Complete carousel bodies for their other source-level consumers. */
export function content_carousel_content_ranges(source: string, env: object = {}) {
  return content_markdown_container_ranges(source, env)
    .filter(range => range.kind === 'carousel')
    .map(({ from, to, content, offsets }) => ({ from, to, content, offsets }))
}
