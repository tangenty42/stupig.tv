import type { SyntaxNode, Tree } from '@lezer/common'
import type { FrontMatter, FrontMatterField } from './front-matter.ts'
import type { ArchiveDiagnosticCode } from './lint-codes.ts'
import type { ArchiveSuppressions } from './lint-suppressions.ts'
import type { ArchiveReferenceCheck } from './references.ts'
import { parser } from '@lezer/html'
import { decodeHTML, decodeHTMLAttribute } from 'entities'
import { lintCardSpacing } from './card-spacing.ts'
import { frontMatterValueRange, splitFrontMatter } from './front-matter.ts'
import { normalizePreLayout } from './pre-layout.ts'
import { lintProseSpacing } from './prose-spacing.ts'
import { archiveQuoteVariants, isArchiveQuoteVariant } from './quote-variants.ts'
import { archiveProtocol, parseArchiveReference, validArchiveTitle } from './references.ts'
import { lintSourceFormat } from './source-format.ts'
import { sourceIndentation } from './source-indent.ts'
import { lintTableSpans, tableSpanValueWarning } from './table-spans.ts'
import { archiveFlowWrappers, lintTagLayout } from './tag-layout.ts'
import { collectTagRecovery } from './tag-recovery.ts'
import { archiveIframeUrl, nativeWebUrl } from './urls.ts'

export type { FrontMatter, FrontMatterBoundary, FrontMatterField, FrontMatterScalar } from './front-matter.ts'
export { scanFrontMatter, splitFrontMatter } from './front-matter.ts'
export { archiveIframeUrl } from './urls.ts'

export const archiveHtmlParser = parser.configure({ dialect: 'selfClosing' })
export const htmlWhitespaceOnly = /^[\t\n\f\r ]*$/u

export interface ArchiveTagSpec {
  kind: 'pair' | 'void' | 'self-closing' | 'pair-or-self-closing'
  block: boolean
  attrs: readonly string[]
  children?: readonly string[]
}

function pair(block: boolean, attrs: readonly string[] = [], children?: readonly string[]): ArchiveTagSpec {
  return { kind: 'pair', block, attrs, children }
}

function voidTag(block: boolean, attrs: readonly string[] = []): ArchiveTagSpec {
  return { kind: 'void', block, attrs }
}

function card(block: boolean, attrs: readonly string[]): ArchiveTagSpec {
  return { kind: 'pair-or-self-closing', block, attrs }
}

export const nativeArchiveTags: Readonly<Record<string, ArchiveTagSpec>> = Object.freeze({
  a: pair(false, ['href', 'target', 'rel', 'download', 'hreflang', 'type', 'referrerpolicy']),
  abbr: pair(false),
  article: pair(true),
  aside: pair(true),
  audio: pair(true, ['src', 'controls', 'muted', 'loop', 'preload']),
  b: pair(false),
  bdi: pair(false),
  bdo: pair(false),
  blockquote: pair(true, ['var', 'title']),
  br: voidTag(false),
  caption: pair(true),
  cite: pair(false),
  code: pair(false),
  col: voidTag(true, ['span']),
  colgroup: pair(true, ['span'], ['col']),
  dd: pair(true),
  del: pair(false),
  details: pair(true, ['open']),
  div: pair(true),
  dl: pair(true, [], ['dt', 'dd']),
  dt: pair(true),
  em: pair(false),
  figcaption: pair(true),
  figure: pair(true),
  h1: pair(true),
  h2: pair(true),
  h3: pair(true),
  h4: pair(true),
  h5: pair(true),
  h6: pair(true),
  hr: voidTag(true),
  i: pair(false),
  iframe: pair(true, ['src', 'loading', 'allowfullscreen', 'width', 'height'], []),
  img: voidTag(false, ['src', 'alt', 'width', 'height', 'loading', 'decoding']),
  ins: pair(false),
  kbd: pair(false),
  li: pair(true, ['value']),
  mark: pair(false),
  ol: pair(true, ['start', 'reversed'], ['li']),
  p: pair(true),
  pre: pair(true),
  q: pair(false),
  rp: pair(false),
  rt: pair(false),
  ruby: pair(false),
  s: pair(false),
  samp: pair(false),
  section: pair(true),
  small: pair(false),
  source: voidTag(false, ['src', 'type']),
  span: pair(false),
  strong: pair(false),
  sub: pair(false),
  summary: pair(true),
  sup: pair(false),
  table: pair(true, [], ['caption', 'colgroup', 'thead', 'tbody', 'tfoot', 'tr']),
  tbody: pair(true, [], ['tr']),
  td: pair(true, ['colspan', 'rowspan']),
  tfoot: pair(true, [], ['tr']),
  th: pair(true, ['colspan', 'rowspan', 'scope']),
  thead: pair(true, [], ['tr']),
  time: pair(false, ['datetime']),
  tr: pair(true, [], ['td', 'th']),
  u: pair(false),
  ul: pair(true, [], ['li']),
  var: pair(false),
  video: pair(true, ['src', 'poster', 'controls', 'muted', 'loop', 'preload', 'width', 'height']),
  wbr: voidTag(false),
})

