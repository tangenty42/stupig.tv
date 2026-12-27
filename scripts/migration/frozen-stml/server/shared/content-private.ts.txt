import type MarkdownIt from 'markdown-it'
import type StateBlock from 'markdown-it/lib/rules_block/state_block.mjs'
import type StateInline from 'markdown-it/lib/rules_inline/state_inline.mjs'
import { html_void_tags } from './content-html'
import { content_markdown_source, front_matter_line_count } from './content-markdown-source'
import { content_placeholder, CONTENT_PLACEHOLDER_TEXT } from './content-placeholder'
import { create_container_line_start_check, private_markup_candidate, scan_private_markup } from './content-private-lexer'

// Private (机密) content: a `<good>…</good>` element — block or inline —
// together with its children is visible only to users holding the
// content_private permission. These custom rules are registered BEFORE the
// built-in `html_block`/`html_inline` rules and claim the element as a
// first-class token. The block rule claims it when it spans several lines or
// IS its whole line; at a line start with trailing content, or mid-line,
// the inline rule claims it instead. Public output is projected from the
// original source ranges before rendering, even when a marker is malformed.

const private_open_pattern = /^<good\s*>/i

interface SourceRange {
  from: number
  to: number
}

interface PrivateRange extends SourceRange {
  block: boolean
}

interface BoundaryDiagnostic extends SourceRange {
  message: string
}

type MarkupTag = ReturnType<typeof scan_private_markup>['tags'][number]

function line_end_at(source: string, from: number) {
  const newline = source.indexOf('\n', from)
  return newline === - 1 ? source.length : newline
}

function private_boundaries(source: string) {
  const { tags, literal_ranges, link_label_ranges, container_ranges } = scan_private_markup(source)
  const starts_container_line = create_container_line_start_check(source)
  const diagnostics: BoundaryDiagnostic[] = []
  const ranges: PrivateRange[] = []
  const closing_tags = new Map<number, MarkupTag>()
  const stack: MarkupTag[] = []
  const positions = new Map<string, number[]>()
  const scope_events = [... container_ranges, ... link_label_ranges].filter(({ from, to }) => from < to)
    .flatMap(({ from, to }, id) => [{ at: from, id, open: true }, { at: to, id, open: false }])
    .sort((a, b) => a.at - b.at || Number(a.open) - Number(b.open))
  const active_scopes = new Set<number>()
  const opening_scopes = new Map<number, string>()
  let scope_index = 0
  let html_depth = 0

  function is_block(opening: MarkupTag, closing_end: number, outside_html: boolean) {
    if (! outside_html || ! starts_container_line(opening.from))
      return false
    const line_end = line_end_at(source, opening.from)
    return closing_end > line_end || ! source.slice(closing_end, line_end).trim()
  }

  const diagnose = (tag: MarkupTag, message: string) => {
    const from = tag.from + (tag.closing ? 2 : 1)
    diagnostics.push({ from, to: Math.min(tag.to, from + tag.name.length), message })
  }

  function enter(tag: MarkupTag) {
    let indexes = positions.get(tag.name)
    if (! indexes) {
      indexes = []
      positions.set(tag.name, indexes)
    }
    indexes.push(stack.length)
    stack.push(tag)
    if (tag.name !== 'good' && tag.name !== 'carousel')
      html_depth ++
  }

  function leave() {
    const tag = stack.pop()!
    positions.get(tag.name)!.pop()
    if (tag.name !== 'good' && tag.name !== 'carousel')
      html_depth --
  }

  for (const tag of tags) {
    while (scope_index < scope_events.length && scope_events[scope_index]!.at <= tag.from) {
      const event = scope_events[scope_index]!
      scope_index ++
      if (event.open)
        active_scopes.add(event.id)
      else
        active_scopes.delete(event.id)
    }
    if (tag.name === 'good' && (tag.malformed || tag.self_closing || tag.has_attributes)) {
      diagnose(tag, '机密标签须使用成对的 <good> 和 </good>，且不带属性')
      continue
    }
    if (tag.malformed) {
      // Quoting or tag structure may have swallowed a private delimiter.
      diagnose(tag, 'HTML 标签格式不完整，无法确认 <good> 的机密边界')
      continue
    }
    if (! tag.closing) {
      if (tag.name === 'good')
        opening_scopes.set(tag.from, [... active_scopes].join(','))
      if (! tag.self_closing && ! html_void_tags.has(tag.name))
        enter(tag)
      continue
    }

    const opening_index = positions.get(tag.name)?.at(- 1)
    if (opening_index === undefined) {
      if (tag.name === 'good')
        diagnose(tag, '多余的闭合标签 </good>')
      continue
    }
    const opening = stack[opening_index]!
    if (tag.name === 'good') {
      if (opening !== stack.at(- 1)) {
        diagnose(tag, `缺少闭合标签 </${stack.at(- 1)!.name}>，无法确认 <good> 的机密边界`)
      }
      if (opening_scopes.get(opening.from) !== [... active_scopes].join(',')) {
        diagnose(tag, '机密标签 <good> 不能跨越链接、图片说明、表格或列表和引用的边界')
      }
      closing_tags.set(opening.from, tag)
    }
    while (stack.length > opening_index) {
      const inner = stack.at(- 1)!
      if (inner !== opening && inner.name === 'good')
        diagnose(inner, `机密标签 <good> 缺少闭合标签，且跨过 </${tag.name}>`)
      leave()
    }
    if (tag.name === 'good' && ! positions.get('good')?.length) {
      ranges.push({ from: opening.from, to: tag.to, block: is_block(opening, tag.to, html_depth === 0) })
    }
  }
  const ambiguous = diagnostics.length > 0
  const unclosed = positions.get('good') ?? []
  for (const index of unclosed) {
    diagnose(stack[index]!, '缺少闭合标签 </good>')
  }
  const first_unclosed_index = unclosed[0]
  if (first_unclosed_index !== undefined) {
    const opening = stack[first_unclosed_index]!
    const outside_html = stack.slice(0, first_unclosed_index).every(tag => tag.name === 'carousel')
    ranges.push({ from: opening.from, to: source.length, block: is_block(opening, source.length, outside_html) })
  }
  return { diagnostics, ranges, literal_ranges, closing_tags, ambiguous }
}

