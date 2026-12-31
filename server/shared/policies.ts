import type { ArchiveDocument, ArchiveNode, LegalArchiveMeta } from '@stupig/stml'
import type { ArchiveDiagnosticCode } from '@stupig/stml/lint-codes'
import { isLegalTag, legalAddressAttribute, legalScopeFields, parseArchive, parseArchiveFrontMatter, legalTags as tags } from '@stupig/stml'
import { hasLegalVersion, parseStmlReference, requiresLegalVersion } from '@stupig/stml/id-references'
import { archiveLintMessage } from '@stupig/stml/lint-codes'
import { archiveAttachmentRoute } from '@stupig/stml/urls'
import { stringify } from 'yaml'
import * as z from 'zod'
import { projectContentHtml } from './content-html-view'
import { settings } from './settings'

export const policy_kinds = ['agreement', 'notice', 'document', 'sharing'] as const
export type PolicyKind = typeof policy_kinds[number]
export const policy_key = z.string().regex(/^[a-z][a-z0-9_]{1,47}$/)
export const policy_id = z.string().regex(/^[1-9]\d{0,19}$/).refine(id => id.length < 20 || id <= '18446744073709551615')
const limits = settings.app.content.kinds.legal
export const policy_source = z.string().max(limits.sourceMaxLength)
export const policy_publication_reason = z.string().trim().min(1, '请填写发布说明')
  .max(limits.changeSummaryMaxLength, `发布说明不能超过 ${limits.changeSummaryMaxLength} 个字符`)

// Snapshot reads validate the stored shape, independently of today's authoring limits.
export const stored_policy_text = z.strictObject({
  title: z.string(),
  summary: z.string(),
  source: z.string(),
  change_summary: z.string(),
  scope: z.strictObject({
    audience: z.string(), fields: z.string(),
    purpose: z.string(), retention: z.string(),
  }),
})
// The frozen content_engine_backfill migration imports this name.
export { stored_policy_text as policy_text }
export type PolicyText = z.infer<typeof stored_policy_text>
export const registration_terms = z.strictObject({
  version_id: policy_id, content_hash: z.string().regex(/^[a-f0-9]{64}$/), accepted: z.literal(true), submission_id: z.uuidv4(),
})
export const policy_answer = z.enum(['accepted', 'acknowledged', 'declined', 'withdrawn'])
export type PolicyDecision = z.infer<typeof policy_answer>
export const answer_names = { accepted: '已同意', acknowledged: '已知悉', declined: '已拒绝', withdrawn: '已撤回' } satisfies Record<PolicyDecision, string>
export const scope_names = { purpose: '用途', audience: '适用对象', fields: '涉及信息', retention: '保留方式' }

/** Public decisions and the admin simulator must agree on who is prompted. */
export function policy_choice_state(kind: PolicyKind, epoch: number | null, last: { answer: PolicyDecision | null, answered_epoch: number | null }) {
  const same = last.answered_epoch === epoch
  const off = kind === 'sharing' && (last.answer === 'declined' || last.answer === 'withdrawn')
  const valid = same && (last.answer === 'accepted' || last.answer === 'acknowledged')
  const settled = same && last.answer === 'declined'
  return { valid, pending: kind !== 'document' && ! valid && ! off && ! settled, off,
    paused: kind === 'sharing' && ! valid && last.answer === 'accepted' }
}

const prefix = '---\ntitle: 协议\n---\n'

const policy_scope = stored_policy_text.shape.scope
const empty_scope = { audience: '', fields: '', purpose: '', retention: '' }

export function new_policy_stml(kind: PolicyKind) {
  const { titleMaxLength, summaryMaxLength, scope } = limits
  function template(compact: boolean) {
    const sample = (text: string, short: string, max: number) => compact || text.length > max ? short : text
    const fields = ['---', `title: ${sample('新建协议', '题', titleMaxLength)}`]
    if (! compact)
      fields.push(`description: ${sample('协议说明', '述', summaryMaxLength)}`)
    if (kind !== 'document') {
      fields.push(
        `summary: ${sample('询问摘要', '摘', summaryMaxLength)}`,
        'scope:',
        `  purpose: ${sample('用途', '用', scope.purposeMaxLength)}`,
        `  fields: ${sample('涉及的信息', '项', scope.fieldsMaxLength)}`,
        `  audience: ${sample('适用对象', '人', scope.audienceMaxLength)}`,
        `  retention: ${sample('保留方式', '存', scope.retentionMaxLength)}`,
      )
    }
    return [... fields, '---', '', compact ? '<p>文</p>' : '<p>协议正文</p>', ''].join('\n')
  }
  const source = template(false)
  return source.length <= limits.sourceMaxLength ? source : template(true)
}