const tableContainers = new Set(['table', 'colgroup', 'thead', 'tbody', 'tfoot', 'tr'])
// These child lists also constrain where each child can occur, including at the document root.
const listAndTableChildren = new Set([... tableContainers, 'ul', 'ol', 'dl'].flatMap(tag => nativeArchiveTags[tag]!.children!))

const slotCards = {
  'file-card': card(false, ['src', 'alt']),
  'iframe-card': card(false, ['src', 'width', 'height']),
  'image-card': card(false, ['src', 'alt']),
  'link-card': card(false, ['src']),
  'story-card': card(false, ['src']),
}
export const archiveCardTags: ReadonlySet<string> = new Set(Object.keys(slotCards))

export const archiveTags: Readonly<Record<string, ArchiveTagSpec>> = Object.freeze({
  ... nativeArchiveTags,
  carousel: pair(false),
  good: pair(false),
  ... slotCards,
})

const paragraphParents = new Set([
  'a', 'article', 'aside', 'blockquote', 'carousel', 'dd', 'details', 'div', 'figcaption', 'figure', 'file-card', 'good', 'image-card',
  'iframe-card', 'li', 'link-card', 'section', 'story-card', 'td', 'th',
])

export function canContainParagraph(tag?: string): boolean {
  return tag === undefined || paragraphParents.has(tag)
}

const globalAttrs = new Set(['id', 'class', 'title', 'lang', 'dir', 'aria-label', 'aria-hidden'])
const booleanAttrs = new Set(['allowfullscreen', 'controls', 'loop', 'muted', 'open', 'reversed'])
const requiredSources = new Set([... archiveCardTags, 'iframe', 'img', 'source'])
const textNodes = new Set(['Text', 'EntityReference', 'CharacterReference', 'InvalidEntity'])
const phrasingParents = new Set(['dt', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'pre', 'summary'])

export interface SourceRange {
  from: number
  to: number
}

export interface ArchiveSourceEdit extends SourceRange {
  insert: string
}

export interface ArchiveDiagnostic extends SourceRange {
  code?: ArchiveDiagnosticCode
  /** The source line that can carry a suppression when the diagnostic is inside a YAML scalar. */
  suppressionFrom?: number
  severity: 'error' | 'warning'
  source: 'front-matter' | 'html' | 'schema' | 'reference' | 'format'
  message: string
  fix?: readonly ArchiveSourceEdit[]
}

export interface ArchiveMeta {
  title: string
  labels?: readonly string[]
  time?: string
  desc?: string
  cover?: string
}

type UrlUse = 'attachment' | 'link' | 'media' | 'iframe' | 'iframe-card' | 'story'

export function isArchiveUrl(value: string, use: UrlUse, allowReferences = true): boolean {
  if (use === 'iframe' || use === 'iframe-card')
    return archiveIframeUrl(value) !== null
  if (use === 'story')
    return allowReferences && parseArchiveReference(value)?.scheme === 'content'
  if (allowReferences && archiveProtocol(value)) {
    const reference = parseArchiveReference(value)
    return reference?.scheme === 'att' || (reference?.scheme === 'content' && use === 'link')
  }
  // Keep legacy URLs parseable so an unsupported link doesn't hide an entire published archive.
  return use !== 'attachment' && nativeWebUrl(value, use, true) !== null
}

