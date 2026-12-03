import type { SyntaxNode, Tree } from '@lezer/common'
import type { FrontMatter, FrontMatterField } from './front-matter.ts'
import type { ArchiveReferenceCheck } from './references.ts'
import { parser } from '@lezer/html'
import { decodeHTML, decodeHTMLAttribute } from 'entities'
import { lintCardSpacing } from './card-spacing.ts'
import { splitFrontMatter } from './front-matter.ts'
import { normalizePreLayout } from './pre-layout.ts'
import { lintProseSpacing } from './prose-spacing.ts'
import { archiveProtocol, parseArchiveReference, validArchiveTitle } from './references.cutover-20261130.ts'
import { lintSourceFormat } from './source-format.ts'
import { lintTableSpans, tableSpanValueWarning } from './table-spans.ts'
import { lintTagLayout } from './tag-layout.ts'

export type { FrontMatter, FrontMatterBoundary, FrontMatterField, FrontMatterScalar } from './front-matter.ts'
export { scanFrontMatter, splitFrontMatter } from './front-matter.ts'

export const archiveHtmlParser = parser.configure({ dialect: 'selfClosing' })

export interface ArchiveTagSpec {
  kind: 'pair' | 'void' | 'self-closing'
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

export const nativeArchiveTags: Readonly<Record<string, ArchiveTagSpec>> = Object.freeze({
  a: pair(false, ['href']),
  abbr: pair(false),
  article: pair(true),
  aside: pair(true),
  audio: pair(true, ['src', 'controls', 'muted', 'loop', 'preload']),
  b: pair(false),
  bdi: pair(false),
  bdo: pair(false),
  blockquote: pair(true),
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

export const archiveTags: Readonly<Record<string, ArchiveTagSpec>> = Object.freeze({
  ... nativeArchiveTags,
  'carousel': pair(false),
  'file-card': { kind: 'self-closing', block: false, attrs: ['src'] },
  'good': pair(false),
  'iframe-card': pair(true, ['src', 'width', 'height']),
  'image-card': pair(false, ['src', 'alt']),
  'link-card': pair(false, ['src']),
})

const paragraphParents = new Set([
  'article', 'aside', 'blockquote', 'carousel', 'dd', 'details', 'div', 'figcaption', 'figure', 'good', 'image-card',
  'iframe-card', 'li', 'link-card', 'section', 'td', 'th',
])

export function canContainParagraph(tag?: string): boolean {
  return tag === undefined || paragraphParents.has(tag)
}

const globalAttrs = new Set(['id', 'class', 'title', 'lang', 'dir', 'aria-label', 'aria-hidden'])
const booleanAttrs = new Set(['allowfullscreen', 'controls', 'loop', 'muted', 'open', 'reversed'])
const requiredSources = new Set(['file-card', 'iframe', 'iframe-card', 'image-card', 'img', 'link-card', 'source'])
const textNodes = new Set(['Text', 'EntityReference', 'CharacterReference', 'InvalidEntity'])
const phrasingParents = new Set(['dt', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'pre', 'summary'])
const transparentParents = new Set(['carousel', 'good', 'image-card', 'link-card'])

export interface SourceRange {
  from: number
  to: number
}

export interface ArchiveSourceEdit extends SourceRange {
  insert: string
}

export interface ArchiveDiagnostic extends SourceRange {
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

type UrlUse = 'attachment' | 'link' | 'media' | 'iframe' | 'iframe-card'

const forbiddenUrlChars = /[\s\p{Cc}\\<>]/u

export function archiveIframeUrl(value: string, allowAlias = false): string | null {
  if (forbiddenUrlChars.test(value))
    return null
  const source = allowAlias ? value.replace(/^iframe:\/\//i, 'https://') : value
  if (! /^https:\/\/[^/]/i.test(source))
    return null
  try {
    const url = new URL(source)
    if (url.origin === 'https://player.bilibili.com' && url.pathname === '/player.html' && ! url.username && ! url.password)
      return url.href
  }
  catch { /* Invalid URLs render as a placeholder. */ }
  return null
}

export function isArchiveUrl(value: string, use: UrlUse): boolean {
  if (use === 'iframe' || use === 'iframe-card')
    return archiveIframeUrl(value, use === 'iframe-card') !== null
  if (archiveProtocol(value)) {
    const reference = parseArchiveReference(value)
    return reference?.scheme === 'att' || (reference?.scheme === 'content' && use === 'link')
  }
  if (use === 'attachment' || ! value || forbiddenUrlChars.test(value) || value.startsWith('//'))
    return false
  if (/^(?:mailto|tel):.+/i.test(value))
    return use === 'link'

  try {
    const url = new URL(value, 'https://archive.invalid/')
    return (url.protocol === 'https:' || url.protocol === 'http:') && ! url.username && ! url.password
  }
  catch {
    return false
  }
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
  if (reference && check(reference, { tag, attribute }) === false)
    return reference.scheme === 'att' ? '附件引用无法解析' : '档案引用无法解析'
}

function readMeta(fm: FrontMatter, diagnostics: ArchiveDiagnostic[], checkReference?: ArchiveReferenceCheck): ArchiveMeta | null {
  if (fm.status !== 'complete')
    return null
  const values = new Map<string, string>()
  let labels: readonly string[] | undefined
  let cover: string | undefined
  const fieldIssue = (field: FrontMatterField, message: string) => {
    diagnostics.push({ from: field.valueFrom, to: field.valueTo, source: 'front-matter', severity: 'error', message })
  }

  for (const field of fm.fields) {
    const { name, value } = field
    if (! frontMatterKeys.has(name)) {
      diagnostics.push({ from: field.nameFrom, to: field.nameTo, source: 'front-matter', severity: 'error', message: `未知的摘要字段 ${name}` })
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
    if (name === 'title' && ! validArchiveTitle(value))
      fieldIssue(field, value ? '标题含有不支持的字符或首尾空白' : '标题不能为空')
    if (name === 'desc' && /[<>]/.test(value))
      fieldIssue(field, '说明需为纯文本')
    if (name === 'time' && value && ! validEventTime(value))
      fieldIssue(field, '请用 年/月 或 年/月/日，同一精度的日期可用 ~ 连接')
    if (name === 'cover' && value) {
      let warning: string | undefined
      if (/^!\[/.test(value) || ! isArchiveUrl(value, 'media')) {
        if (archiveProtocol(value))
          warning = '封面请填写一条有效的图片链接'
        else
          fieldIssue(field, '封面请填写一条图片链接')
      }
      else {
        cover = value
        warning = unavailableReference(value, 'front-matter', name, checkReference)
      }
      if (warning)
        diagnostics.push({ from: field.valueFrom, to: field.valueTo, source: 'reference', severity: 'warning', message: warning })
    }
  }

  const title = values.get('title')
  if (! fm.fields.some(field => field.name === 'title') && ! fm.diagnostics.some(issue => issue.severity === 'error'))
    diagnostics.push({ from: fm.headerFrom, to: fm.headerFrom + 3, source: 'front-matter', severity: 'error', message: 'Front Matter 需要填写 title' })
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
  structureValid: boolean
}

function urlUse(tag: string, name: string): UrlUse | undefined {
  if (name === 'href' || (tag === 'link-card' && name === 'src'))
    return 'link'
  if (name !== 'src' && name !== 'poster')
    return undefined
  if (tag === 'file-card')
    return 'attachment'
  if (tag === 'iframe' || tag === 'iframe-card')
    return tag
  return 'media'
}

export function parseArchive(source: string, options: { tree?: Tree, checkReference?: ArchiveReferenceCheck } = {}): ArchiveDocument {
  const frontMatter = splitFrontMatter(source)
  const diagnostics = [... frontMatter.diagnostics]
  const meta = readMeta(frontMatter, diagnostics, options.checkReference)
  const body = source.slice(frontMatter.bodyFrom)
  const offset = frontMatter.bodyFrom
  let structureValid = frontMatter.status !== 'unclosed'

  function position(node: SourceRange): SourceRange {
    return { from: node.from + offset, to: node.to + offset }
  }

  function raw(node: SourceRange) {
    return body.slice(node.from, node.to)
  }

  function report(node: SourceRange, message: string, category: ArchiveDiagnostic['source'] = 'html', severity: ArchiveDiagnostic['severity'] = 'error') {
    diagnostics.push({ ... position(node), message, severity, source: category })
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
        report(item, `属性 ${name} 重复`, 'schema')
        continue
      }
      seen.add(name)
      if (! globalAttrs.has(name) && ! spec.attrs.includes(name)) {
        report(item, `<${tag}> 不支持属性 ${name}`, 'schema')
        continue
      }
      if (! valueNode && ! booleanAttrs.has(name)) {
        const warning = tag === 'td' || tag === 'th' ? tableSpanValueWarning(name) : undefined
        if (! warning) {
          report(item, `属性 ${name} 需要值`, 'schema')
          continue
        }
        report(item, warning, 'schema', 'warning')
      }
      const value = decodeHTMLAttribute(rawValue.slice(quote, rawValue.length - closedQuote))
      const use = urlUse(tag, name)
      if (use && ! isArchiveUrl(value, use)) {
        const trimmed = value.trim()
        const protocol = archiveProtocol(trimmed)
        const iframe = use === 'iframe' || use === 'iframe-card'
        const allowedForm = protocol || (use === 'iframe-card' && (! trimmed || /^https?:/i.test(trimmed)))
        const message = protocol === 'iframe' && use !== 'iframe-card'
          ? 'iframe:// 链接请用于 <iframe-card> 的 src 属性'
          : `属性 ${name} 需要有效的${use === 'attachment' ? '附件' : iframe ? '哔哩哔哩播放器' : ''}链接`
        const range = valueNode ? { from: valueNode.from + quote, to: valueNode.to - closedQuote } : item
        report(range, message, 'reference', allowedForm ? 'warning' : 'error')
        continue
      }
      const warning = use && unavailableReference(value, tag, name, options.checkReference)
      if (warning) {
        const range = valueNode ? { from: valueNode.from + quote, to: valueNode.to - closedQuote } : item
        report(range, warning, 'reference', 'warning')
      }
      attrs[name] = value
    }
    if (requiredSources.has(tag) && ! seen.has('src'))
      report(open, `<${tag}> 需要 src 属性`, 'reference')
    return { attrs, attributes }
  }

  function project(container: SyntaxNode, parent: string | undefined, inline: boolean, depth: number): ArchiveNode[] {
    const result: ArchiveNode[] = []
    let textRange: SourceRange | undefined

    function appendText() {
      if (! textRange)
        return
      const text = decodeHTML(raw(textRange))
      const allowedChildren = parent ? archiveTags[parent]?.children : undefined
      if (allowedChildren && text.trim())
        report(textRange, `<${parent}> 的文字须放在相应子标签内`, 'schema')
      else
        result.push({ type: 'text', text, ... position(textRange) })
      textRange = undefined
    }

    for (let node = container.firstChild; node; node = node.nextSibling) {
      if (textNodes.has(node.name)) {
        // A recovered entity token can swallow real markup. Treat it as an uncertain boundary.
        if (node.name !== 'Text' && raw(node).includes('<')) {
          appendText()
          report(node, '无法确认字符实体与标签的边界')
          continue
        }
        textRange = { from: textRange?.from ?? node.from, to: node.to }
        continue
      }
      appendText()
      if (node.name === 'Element') {
        const element = readElement(node, parent, inline, depth)
        if (element)
          result.push(element)
      }
      else if (node.name === 'DoctypeDecl' || node.name === 'ProcessingInst') {
        report(node, '正文只接受 HTML 片段', 'schema')
      }
    }
    appendText()
    return result
  }

  function readElement(node: SyntaxNode, parent: string | undefined, inline: boolean, depth: number): ArchiveElement | undefined {
    const open = node.getChild('OpenTag') ?? node.getChild('SelfClosingTag')
    const openName = open?.getChild('TagName')
    if (! open || ! openName) {
      report(node, '无法确认开标签')
      return undefined
    }
    if (depth >= 256) {
      report(open, '标签嵌套过深')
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
      report(open, '开标签尚未写完')
    if (! selfClosing && ! matching)
      report(open, `<${tag}> 缺少配对的 </${tag}>`)
    if (spec?.kind === 'pair' && selfClosing)
      report(open, `<${tag}> 需要成对书写`)
    if (spec?.kind === 'self-closing' && ! open.getChild('SelfClosingEndTag'))
      report(open, `<${tag}> 需要用 /> 结束`)
    if (! spec) {
      report(openName, `不支持标签 <${tag}>`, 'schema')
      project(node, tag, inline, depth + 1)
      return undefined
    }

    const parentSpec = parent ? archiveTags[parent] : undefined
    const allowed = (! parentSpec?.children || parentSpec.children.includes(tag)) && (! inline || ! spec.block)
    if (! allowed)
      report(open, `<${tag}> 不能直接出现在此处`, 'schema')
    const children = project(node, tag, inline || phrasingParents.has(tag) || (! spec.block && ! transparentParents.has(tag)), depth + 1)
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
    return tag === 'pre'
      ? normalizePreLayout(source, element, (from, to, spaces) => {
          diagnostics.push({ from, to, severity: 'warning', source: 'format', message: `代码块内容至少缩进 ${spaces} 个空格` })
        })
      : element
  }

  const tree = body ? options.tree?.length === body.length ? options.tree : archiveHtmlParser.parse(body) : undefined
  tree?.iterate({
    enter(node) {
      if (node.type.isError)
        report(node, 'HTML 标签、属性或注释不完整')
      else if (node.name === 'IncompleteTag' || node.name === 'IncompleteCloseTag')
        report(node, '标签尚未写完')
      else if (node.name === 'MismatchedCloseTag')
        report(node, '闭标签找不到配对的开标签')
    },
  })
  const nodes = tree ? project(tree.topNode, undefined, false, 0) : []
  const sourceIssues = lintSourceFormat(source, offset, tree, structureValid, frontMatter.literalRanges)
  const allDiagnostics = diagnostics.concat(
    sourceIssues,
    tree && structureValid ? lintTagLayout(source, tree, offset, archiveTags) : [],
    lintCardSpacing(nodes, archiveTags),
    lintProseSpacing(source, nodes, archiveTags, sourceIssues),
    lintTableSpans(nodes, diagnostics),
  )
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