const rendering_boundaries = new WeakMap<StateBlock | StateInline, ReturnType<typeof private_boundaries> | null>()

/** Markdown-it and the public projection agree on which closing tag is real. */
function find_private_close(state: StateBlock | StateInline, from: number) {
  let result = rendering_boundaries.get(state)
  if (result === undefined) {
    try {
      result = private_boundaries(state.src)
    }
    catch {
      result = null
    }
    rendering_boundaries.set(state, result)
  }
  return result?.closing_tags.get(from)
}

function content_private_block(state: StateBlock, startLine: number, endLine: number, silent: boolean) {
  // Indented code blocks win over private elements.
  if (state.sCount[startLine]! - state.blkIndent >= 4) {
    return false
  }
  const line_start = state.bMarks[startLine]! + state.tShift[startLine]!
  const line_end = state.eMarks[startLine]!
  const open = private_open_pattern.exec(state.src.slice(line_start, line_end))
  if (! open) {
    return false
  }
  const open_end = line_start + open[0].length
  const close = find_private_close(state, line_start)
  if (! close || close.to > state.eMarks[endLine - 1]!) {
    return false
  }
  // A single-line element is a block only when it is the whole line; with
  // trailing content it is inline, so the block rule steps aside.
  if (close.to <= line_end && state.src.slice(close.to, line_end).trim()) {
    return false
  }
  if (silent) {
    return true
  }
  // The whole element consumes full lines, like the built-in html block: from
  // the open tag's line through the line the close tag lands on.
  let last_line = startLine
  while (last_line + 1 < endLine && state.eMarks[last_line]! < close.to) {
    last_line ++
  }
  const token = state.push('content_private_block', '', 0)
  token.block = true
  token.map = [startLine, last_line + 1]
  token.content = state.src.slice(open_end, close.from)
  // The exact element source (open through close), so source-level stripping
  // can locate the range without absorbing trailing text.
  token.markup = state.src.slice(line_start, close.to)
  token.meta = { body_start: open_end, body_end: close.from, open_length: open[0].length }
  // Trailing text after the close tag is ordinary content, emitted as its own
  // paragraph — only the element's children belong inside the card.
  const trailing = state.src.slice(close.to, state.eMarks[last_line]!).trim()
  if (trailing) {
    const paragraph_open = state.push('paragraph_open', 'p', 1)
    paragraph_open.map = [last_line, last_line + 1]
    const inline = state.push('inline', '', 0)
    inline.content = trailing
    inline.map = [last_line, last_line + 1]
    inline.children = []
    state.push('paragraph_close', 'p', - 1)
  }
  state.line = last_line + 1
  return true
}

function content_private_inline(state: StateInline, silent: boolean) {
  const start = state.pos
  if (state.src.charCodeAt(start) !== 0x3C /* < */) {
    return false
  }
  const open = private_open_pattern.exec(state.src.slice(start, state.posMax))
  if (! open) {
    return false
  }
  const open_end = start + open[0].length
  const close = find_private_close(state, start)
  if (! close || close.to > state.posMax) {
    return false
  }
  if (! silent) {
    const token = state.push('content_private_inline', '', 0)
    token.content = state.src.slice(open_end, close.from)
    // The full matched source, so source-level stripping can locate it.
    token.markup = state.src.slice(start, close.to)
    token.meta = { body_start: open_end, body_end: close.from, open_length: open[0].length }
  }
  state.pos = close.to
  return true
}

/**
 * Tokenizer only — renderer rules are registered by the app-side preset, which
 * wraps the inner markdown in the private chrome. Rendering a token without a
 * rule falls back to markdown-it's token renderer, so server code must never
 * render with this plugin alone.
 */