function dateKey(value: string) {
  const match = /^(\d{4})\/(\d{1,2})(?:\/(\d{1,2}))?$/.exec(value)
  if (! match)
    return undefined
  const year = Number(match[1])
  const month = Number(match[2])
  const day = match[3] === undefined ? 1 : Number(match[3])
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const lastDay = month === 2 ? (leap ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > lastDay)
    return undefined
  return { value: year * 10_000 + month * 100 + day, hasDay: match[3] !== undefined }
}

function validEventTime(value: string) {
  const parts = value.split('~').map(part => part.trim())
  const start = dateKey(parts[0]!)
  if (parts.length === 1)
    return start !== undefined
  const end = dateKey(parts[1]!)
  return parts.length === 2 && start && end && start.hasDay === end.hasDay && start.value <= end.value
}

const frontMatterKeys = new Set(['title', 'labels', 'time', 'desc', 'cover'])

function unavailableReference(value: string, tag: string, attribute: string, check?: ArchiveReferenceCheck) {
  if (! check)
    return undefined
  const reference = parseArchiveReference(value)
  if (reference && check(reference, { tag, attribute }) === false) {
    return reference.scheme === 'att'
      ? { code: 'W05', message: '附件引用无法解析' } as const
      : { code: 'W06', message: '档案引用无法解析' } as const
  }
}