export function policy_stml_source(text: PolicyText) {
  const { title, summary, scope, source } = text
  return `---\n${stringify({ title, description: summary, summary, scope }, { lineWidth: 0, defaultStringType: 'QUOTE_DOUBLE' })}---\n${source}`
}

export class PolicySourceError extends Error {
  constructor(readonly from: number, readonly line: number, readonly column: number, readonly reason: string, readonly code: ArchiveDiagnosticCode, readonly source: string) {
    super(archiveLintMessage({ code, message: reason }))
  }
}

function policy_metadata({ meta, frontMatter }: ArchiveDocument<LegalArchiveMeta>, kind: PolicyKind) {
  const scope = meta && policy_scope.safeParse({ ... empty_scope, ... meta.scope })
  if (! meta || ! scope?.success)
    return { from: frontMatter.headerFrom, code: 'LE04' as const, reason: '请填写有效的协议摘要' }
  const summary = meta.summary ?? meta.description ?? ''
  if (kind !== 'document') {
    if (! summary.trim()) {
      const field = frontMatter.fields.find(field => field.name === (meta.summary === undefined ? 'description' : 'summary'))
      return { from: field?.valueFrom ?? frontMatter.yamlFrom, code: 'LE01' as const, reason: '请填写询问摘要（summary）' }
    }
    const missing = legalScopeFields.find(field => ! scope.data[field].trim())
    if (missing) {
      const field = frontMatter.fields.find(field => field.name === 'scope')
      const entry = field?.entries?.find(item => item.name === missing)
      return { from: entry?.from ?? field?.nameFrom ?? frontMatter.yamlFrom, code: 'LE02' as const, reason: `请填写${scope_names[missing]}（scope.${missing}）` }
    }
  }
  return { ... meta, summary, scope: scope.data }
}

export function policy_header_metadata(front_matter: string, kind: PolicyKind) {
  const document = parseArchive(front_matter, { kind: 'legal', legalLimits: limits, lintFormatting: false })
  const metadata = policy_metadata(document, kind)
  return 'title' in metadata ? metadata : null
}

export function parse_policy_draft(source: string, lintFormatting = false) {
  return parseArchive(source, { kind: 'legal', legalLimits: limits, lintFormatting })
}

export function parse_policy_stml(source: string, kind: PolicyKind, lintFormatting = false, publicationOrigin?: string) {
  if (! policy_source.safeParse(source).success)
    throw new PolicySourceError(0, 1, 1, `协议源码最多 ${limits.sourceMaxLength} 字符`, 'LE04', 'html')
  return validate_policy_document(source, kind, parse_policy_draft(source, lintFormatting), publicationOrigin)
}

export function parse_stored_policy(source: string, kind: PolicyKind, format = 3) {
  const options = { kind: 'legal', lintFormatting: false, historicalReferences: true } as const
  // Older publications embedded release notes. Preserve body offsets and the original source hash.
  let input = source
  if (format < 3) {
    const changes = parseArchiveFrontMatter(source, options).frontMatter.fields.find(field => field.name === 'changes')
    if (changes)
      input = source.slice(0, changes.from) + source.slice(changes.from, changes.to).replace(/[^\r\n]/g, ' ') + source.slice(changes.to)
  }
  return validate_policy_document(source, kind, parseArchive(input, options))
}