export function content_private_plugin(md: MarkdownIt, interrupt_paragraph: boolean | (() => boolean) = false) {
  md.block.ruler.before('html_block', 'content_private_block', (state, start, end, silent) => {
    if (silent && typeof interrupt_paragraph === 'function' && ! interrupt_paragraph())
      return false
    return content_private_block(state, start, end, silent)
  }, { alt: interrupt_paragraph ? ['paragraph'] : [] })
  md.inline.ruler.before('html_inline', 'content_private_inline', content_private_inline)
}

/** Placeholder used by both service payloads and the public preview. */
export const CONTENT_PRIVATE_DENIED_TEXT = CONTENT_PLACEHOLDER_TEXT.private_denied
const private_placeholder_class = 'content-placeholder-private'
export const CONTENT_PRIVATE_BLOCK_PLACEHOLDER = content_placeholder('denied', 'block', CONTENT_PRIVATE_DENIED_TEXT, private_placeholder_class)
export const CONTENT_PRIVATE_INLINE_PLACEHOLDER = content_placeholder('denied', 'inline', CONTENT_PRIVATE_DENIED_TEXT, private_placeholder_class)

interface PrivateBoundaryScan {
  diagnostics: BoundaryDiagnostic[]
  ranges: PrivateRange[]
  literal_ranges: SourceRange[]
}

function public_summary_end(markdown: string) {
  const count = front_matter_line_count(markdown)
  const header = count ? markdown.split('\n', count) : []
  const fields = header.slice(1, - 1).filter(line => line.trim())
  // Two Markdown rules alone do not establish a public summary.
  if (! fields.some(line => /^title[\t ]*:[\t ]*\S/.test(line))
    || fields.some(line => ! /^(?:title|label|time|desc|cover)[\t ]*:/.test(line))) {
    return 0
  }
  return Math.min(markdown.length, header.join('\n').length + 1)
}

/** Locate privacy boundaries in the original UTF-16 source, without reconstructing parser tokens. */
export function private_content_boundary_scan(markdown: string): PrivateBoundaryScan {
  const empty = { diagnostics: [], ranges: [], literal_ranges: [] }
  if (! private_markup_candidate.test(markdown))
    return empty
  const front_end = public_summary_end(markdown)
  const normalized = content_markdown_source(markdown, front_end)
  const first = private_markup_candidate.exec(normalized.text)
  if (! first)
    return empty

  const hide_body = [{ from: front_end, to: markdown.length, block: true }]
  const original = <T extends SourceRange>(range: T): T => ({
    ... range,
    from: normalized.offsets[range.from]!,
    to: normalized.offsets[range.to]!,
  })
  try {
    const analysis = private_boundaries(normalized.text)
    return {
      diagnostics: analysis.diagnostics.map(original),
      ranges: analysis.ambiguous ? hide_body : analysis.ranges.map(original),
      literal_ranges: analysis.literal_ranges.map(original),
    }
  }
  catch {
    // Read paths must never return raw Markdown when the boundaries cannot be determined.
    return {
      diagnostics: [original({ from: first.index, to: first.index + first[0].length, message: '无法确认 <good> 的机密边界' })],
      ranges: hide_body,
      literal_ranges: [],
    }
  }
}

export function has_private_content(markdown: string): boolean {
  return private_content_boundary_scan(markdown).ranges.length > 0
}

/** Replaces every private range before sending Markdown to an unprivileged viewer. */
export function redact_private_content(markdown: string): string {
  return private_representation(markdown, false).markdown
}

/** Editor previews retain source anchors while showing exactly the public body. */
export function redact_private_content_with_source_map(markdown: string) {
  return private_representation(markdown, true)
}

function private_representation(markdown: string, map_source: boolean): { markdown: string, source_lines?: number[] } {
  const { ranges } = private_content_boundary_scan(markdown)
  if (! ranges.length) {
    return { markdown }
  }
  ranges.sort((a, b) => a.from - b.from)
  const merged: PrivateRange[] = []
  for (const range of ranges) {
    const previous = merged.at(- 1)
    if (previous && range.from < previous.to)
      previous.to = Math.max(previous.to, range.to)
    else
      merged.push(range)
  }

  let out = ''
  let pos = 0
  let original_line = 0
  const source_lines = map_source ? [0] : undefined
  const append = (text: string) => {
    out += text
    if (source_lines) {
      for (const _line_break of text.matchAll(/\r\n?|\n/g))
        source_lines.push(++ original_line)
    }
  }
  for (const range of merged) {
    append(markdown.slice(pos, range.from))
    out += range.block ? CONTENT_PRIVATE_BLOCK_PLACEHOLDER : CONTENT_PRIVATE_INLINE_PLACEHOLDER
    if (source_lines) {
      original_line += markdown.slice(range.from, range.to).match(/\r\n?|\n/g)?.length ?? 0
    }
    pos = range.to
    // The placeholder must own its line: if the close tag was followed by
    // trailing text rather than a newline, hand the line break over so the
    // remainder is not merged into the placeholder's html block.
    if (range.block && pos < markdown.length && ! /[\r\n]/.test(markdown[pos]!)) {
      out += '\n'
      source_lines?.push(original_line)
    }
  }
  append(markdown.slice(pos))
  source_lines?.push(original_line + 1)
  return { markdown: out, ... (source_lines ? { source_lines } : {}) }
}