function readMeta(fm: FrontMatter, diagnostics: ArchiveDiagnostic[], checkReference?: ArchiveReferenceCheck): ArchiveMeta | null {
  if (fm.status !== 'complete')
    return null
  const values = new Map<string, string>()
  let labels: readonly string[] | undefined
  let cover: string | undefined
  const fieldIssue = (field: FrontMatterField, code: ArchiveDiagnosticCode, message: string) => {
    diagnostics.push({ ... frontMatterValueRange(field), source: 'front-matter', severity: 'error', code, message })
  }

  for (const field of fm.fields) {
    const { name, value } = field
    if (! frontMatterKeys.has(name)) {
      diagnostics.push({ from: field.nameFrom, to: field.nameTo, source: 'front-matter', severity: 'error', code: 'E18', message: `未知的摘要字段 ${name}` })
      continue
    }
    if (name === 'labels') {
      if (Array.isArray(value))
        labels = value
      continue
    }
    if (typeof value !== 'string')
      continue
    values.set(name, value)
    if (name === 'title' && ! validArchiveTitle(value)) {
      if (value)
        fieldIssue(field, 'E21', '标题含有不支持的字符或首尾空白')
      else
        fieldIssue(field, 'E20', '标题不能为空')
    }
    if (name === 'time' && value && ! validEventTime(value))
      fieldIssue(field, 'E22', '请用 年/月 或 年/月/日，同一精度的日期可用 ~ 连接')
    if (name === 'cover' && value) {
      let warning: { code: ArchiveDiagnosticCode, message: string } | undefined
      if (/^!\[/.test(value) || ! isArchiveUrl(value, 'media')) {
        if (archiveProtocol(value))
          warning = { code: 'W04', message: '封面请填写一条有效的图片链接' }
        else
          fieldIssue(field, 'E23', '封面请填写一条图片链接')
      }
      else {
        cover = value
        warning = unavailableReference(value, 'front-matter', name, checkReference)
      }
      if (warning) {
        diagnostics.push({ ... frontMatterValueRange(field), ... (field.blockContent ? { suppressionFrom: field.valueFrom } : {}),
          source: 'reference', severity: 'warning', ... warning })
      }
    }
  }

  const title = values.get('title')
  if (! fm.fields.some(field => field.name === 'title') && ! fm.diagnostics.some(issue => issue.severity === 'error'))
    diagnostics.push({ from: fm.headerFrom, to: fm.headerFrom + 3, source: 'front-matter', severity: 'error', code: 'E19', message: 'Front Matter 需要填写 title' })
  if (! title || diagnostics.some(issue => issue.source === 'front-matter' && issue.severity === 'error'))
    return null

  return { title, labels, time: values.get('time') || undefined, desc: values.get('desc') || undefined, cover }
}

export interface ArchiveAttribute extends SourceRange {
  name: string
  valueFrom?: number
  valueTo?: number
}

export interface ArchiveTextNode extends SourceRange {
  type: 'text'
  text: string
}

export interface ArchiveElement extends SourceRange {
  type: 'element'
  tag: string
  attrs: Readonly<Record<string, string>>
  attributes: readonly ArchiveAttribute[]
  children: readonly ArchiveNode[]
  openFrom: number
  openTo: number
  openName: SourceRange
  closeFrom?: number
  closeTo?: number
  closeName?: SourceRange
}

export type ArchiveNode = ArchiveTextNode | ArchiveElement

export interface ArchiveDocument {
  frontMatter: FrontMatter
  meta: ArchiveMeta | null
  nodes: readonly ArchiveNode[]
  diagnostics: readonly ArchiveDiagnostic[]
  suppressions?: ArchiveSuppressions
  structureValid: boolean
}

function urlUse(tag: string, name: string): UrlUse | undefined {
  if (name === 'href' || (tag === 'link-card' && name === 'src'))
    return 'link'
  if (name !== 'src' && name !== 'poster')
    return undefined
  if (tag === 'file-card')
    return 'attachment'
  if (tag === 'story-card')
    return 'story'
  if (tag === 'iframe' || tag === 'iframe-card')
    return tag
  return 'media'
}

export function parseArchiveFrontMatter(source: string, { checkReference, lintFormatting = true }: { checkReference?: ArchiveReferenceCheck, lintFormatting?: boolean } = {}) {
  const frontMatter = splitFrontMatter(source, lintFormatting)
  const diagnostics = [... frontMatter.diagnostics]
  const meta = readMeta(frontMatter, diagnostics, checkReference)
  return { frontMatter, diagnostics, meta }
}

export function parseArchive(source: string, options: { tree?: Tree, checkReference?: ArchiveReferenceCheck, lintFormatting?: boolean } = {}): ArchiveDocument {
  const { lintFormatting = true } = options
  const { frontMatter, diagnostics, meta } = parseArchiveFrontMatter(source, options)
  const body = source.slice(frontMatter.bodyFrom)
  const offset = frontMatter.bodyFrom
  const tree = body ? options.tree?.length === body.length ? options.tree : archiveHtmlParser.parse(body) : undefined
  let indentation: ReturnType<typeof sourceIndentation> | undefined
  const normalizedPre = lintFormatting ? new Map<number, ArchiveElement>() : undefined
  let tagRecovery: ReturnType<typeof collectTagRecovery> | undefined
  let structureValid = frontMatter.status !== 'unclosed'

  function position(node: SourceRange): SourceRange {
    return { from: node.from + offset, to: node.to + offset }
  }

  function raw(node: SourceRange) {
    return body.slice(node.from, node.to)
  }

  function getTagRecovery() {
    return tagRecovery ??= collectTagRecovery(tree!, body, tag => archiveTags[tag]?.kind === 'void')
  }

  function report(node: SourceRange, code: ArchiveDiagnosticCode, message: string, category: ArchiveDiagnostic['source'] = 'html') {
    const severity = code.startsWith('W') ? 'warning' : 'error'
    diagnostics.push({ ... position(node), code, message, severity, source: category })
    if (category === 'html')
      structureValid = false
  }

  function readAttributes(open: SyntaxNode, tag: string, spec: ArchiveTagSpec | undefined) {
    const attributes: ArchiveAttribute[] = []
    const attrs: Record<string, string> = {}
    const seen = new Set<string>()
    for (const item of open.getChildren('Attribute')) {
      const nameNode = item.getChild('AttributeName')
      if (! nameNode)
        continue
      const name = raw(nameNode).toLowerCase()
      const quoted = item.getChild('AttributeValue')
      const unquoted = item.getChild('UnquotedAttributeValue')
      const valueNode = quoted ?? unquoted
      const rawValue = valueNode ? raw(valueNode) : ''
      const quote = quoted && /^['"]/.test(rawValue) ? 1 : 0
      const closedQuote = quote && rawValue.length >= 2 && rawValue[0] === rawValue.at(- 1) ? 1 : 0
      const valueFrom = valueNode ? valueNode.from + offset + quote : undefined
      const valueTo = valueNode ? valueNode.to + offset - closedQuote : undefined
      attributes.push({ ... position(item), name, valueFrom, valueTo })

      if (! spec)
        continue
      if (seen.has(name)) {
        report(item, 'E37', `属性 ${name} 重复`, 'schema')
        continue
      }
      seen.add(name)
      if (! globalAttrs.has(name) && ! spec.attrs.includes(name)) {
        report(item, 'E38', `<${tag}> 不支持属性 ${name}`, 'schema')
        continue
      }
      if (! valueNode && ! booleanAttrs.has(name) && ! (tag === 'a' && name === 'download')) {
        const warning = tag === 'td' || tag === 'th' ? tableSpanValueWarning(name) : undefined
        if (! warning) {
          report(item, 'E39', `属性 ${name} 需要值`, 'schema')
          continue
        }
        if (lintFormatting)
          report(item, name === 'colspan' ? 'W13' : 'W14', warning, 'schema')
      }
      const value = decodeHTMLAttribute(rawValue.slice(quote, rawValue.length - closedQuote))
      if (tag === 'blockquote' && name === 'var' && ! isArchiveQuoteVariant(value)) {
        const range = valueNode ? { from: valueNode.from + quote, to: valueNode.to - closedQuote } : item
        report(range, 'E53', `<blockquote> 的 var 只能是 ${archiveQuoteVariants.join('、')}`, 'schema')
        continue
      }
      const use = urlUse(tag, name)
      const cardSource = name === 'src' && archiveCardTags.has(tag)
      if (use && ! (tag === 'a' && name === 'href' && value === '') && ! isArchiveUrl(value, use, cardSource)) {
        const trimmed = value.trim()
        const protocol = archiveProtocol(trimmed)
        const allowedForm = protocol || (use === 'iframe-card' && (! trimmed || /^https?:/i.test(trimmed)))
        const range = valueNode ? { from: valueNode.from + quote, to: valueNode.to - closedQuote } : item
        if (protocol && ! cardSource)
          report(range, 'W07', `<${tag}> 的 ${name} 需要普通网址，${protocol}:// 引用请写在卡片的 src 中`, 'reference')
        else if (use === 'attachment')
          report(range, allowedForm ? 'W08' : 'E42', `属性 ${name} 需要有效的附件链接`, 'reference')
        else if (use === 'story')
          report(range, allowedForm ? 'W07' : 'E41', '档案卡片的 src 需要有效的 content:// 档案引用', 'reference')
        else if (use === 'iframe' || use === 'iframe-card')
          report(range, allowedForm ? 'W09' : 'E43', `请在 ${name} 中填写受支持的嵌入地址`, 'reference')
        else
          report(range, allowedForm ? 'W07' : 'E41', `属性 ${name} 需要有效的链接`, 'reference')
        continue
      }
      const warning = cardSource && unavailableReference(value, tag, name, options.checkReference)
      if (warning) {
        const range = valueNode ? { from: valueNode.from + quote, to: valueNode.to - closedQuote } : item
        report(range, warning.code, warning.message, 'reference')
      }
      attrs[name] = value
    }
    if (requiredSources.has(tag) && ! seen.has('src'))
      report(open, 'E40', `<${tag}> 需要 src 属性`, 'reference')
    return { attrs, attributes }
  }

  function disallowedTextRange(firstText: SyntaxNode, range: SourceRange, inTable: boolean): SourceRange {
    const nonWhitespace = inTable ? /[^\t\n\f\r ]/u : /\S/u
    let from: number | undefined
    let to = range.to
    for (let node: SyntaxNode | null = firstText; node && node.from < range.to; node = node.nextSibling) {
      const input = raw(node)
      const decoded = decodeHTML(input)
      const first = decoded.search(nonWhitespace)
      if (first === - 1)
        continue
      from ??= input === decoded ? node.from + first : node.from
      to = node.to
      // Keep the authored token whole when an entity expands into visible content.
      if (input === decoded) {
        while (! nonWhitespace.test(body[to - 1]!))
          to --
      }
    }
    return { from: from ?? range.from, to }
  }

  function project(container: SyntaxNode, parent: string | undefined, inline: boolean, depth: number): ArchiveNode[] {
    const result: ArchiveNode[] = []
    let firstText: SyntaxNode | undefined
    let textEnd = 0

    function appendText() {
      if (! firstText)
        return
      const textRange = { from: firstText.from, to: textEnd }
      const text = decodeHTML(raw(textRange))
      const childrenOnly = parent !== undefined && archiveTags[parent]?.children !== undefined
      const inTable = parent !== undefined && tableContainers.has(parent)
      // The HTML parser moves non-ASCII whitespace out of table structure just like visible text.
      if (childrenOnly && (inTable ? ! htmlWhitespaceOnly.test(text) : text.trim())) {
        report(disallowedTextRange(firstText, textRange, inTable), 'E36', `<${parent}> 的文字须放在相应子标签内`, 'schema')
      }
      else {
        // SSR emits these layout characters literally; browser input preprocessing normalizes their line endings.
        const rendered = childrenOnly ? text.replace(/\r\n?/gu, '\n') : text
        result.push({ type: 'text', text: rendered, ... position(textRange) })
      }
      firstText = undefined
    }

    for (let node = container.firstChild; node; node = node.nextSibling) {
      if (textNodes.has(node.name)) {
        // A recovered entity token can swallow real markup. Treat it as an uncertain boundary.
        if (node.name !== 'Text' && raw(node).includes('<')) {
          appendText()
          report(node, 'E32', '无法确认字符实体与标签的边界')
          continue
        }
        firstText ??= node
        textEnd = node.to
        continue
      }
      appendText()
      if (node.name === 'Element') {
        const element = readElement(node, parent, inline, depth)
        if (element)
          result.push(element)
      }
      else if (node.name === 'DoctypeDecl' || node.name === 'ProcessingInst') {
        report(node, 'E33', '正文只接受 HTML 片段', 'schema')
      }
    }
    appendText()
    return result
  }

  function readElement(node: SyntaxNode, parent: string | undefined, inline: boolean, depth: number): ArchiveElement | undefined {
    const open = node.getChild('OpenTag') ?? node.getChild('SelfClosingTag')
    const openName = open?.getChild('TagName')
    if (! open || ! openName) {
      report(node, 'E27', '无法确认开标签')
      return undefined
    }
    if (depth >= 256) {
      report(open, 'E31', '标签嵌套过深')
      return undefined
    }

    const tag = raw(openName).toLowerCase()
    const spec = Object.hasOwn(archiveTags, tag) ? archiveTags[tag] : undefined
    const close = node.getChild('CloseTag')
    const closeName = close?.getChild('TagName')
    const matching = close && closeName && raw(closeName).toLowerCase() === tag && close.getChild('EndTag')
      ? { ... position(close), name: position(closeName) }
      : undefined
    const selfClosing = open.name === 'SelfClosingTag'
    if (! open.getChild('EndTag') && ! open.getChild('SelfClosingEndTag'))
      report(open, 'E25', '开标签尚未写完')
    if (! selfClosing && ! matching) {
      const trigger = getTagRecovery().openings.get(open.from)
      if (trigger)
        report(trigger.node, 'E35', `<${trigger.tag}> 不能放在 <${tag}> 内，HTML 解析会在此处提前结束 <${tag}>。请将它移到 <${tag}> 外`)
      else if (trigger === undefined)
        report(open, 'E28', `<${tag}> 缺少配对的 </${tag}>`)
    }
    if (spec?.kind === 'pair' && selfClosing)
      report(open, 'E29', `<${tag}> 需要成对书写`)
    if (spec?.kind === 'self-closing' && ! open.getChild('SelfClosingEndTag'))
      report(open, 'E30', `<${tag}> 需要用 /> 结束`)
    if (! spec) {
      report(openName, 'E34', `不支持标签 <${tag}>`, 'schema')
      project(node, tag, inline, depth + 1)
      return undefined
    }

    const parentSpec = parent ? archiveTags[parent] : undefined
    const allowedChild = parentSpec?.children?.includes(tag) ?? ! listAndTableChildren.has(tag)
    const misplacedSource = tag === 'source' && parent !== 'audio' && parent !== 'video'
    const allowed = allowedChild && ! misplacedSource && (! inline || ! spec.block)
    if (! allowed) {
      const message = misplacedSource
        ? '<source> 须直接放在 <audio> 或 <video> 内。需要遮盖时，请用 <good> 包住整个播放器'
        : `<${tag}> 不能直接出现在此处`
      report(open, 'E35', message, 'schema')
    }
    const children = project(node, tag, inline || phrasingParents.has(tag) || (! spec.block && ! archiveFlowWrappers.has(tag)), depth + 1)
    const { attrs, attributes } = readAttributes(open, tag, spec)
    const opener = position(open)

    if (! allowed)
      return undefined
    const element: ArchiveElement = {
      ... position(node),
      type: 'element',
      tag,
      attrs,
      attributes,
      children,
      openFrom: opener.from,
      openTo: opener.to,
      openName: position(openName),
      closeFrom: matching?.from,
      closeTo: matching?.to,
      closeName: matching?.name,
    }
    if (tag !== 'pre')
      return element
    // Code block normalization determines the rendered text in both modes.
    const normalized = normalizePreLayout(source, element, lintFormatting
      ? (from, to, spaces) => diagnostics.push({ from, to, severity: 'warning', source: 'format', code: 'W20', message: `代码块内容至少缩进 ${spaces} 个空格` })
      : undefined, indentation ??= sourceIndentation(source, offset, tree))
    if (normalized !== element)
      normalizedPre?.set(element.openFrom, normalized)
    return normalized
  }

  tree?.iterate({
    enter(node) {
      if (node.type.isError) {
        report(node, 'E24', 'HTML 标签、属性或注释不完整')
      }
      else if (node.name === 'IncompleteTag' || node.name === 'IncompleteCloseTag') {
        report(node, 'E25', '标签尚未写完')
      }
      else if (node.name === 'MismatchedCloseTag') {
        const { closings, voidClosings } = getTagRecovery()
        const tag = voidClosings.get(node.from)
        if (tag) {
          report(node, 'E26', `<${tag}> 是空元素，请删除闭标签 </${tag}>`)
        }
        else if (! closings.has(node.from)) {
          report(node, 'E26', '闭标签找不到配对的开标签')
        }
      }
    },
  })
  const nodes = tree ? project(tree.topNode, undefined, false, 0) : []
  let allDiagnostics = diagnostics
  if (lintFormatting) {
    const sourceIssues = lintSourceFormat(source, offset, tree, structureValid, frontMatter.literalRanges, indentation)
    allDiagnostics = diagnostics.concat(
      sourceIssues,
      tree && structureValid ? lintTagLayout(source, tree, offset, archiveTags, normalizedPre) : [],
      lintCardSpacing(nodes, archiveTags),
      lintProseSpacing(source, nodes, archiveTags, sourceIssues),
      lintTableSpans(nodes, diagnostics),
    )
  }
  allDiagnostics.sort((left, right) => left.from - right.from || left.to - right.to)
  return { frontMatter, meta, nodes, diagnostics: allDiagnostics, structureValid }
}

export type PublicArchiveNode
  = | { type: 'redacted' }
    | { type: 'text', text: string }
    | { type: 'element', tag: string, attrs: Readonly<Record<string, string>>, children: readonly PublicArchiveNode[] }

export interface PublicArchive {
  meta: ArchiveMeta
  nodes: readonly PublicArchiveNode[]
}

function projectPublicNode(node: ArchiveNode): PublicArchiveNode {
  if (node.type === 'text')
    return { type: 'text', text: node.text }
  if (node.tag === 'good')
    return { type: 'redacted' }
  return { type: 'element', tag: node.tag, attrs: { ... node.attrs }, children: node.children.map(projectPublicNode) }
}

/** Only pass the result of a fresh parse of the archive source to this projection. */
export function publicArchive(document: ArchiveDocument): PublicArchive | null {
  if (! document.meta || ! document.structureValid || document.diagnostics.some(issue => issue.severity === 'error'))
    return null
  const meta = { ... document.meta }
  if (meta.labels)
    meta.labels = [... meta.labels]
  return { meta, nodes: document.nodes.map(projectPublicNode) }
}
