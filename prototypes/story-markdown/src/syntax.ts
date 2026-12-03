import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { Tag, tags } from '@lezer/highlight'

type Extensions = NonNullable<NonNullable<Parameters<typeof markdown>[0]>['extensions']>
export type MarkdownSyntaxModule = Exclude<Extensions, readonly unknown[]>
type SyntaxModule = MarkdownSyntaxModule
type InlineRule = NonNullable<SyntaxModule['parseInline']>[number]
type InlineContext = Parameters<InlineRule['parse']>[0]
type Delimiter = Parameters<InlineContext['addDelimiter']>[0]
type MarkdownParser = InlineContext['parser']

export const storyMarkdownModules = ['directLinks', 'html', 'storyContainers', 'fullwidthEmphasis', 'alerts', 'tables'] as const
export type MarkdownModule = typeof storyMarkdownModules[number]

export const containerMarkTags = {
  good: Tag.define(tags.processingInstruction),
  carousel: Tag.define(tags.processingInstruction),
  candidate: Tag.define(),
}

const tagHead = /<(\/?)([a-z][\w:-]*)/iy
const attributeName = /[^\t\n\f\r /="'<>`]+/y
const unquotedValue = /[^\t\n\f\r "'=<>`]+/y
const safeTags = new Set(['a', 'b', 'br', 'center', 'code', 'del', 'details', 'div', 'em', 'hr', 'i', 'kbd', 'li', 'ol', 'p', 's', 'samp', 'small', 'span', 'strong', 'summary', 'ul'])
const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'])
const rawTextTags = new Set(['script', 'style', 'textarea', 'title', 'iframe', 'xmp'])
const htmlLiteralDelimiters = [['<!--', '-->'], ['<![CDATA[', ']]>'], ['<?', '?>']] as const
const markupOnlyTags = new Set([
  'pre', 'code', 'kbd', 'samp', 'var', 'tt', 'plaintext',
  'object', 'embed', 'noscript', 'template',
  'select', 'option', 'optgroup', 'datalist', 'output',
  'canvas', 'svg', 'math', 'video', 'audio', 'picture', 'source', 'track',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'colgroup', 'col',
])
const inlineMarkdownGaps = new Set(['kbd', 'samp'])
const fullwidth = /[‘’“”·—…–・～]|(?=\p{P})[\u3000-\u303F\uFE10-\uFE1F\uFE30-\uFE4F\uFF01-\uFF60]/u
const unicodePunctuation = /[\p{P}\p{S}]/u
export const asciiPunctuation = /[!"#$%&'()*+,./:;<=>?@[\\\]^_`{|}~-]/u

interface TagRange { end: number, name: string, closing: boolean, selfClosing: boolean }

export function htmlIsRawText(name: string): boolean {
  return rawTextTags.has(name)
}

export function htmlDisablesMarkdown(name: string): boolean {
  return htmlIsRawText(name) || markupOnlyTags.has(name)
}

function skipHtmlWhitespace(source: string, from: number) {
  while (/[\t\n\f\r ]/.test(source[from] ?? ''))
    from ++
  return from
}

export function readHtmlTag(source: string, start: number): TagRange | undefined {
  tagHead.lastIndex = start
  const head = tagHead.exec(source)
  if (! head)
    return undefined
  const name = head[2]!.toLowerCase()
  const closing = Boolean(head[1])
  let cursor = tagHead.lastIndex
  while (cursor < source.length) {
    const beforeSpace = cursor
    cursor = skipHtmlWhitespace(source, cursor)
    if (source[cursor] === '>')
      return { end: cursor + 1, name, closing, selfClosing: false }
    if (! closing && source.startsWith('/>', cursor))
      return { end: cursor + 2, name, closing, selfClosing: true }
    if (closing || cursor === beforeSpace)
      return undefined
    attributeName.lastIndex = cursor
    if (! attributeName.test(source))
      return undefined
    cursor = attributeName.lastIndex
    const equals = skipHtmlWhitespace(source, cursor)
    if (source[equals] !== '=')
      continue
    cursor = skipHtmlWhitespace(source, equals + 1)
    const quote = source[cursor]
    if (quote === '"' || quote === '\'') {
      const end = source.indexOf(quote, cursor + 1)
      if (end < 0)
        return undefined
      cursor = end + 1
    }
    else {
      unquotedValue.lastIndex = cursor
      if (! unquotedValue.test(source))
        return undefined
      cursor = unquotedValue.lastIndex
    }
  }
  return undefined
}

function rawTextEnding(source: string, tag: TagRange) {
  const closing = new RegExp(`</${tag.name}[\\t\\n\\f\\r ]*>`, 'gi')
  closing.lastIndex = tag.end
  const match = closing.exec(source)
  return match ? { from: match.index, end: closing.lastIndex } : undefined
}

function skipMarkdownLiteral(source: string, at: number) {
  if (source[at] === '\\' && asciiPunctuation.test(source[at + 1] ?? ''))
    return at + 2
  if (source[at] !== '`')
    return at + 1
  let openEnd = at
  while (source[openEnd] === '`')
    openEnd ++
  const size = openEnd - at
  for (let next = source.indexOf('`', openEnd); next !== - 1;) {
    let end = next
    while (source[end] === '`')
      end ++
    if (end - next === size)
      return end
    next = source.indexOf('`', end)
  }
  return openEnd
}

/** An opaque HTML span's end, null for an unfinished opener, or undefined. */
export function readHtmlOpaque(source: string, at: number): number | null | undefined {
  for (const [opening, closing] of htmlLiteralDelimiters) {
    if (! source.startsWith(opening, at))
      continue
    const close = source.indexOf(closing, at + opening.length)
    return close < 0 ? null : close + closing.length
  }
  return undefined
}

function scanLinkLabels(source: string, html = scanHtml(source)) {
  const ends = new Map<number, { close: number, image: boolean, target: NonNullable<ReturnType<typeof destination>> }>()
  const stack: { open: number, image: boolean }[] = []
  const lineBreaks = /\r\n?|\n/g
  let lineBreak = lineBreaks.exec(source)
  for (let at = 0; at < source.length;) {
    if (lineBreak && at >= lineBreak.index) {
      stack.length = 0
      at = Math.max(at, lineBreak.index + lineBreak[0].length)
      lineBreaks.lastIndex = at
      lineBreak = lineBreaks.exec(source)
      continue
    }
    if (source[at] === '<') {
      const wrapped = html.get(at)
      const literalEnd = readHtmlOpaque(source, at)
      if (wrapped && ! wrapped.renderMarkdown)
        at = wrapped.end
      else if (literalEnd !== undefined)
        at = literalEnd ?? source.length
      else
        at = readHtmlTag(source, at)?.end ?? at + 1
      continue
    }
    if (source[at] === '!' && source[at + 1] === '[') {
      stack.push({ open: at + 1, image: true })
      at += 2
      continue
    }
    else if (source[at] === '[') {
      stack.push({ open: at, image: false })
    }
    else if (source[at] === ']') {
      const label = stack.pop()
      const target = label && source[at + 1] === '(' ? destination(source, at + 1, lineBreak?.index ?? source.length) : undefined
      if (label && target) {
        ends.set(label.open, { close: at, image: label.image, target })
        at = target.end
        continue
      }
    }
    at = skipMarkdownLiteral(source, at)
  }
  return ends
}

export function pendingLinkKind(prefix: string, close: number): 'image' | 'link' | undefined {
  const destinationStart = skipWhitespace(prefix, close + 2)
  const suffix = prefix[destinationStart] === '<' ? '>)' : ')'
  for (const label of scanLinkLabels(prefix + suffix).values()) {
    if (label.close === close)
      return label.image ? 'image' : 'link'
  }
}

function skipWhitespace(source: string, from: number, limit = source.length) {
  while (from < limit && /\s/u.test(source[from]!))
    from ++
  return from
}

function destination(source: string, open: number, limit: number) {
  let at = skipWhitespace(source, open + 1, limit)
  let from = at
  let to: number
  if (source[at] === '<') {
    from = ++ at
    while (at < limit && source[at] !== '>') {
      if (source[at] === '<')
        return undefined
      at += source[at] === '\\' && /[<>\\]/u.test(source[at + 1] ?? '') ? 2 : 1
    }
    if (at >= limit)
      return undefined
    to = at ++
  }
  else {
    let depth = 0
    while (at < limit && ! /\s/u.test(source[at]!)) {
      const char = source[at]
      if (char === '\\' && asciiPunctuation.test(source[at + 1] ?? '')) {
        at += 2
        continue
      }
      if (char === '(')
        depth ++
      if (char === ')' && depth -- === 0)
        break
      if (char === '<')
        return undefined
      at ++
    }
    to = at
  }

  const gap = at
  at = skipWhitespace(source, at, limit)
  let titleFrom: number | undefined
  let titleTo: number | undefined
  const quote = source[at]
  if (at > gap && (quote === '"' || quote === '\'' || quote === '(')) {
    titleFrom = at
    const endQuote = quote === '(' ? ')' : quote
    at ++
    while (at < limit && source[at] !== endQuote) {
      if (source[at] === '\\' && at + 1 < limit)
        at ++
      at ++
    }
    if (at >= limit)
      return undefined
    titleTo = ++ at
    at = skipWhitespace(source, at, limit)
  }
  if (at >= limit || source[at] !== ')')
    return undefined
  return { from, to, end: at + 1, titleFrom, titleTo }
}

const labels = new WeakMap<InlineContext, ReturnType<typeof scanLinkLabels>>()
const directLinks: SyntaxModule = {
  parseInline: [{
    name: 'DirectLink',
    before: 'Emphasis',
    parse(cx, next, start) {
      const image = next === 33 && cx.char(start + 1) === 91
      if (! image && next !== 91)
        return - 1
      let ends = labels.get(cx)
      if (! ends) {
        ends = scanLinkLabels(cx.text, htmlPairs(cx))
        labels.set(cx, ends)
      }
      const local = start - cx.offset
      const open = local + Number(image)
      const label = ends.get(open)
      if (! label)
        return - 1
      const { close, target } = label
      const absolute = (pos: number) => cx.offset + pos
      const mark = (from: number, to: number) => cx.elt('LinkMark', absolute(from), absolute(to))
      const children = [
        mark(local, open + 1),
        ... cx.parser.parseInline(cx.text.slice(open + 1, close), absolute(open + 1)),
        mark(close, close + 1),
        mark(close + 1, close + 2),
        cx.elt('URL', absolute(target.from), absolute(target.to)),
      ]
      if (target.titleFrom !== undefined && target.titleTo !== undefined)
        children.push(cx.elt('LinkTitle', absolute(target.titleFrom), absolute(target.titleTo)))
      children.push(mark(target.end - 1, target.end))
      return cx.addElement(cx.elt(image ? 'Image' : 'Link', start, absolute(target.end), children))
    },
  }],
}

interface HtmlLiteral { from: number, end: number }
interface HtmlOpening {
  from: number
  tag: TagRange
  markupOnly: boolean
  renderMarkdown: boolean
  children: (HtmlPair | HtmlLiteral)[]
}
interface HtmlPair extends HtmlOpening {
  innerEnd: number
  end: number
  containsGood: boolean
}

function scanHtml(source: string) {
  const pairs = new Map<number, HtmlPair>()
  const stack: HtmlOpening[] = []
  function addPair(opening: HtmlOpening, innerEnd: number, end: number) {
    const containsGood = opening.tag.name === 'good' || opening.children.some(child => 'tag' in child && child.containsGood)
    const pair = { ... opening, innerEnd, end, containsGood }
    pairs.set(pair.from, pair)
    stack.at(- 1)?.children.push(pair)
  }
  for (let at = 0; at < source.length;) {
    const parent = stack.at(- 1)
    if (source[at] !== '<') {
      at = parent?.markupOnly ? at + 1 : skipMarkdownLiteral(source, at)
      continue
    }
    const literalEnd = readHtmlOpaque(source, at)
    if (literalEnd !== undefined) {
      if (literalEnd === null)
        break
      parent?.children.push({ from: at, end: literalEnd })
      at = literalEnd
      continue
    }
    const tag = readHtmlTag(source, at)
    if (! tag) {
      at ++
      continue
    }
    if (tag.closing) {
      // A mismatched closer cannot end a surrounding private element.
      if (parent?.tag.name === tag.name) {
        stack.pop()
        addPair(parent, at, tag.end)
      }
      at = tag.end
      continue
    }
    const disabled = htmlDisablesMarkdown(tag.name)
    const opening = {
      from: at,
      tag,
      markupOnly: disabled || Boolean(parent?.markupOnly),
      renderMarkdown: (parent?.renderMarkdown ?? true) && (! disabled || inlineMarkdownGaps.has(tag.name)),
      children: [],
    }
    if (tag.selfClosing || voidTags.has(tag.name)) {
      if (voidTags.has(tag.name))
        addPair(opening, tag.end, tag.end)
    }
    else if (htmlIsRawText(tag.name)) {
      const closing = rawTextEnding(source, tag)
      if (! closing)
        break
      addPair(opening, closing.from, closing.end)
      at = closing.end
      continue
    }
    else {
      stack.push(opening)
    }
    at = tag.end
  }
  return pairs
}

const scannedHtml = new WeakMap<InlineContext, ReturnType<typeof scanHtml>>()
function htmlPairs(context: InlineContext) {
  let pairs = scannedHtml.get(context)
  if (! pairs) {
    pairs = scanHtml(context.text)
    scannedHtml.set(context, pairs)
  }
  return pairs
}

function htmlWrappers(enabled: readonly MarkdownModule[]): SyntaxModule {
  const allowed = new Set(enabled.includes('html') ? safeTags : [])
  const storyContainers = enabled.includes('storyContainers')
  if (storyContainers) {
    allowed.add('good')
    allowed.add('carousel')
  }
  function element(cx: InlineContext, pair: HtmlPair): ReturnType<InlineContext['elt']> {
    const { tag, from, innerEnd, end } = pair
    const absolute = (position: number) => position + cx.offset
    const mark = (from: number, to: number) => cx.elt('WrapperMark', absolute(from), absolute(to))
    const children = [mark(from, tag.end)]
    const parseGap = (from: number, to: number) => {
      if (pair.renderMarkdown && from < to)
        children.push(... cx.parser.parseInline(cx.text.slice(from, to), absolute(from)))
    }
    if (pair.markupOnly) {
      let position = tag.end
      for (const child of pair.children) {
        // Inline kbd and samp keep ordinary Markdown in the gaps. Keep
        // privacy-bearing HTML out of those gaps before parsing their Markdown.
        if (pair.renderMarkdown && (! storyContainers || ! ('tag' in child) || ! child.containsGood))
          continue
        parseGap(position, child.from)
        if ('tag' in child) {
          if (storyContainers || (child.tag.name !== 'good' && child.tag.name !== 'carousel'))
            children.push(element(cx, child))
        }
        else {
          children.push(cx.elt('Comment', absolute(child.from), absolute(child.end)))
        }
        position = child.end
      }
      parseGap(position, innerEnd)
    }
    else {
      parseGap(tag.end, innerEnd)
    }
    if (end > innerEnd)
      children.push(mark(innerEnd, end))
    const type = tag.name === 'good' ? 'Good' : tag.name === 'carousel' ? 'Carousel' : 'HtmlWrapper'
    return cx.elt(type, absolute(from), absolute(end), children)
  }
  return {
    defineNodes: [
      { name: 'HtmlWrapper' },
      { name: 'Good' },
      { name: 'Carousel' },
      {
        name: 'WrapperMark',
        style: storyContainers
          ? {
              'WrapperMark': tags.processingInstruction,
              'Good/WrapperMark': containerMarkTags.good,
              'Carousel/WrapperMark': containerMarkTags.carousel,
              'HTMLTag': containerMarkTags.candidate,
            }
          : tags.processingInstruction,
      },
    ],
    parseInline: [{
      name: 'ScopedHtml',
      before: 'HTMLTag',
      parse(cx, next, start) {
        if (next !== 60)
          return - 1
        const local = start - cx.offset
        const literalEnd = readHtmlOpaque(cx.text, local)
        if (typeof literalEnd === 'number')
          return cx.addElement(cx.elt('Comment', start, literalEnd + cx.offset))
        const pair = htmlPairs(cx).get(local)
        if (! pair || (! allowed.has(pair.tag.name) && ! htmlDisablesMarkdown(pair.tag.name)))
          return - 1
        return cx.addElement(element(cx, pair))
      },
    }],
  }
}

function charAt(source: string, index: number) {
  const code = source.codePointAt(index)
  return code === undefined ? '' : String.fromCodePoint(code)
}

function leftChar(source: string, index: number) {
  const unit = source.charCodeAt(index - 1)
  return charAt(source, unit >= 0xDC00 && unit <= 0xDFFF ? index - 2 : index - 1)
}

function emphasisFlags(before: string, after: string, underscore: boolean, punctuation: RegExp) {
  const pBefore = punctuation.test(before)
  const pAfter = punctuation.test(after)
  const sBefore = ! before || /\s/u.test(before)
  const sAfter = ! after || /\s/u.test(after)
  const left = ! sAfter && (! pAfter || sBefore || pBefore)
  const right = ! sBefore && (! pBefore || sAfter || pAfter)
  return { open: left && (! underscore || ! right || pBefore), close: right && (! underscore || ! left || pAfter) }
}

// Keep Lezer's standard pair resolver and delimiter types when adjusting
// the flank classification of a Unicode supplementary character.
function unicodeEmphasis(): SyntaxModule {
  const types = new Map<number, Delimiter>()
  const base = (markdownLanguage.parser as MarkdownParser).configure({
    parseInline: [{
      name: 'ReadStockDelimiter',
      before: 'Escape',
      parse(cx, next, start) {
        if (next === 120) {
          const marker = cx.getDelimiterAt(0)
          if (marker)
            types.set(cx.char(start - 1), marker.type)
        }
        return - 1
      },
    }],
  })
  base.parseInline('*x', 0)
  base.parseInline('_x', 0)
  return {
    parseInline: [{
      name: 'UnicodeEmphasis',
      before: 'Emphasis',
      parse(cx, next, start) {
        const type = types.get(next)
        if (! type)
          return - 1
        let end = start + 1
        while (cx.char(end) === next)
          end ++
        const before = leftChar(cx.text, start - cx.offset)
        const after = charAt(cx.text, end - cx.offset)
        if (before.length < 2 && after.length < 2)
          return - 1
        const flank = emphasisFlags(before, after, next === 95, unicodePunctuation)
        return cx.addDelimiter(type, start, end, flank.open, flank.close)
      },
    }],
  }
}

interface StarRun { from: number, end: number, repair: boolean }

function fullwidthPairs(base: MarkdownParser): SyntaxModule {
  const cached = new WeakMap<InlineContext, Map<number, { openEnd: number, closeStart: number, end: number }>>()
  return {
    parseInline: [{
      name: 'FullwidthEmphasis',
      before: 'UnicodeEmphasis',
      parse(cx, next, start) {
        if (next !== 42)
          return - 1
        let pairs = cached.get(cx)
        if (! pairs) {
          pairs = new Map()
          cached.set(cx, pairs)
          if (fullwidth.test(cx.text)) {
            const protectedElements = base.parseInline(cx.text, cx.offset)
            const openings: StarRun[] = []
            let cursor = 0
            for (const { index, 0: stars } of cx.text.matchAll(/\*+/g)) {
              const from = cx.offset + index
              const end = from + stars.length
              while (protectedElements[cursor] && protectedElements[cursor]!.to <= from)
                cursor ++
              if (stars.length > 3 || (protectedElements[cursor] && protectedElements[cursor]!.from < end))
                continue
              const before = leftChar(cx.text, index)
              const after = charAt(cx.text, index + stars.length)
              const flank = emphasisFlags(before, after, false, unicodePunctuation)
              const repairOpen = ! flank.open && fullwidth.test(after)
              const repairClose = ! flank.close && fullwidth.test(before)
              let connected = - 1
              if (flank.close || repairClose) {
                connected = openings.findLastIndex(open => open.end - open.from === stars.length && open.end < from && (open.repair || repairClose))
              }
              if (connected >= 0) {
                const open = openings[connected]!
                pairs.set(open.from, { openEnd: open.end, closeStart: from, end })
                openings.length = connected
              }
              else if (flank.open || repairOpen) {
                openings.push({ from, end, repair: repairOpen })
              }
            }
          }
        }
        const pair = pairs.get(start)
        if (! pair)
          return - 1
        const { openEnd, closeStart, end } = pair
        const size = openEnd - start
        const children = cx.parser.parseInline(cx.slice(openEnd, closeStart), openEnd)
        const mark = (from: number, to: number) => cx.elt('EmphasisMark', from, to)
        if (size === 3) {
          const strong = cx.elt('StrongEmphasis', start + 1, end - 1, [mark(start + 1, openEnd), ... children, mark(closeStart, end - 1)])
          return cx.addElement(cx.elt('Emphasis', start, end, [mark(start, start + 1), strong, mark(end - 1, end)]))
        }
        return cx.addElement(cx.elt(size === 2 ? 'StrongEmphasis' : 'Emphasis', start, end, [mark(start, openEnd), ... children, mark(closeStart, end)]))
      },
    }],
  }
}

export function markdownLanguageFor(modules: readonly MarkdownModule[], extra: readonly MarkdownSyntaxModule[]) {
  const extensions: SyntaxModule[] = [{ remove: ['Link', 'Image', 'LinkReference', 'TaskList', 'Autolink', 'Subscript', 'Superscript', 'Emoji', 'HTMLBlock', ... (modules.includes('tables') ? [] : ['Table'])] }, unicodeEmphasis()]
  if (modules.includes('directLinks'))
    extensions.push(directLinks)
  if (modules.includes('html') || modules.includes('storyContainers'))
    extensions.push(htmlWrappers(modules))
  extensions.push(... extra)
  if (modules.includes('fullwidthEmphasis'))
    extensions.push(fullwidthPairs((markdownLanguage.parser as MarkdownParser).configure(extensions)))
  return markdown({ base: markdownLanguage, extensions })
}