function validate_policy_document(source: string, kind: PolicyKind, document: ArchiveDocument<LegalArchiveMeta>, publicationOrigin?: string) {
  function fail(from: number, code: ArchiveDiagnosticCode, reason: string, category = 'html'): never {
    const lines = source.slice(0, from).split('\n')
    throw new PolicySourceError(from, lines.length, lines.at(- 1)!.length + 1, reason, code, category)
  }
  const error = document.diagnostics.find(d => d.severity === 'error')
  if (error)
    fail(error.from, error.code ?? 'LE04', error.message, error.source)
  const metadata = policy_metadata(document, kind)
  if (! ('title' in metadata))
    fail(metadata.from, metadata.code, metadata.reason, 'front-matter')
  let readable = false
  function visit(nodes: readonly ArchiveNode[], depth: number) {
    for (const node of nodes) {
      if (node.type === 'text') {
        readable ||= Boolean(node.text.trim())
        continue
      }
      const attribute = legalAddressAttribute(node.tag)
      if (depth > 32)
        fail(node.from, 'LE12', '协议正文嵌套过深')
      if (! isLegalTag(node.tag))
        fail(node.from, 'LE10', '协议正文不支持此标签')
      if (node.attributes.some(attr => attr.name !== attribute))
        fail(node.from, 'LE11', '协议正文不支持此属性')
      if (attribute) {
        const address = node.attrs[attribute] ?? ''
        const address_from = node.attributes.find(attr => attr.name === attribute)?.valueFrom ?? node.from
        // Keep historical evidence and cache repair independent of today's site origin.
        if (publicationOrigin) {
          const url = URL.parse(address)
          if (url && url.origin === new URL(publicationOrigin).origin) {
            let route
            try {
              route = archiveAttachmentRoute(url.pathname)
            }
            catch {
              fail(address_from, 'E41', '链接路径编码无效')
            }
            if (route !== undefined)
              fail(address_from, 'LE09', '站内附件直链无法按版本还原，请使用 att-id:// 引用本协议附件')
          }
        }
        const ref = node.tag !== 'a' && parseStmlReference(address)
        if (ref) {
          if (requiresLegalVersion('legal') && ref.scheme === 'legal' && ! hasLegalVersion(ref))
            fail(address_from, 'LE06', '协议正文中的协议引用需指定版号或 /latest')
          if (node.tag === 'content-card' && ref.scheme !== 'legal')
            fail(address_from, 'LE07', '协议内容卡片只接受协议引用')
          if ((node.tag === 'file-card' || node.tag === 'image-card') && ref.scheme !== 'att')
            fail(address_from, 'LE07', '文件和图片卡片只接受本协议附件')
          readable = true
        }
        else if ((node.tag !== 'a' && node.tag !== 'link-card') || ! is_public_https(address)) {
          // The parser omits malformed addresses from attrs. Keep its field-specific explanation.
          const issue = document.diagnostics.find(d => d.from === address_from && (d.code === 'W07' || d.code === 'W08'))
          if (issue)
            fail(address_from, 'E41', issue.message, 'reference')
          fail(address_from, 'LE08', '请使用公开的 HTTPS 链接')
        }
      }
      visit(node.children, depth + 1)
    }
  }
  visit(document.nodes, 0)
  if (! readable)
    fail(document.nodes.find(node => node.type === 'element')?.from ?? document.frontMatter.bodyFrom, 'LE05', '请填写有效的协议正文')
  // 发布说明由发布表单提供，不能从 STML 带入。
  return { document, metadata: { ... metadata, change_summary: '' } }
}

function is_public_https(href: string) {
  const url = URL.parse(href)
  return /^https:\/\//.test(href) && url && ! url.username && ! url.password && /^[a-z\d.-]+\.[a-z]{2,}$/i.test(url.hostname) && ! /\.(?:local|localhost|internal)$/.test(url.hostname)
}

/** Frozen legacy signing format, used to compare migrated versions. */
export function render_policy(source: string) {
  const document = parseArchive(prefix + source, { lintFormatting: false })
  function fail(from: number, reason: string): never {
    const lines = source.slice(0, Math.max(0, from - prefix.length)).split('\n')
    throw new Error(`第 ${lines.length} 行第 ${lines.at(- 1)!.length + 1} 列，${reason}`)
  }
  const error = document.diagnostics.find(d => d.severity === 'error')
  if (error)
    fail(error.from, error.message)
  let readable = false
  function check(nodes: readonly ArchiveNode[], depth: number) {
    for (const node of nodes) {
      if (node.type === 'text') {
        readable ||= Boolean(node.text.trim())
        continue
      }
      if (depth > 32 || ! tags.has(node.tag) || node.attributes.some(attr => node.tag !== 'a' || attr.name !== 'href'))
        fail(node.from, '协议正文不支持此标签、属性或嵌套深度')
      if (node.tag === 'a') {
        const href = node.attrs.href ?? ''
        if (! is_public_https(href))
          fail(node.from, '请使用公开的 HTTPS 链接')
      }
      check(node.children, depth + 1)
    }
  }
  check(document.nodes, 0)
  const view = projectContentHtml(document, { canReadPrivate: false })
  if (! view || ! readable)
    throw new Error('请填写有效的协议正文')
  return view.nodes
}
