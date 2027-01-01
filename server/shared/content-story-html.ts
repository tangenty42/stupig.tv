import type { ArchiveDiagnostic, ArchiveDocument, ArchiveNode, SourceRange } from '@stupig/stml'
import type { ArchiveDiagnosticCode } from '@stupig/stml/lint-codes'
import type { ContentEventPrecision } from './content/story-meta'
import { isArchiveUrl, parseArchive } from '@stupig/stml'
import { frontMatterAddressRange, frontMatterValueRange } from '@stupig/stml/front-matter'
import { allowsReferenceKind, coverAccessMessages, referenceProtocol } from '@stupig/stml/id-references'
import { archiveSpecialLabels } from '@stupig/stml/labels'
import { archiveLintSeverity } from '@stupig/stml/lint-codes'
import { referenceOccurrences } from '@stupig/stml/reference-occurrences'
import { parseArchiveReference } from '@stupig/stml/references'
import { archiveUrlForms, authoredArchiveUrl } from '@stupig/stml/urls'
import { decodeHTMLAttribute } from 'entities'
import { content_name_key } from './content-reference'
import { attachment_ancestor_folders, attachment_path_is_private, link_file_name_byte_length } from './content/attachment-path'
import { content_rating_tiers, expand_day_range, expand_month_range } from './content/story-meta'

export interface StoryHtmlMeta {
  title: string
  labels: string[]
  event_precision: ContentEventPrecision
  /** Empty when undated, otherwise YYYY-MM-DD for day precision or YYYY-MM for month precision. */
  event_entries: string[]
  description: string | null
  cover: string | null
}

export interface StoryHtmlIssue extends SourceRange {
  line: number
  severity: 'error' | 'warning'
  source: string
  message: string
  code?: ArchiveDiagnosticCode
  suppressionFrom?: number
}

type AttachmentTargetKind = 'image' | 'file' | 'folder'

export interface StoryLintLimits {
  titleMaxLength: number
  labelMaxBytes: number
  descMaxBytes: number
  coverMaxBytes: number
  sourceMaxBytes: number
}

export function story_lint_limits(limits: StoryLintLimits) {
  return {
    title_max_length: limits.titleMaxLength,
    label_max_bytes: limits.labelMaxBytes,
    desc_max_bytes: limits.descMaxBytes,
    cover_max_bytes: limits.coverMaxBytes,
    source_max_bytes: limits.sourceMaxBytes,
  }
}

export interface StoryHtmlLintConfig extends ReturnType<typeof story_lint_limits> {
  existing_titles?: { id: number, title: string }[]
  private_attachment_paths?: string[]
  attachment_targets?: readonly { path: string, kind: AttachmentTargetKind }[]
}

export function serialize_story_labels(labels: readonly string[]) {
  return labels.join('\t')
}

export function read_story_labels(value: string) {
  return value.split('\t').filter(Boolean)
}

/** A protocol error blocks publication. Reader projection can still display the surrounding text. */
function story_html_url_diagnostics(source: string, doc: ArchiveDocument) {
  const diagnostics = [... doc.diagnostics]
  const reference_issues = new Map<string, number>()
  const key = ({ from, to }: SourceRange) => `${from}:${to}`
  for (const [index, issue] of diagnostics.entries()) {
    if (issue.source === 'reference')
      reference_issues.set(key(issue), index)
  }

  function require_protocol(range: SourceRange, value: string, tag: string, label: string) {
    const previous = reference_issues.get(key(range))
    if (authoredArchiveUrl(value, tag) || (previous !== undefined && diagnostics[previous]?.severity === 'error'))
      return
    const forms = archiveUrlForms(tag).filter((form) => {
      const scheme = referenceProtocol(form)
      return ! scheme || allowsReferenceKind('story', scheme)
    }).map(form => form === '#' ? '页内锚点（#…）' : form)
    const message = `${label}仅支持 ${forms.join('、')}`
    const issue: ArchiveDiagnostic = { ... range, code: 'E44', message, severity: 'error', source: 'reference' }
    if (previous === undefined)
      diagnostics.push(issue)
    else
      diagnostics[previous] = issue
  }

  const cover = doc.frontMatter.fields.find(field => field.name === 'cover')
  if (typeof cover?.value === 'string' && cover.value) {
    const range = frontMatterAddressRange(cover)
    if (isArchiveUrl(cover.value, 'media') || reference_issues.has(key(range)))
      require_protocol(range, cover.value, 'cover', 'cover 字段的地址')
  }

  function visit(nodes: readonly ArchiveNode[]) {
    for (const node of nodes) {
      if (node.type !== 'element')
        continue
      for (const { name, valueFrom, valueTo } of node.attributes) {
        if ((name !== 'href' && name !== 'src' && name !== 'poster') || valueFrom === undefined || valueTo === undefined)
          continue
        const range = { from: valueFrom, to: valueTo }
        const value = node.attrs[name]
        // The parser only drops a recognized URL attribute when it diagnoses its value.
        if (value !== undefined || reference_issues.has(key(range)))
          require_protocol(range, value ?? decodeHTMLAttribute(source.slice(valueFrom, valueTo)), node.tag, `<${node.tag}> 的 ${name} `)
      }
      visit(node.children)
    }
  }

  visit(doc.nodes)
  return diagnostics
}

function index_attachment_targets(targets: NonNullable<StoryHtmlLintConfig['attachment_targets']>) {
  const index = new Map<string, AttachmentTargetKind>()
  for (const { path, kind } of targets) {
    const key = content_name_key(path)
    if (kind !== 'folder' || ! index.has(key))
      index.set(key, kind)
    for (const parent of attachment_ancestor_folders(key)) {
      if (! index.has(parent))
        index.set(parent, 'folder')
    }
  }
  return index
}

/** Absolute source offsets and line numbers both include the YAML header. */
export function parse_story_html(source: string, config: StoryHtmlLintConfig, parsed?: ArchiveDocument): { meta: StoryHtmlMeta | null, issues: StoryHtmlIssue[], document: ArchiveDocument | null } {
  if (link_file_name_byte_length(source) > config.source_max_bytes) {
    return { meta: null, document: null, issues: [{ from: 0, to: 0, line: 1, code: 'SE01', severity: 'error', source: 'document', message: `内容太长了，最多 ${config.source_max_bytes} 字节` }] }
  }
  const doc = parsed ?? parseArchive(source)
  const starts = [0, ... Array.from(source.matchAll(/\n/g), match => match.index + 1)]
  const line = (offset: number) => {
    let low = 0
    let high = starts.length
    while (low + 1 < high) {
      const mid = Math.floor((low + high) / 2)
      if (starts[mid]! <= offset)
        low = mid
      else
        high = mid
    }
    return low + 1
  }
  const issues: StoryHtmlIssue[] = story_html_url_diagnostics(source, doc).map(({ from, to, code, severity, source, message, suppressionFrom }) => ({
    from, to, line: line(from), code, severity, source, message,
    ... (suppressionFrom === undefined ? {} : { suppressionFrom }),
  }))
  const sort_issues = () => issues.sort((a, b) => a.from - b.from || a.to - b.to)
  const metadata = doc.meta
  if (! metadata)
    return { meta: null, document: doc, issues: sort_issues() }

  const field = (name: string) => doc.frontMatter.fields.find(item => item.name === name)
  const cover_field = field('cover')
  const cover_range = cover_field && frontMatterAddressRange(cover_field)
  const label_items = field('labels')?.items
  function report(range: SourceRange | undefined, code: ArchiveDiagnosticCode, message: string) {
    const { from, to } = range ?? { from: 0, to: 0 }
    issues.push({ from, to, line: line(from), code, severity: 'error', source: 'front-matter', message })
  }

  const { title, description, time } = metadata
  const titleKey = content_name_key(title)
  const labels = (metadata.labels ?? []).map(label => archiveSpecialLabels.includes(label) ? `#${label.slice(1)}` : label)
  const coverReference = metadata.cover && parseArchiveReference(metadata.cover)
  const cover = coverReference && coverReference.scheme === 'att' ? coverReference.target : metadata.cover ?? null
  if (link_file_name_byte_length(title) > config.title_max_length)
    report(frontMatterValueRange(field('title')!), 'SE09', `标题太长了，最多 ${config.title_max_length} 字节`)
  else if (config.existing_titles?.some(item => content_name_key(item.title) === titleKey))
    report(frontMatterValueRange(field('title')!), 'SE10', `标题『${title}』已被使用，请换一个标题`)
  if (link_file_name_byte_length(serialize_story_labels(labels)) > config.label_max_bytes) {
    let bytes = 0
    const overflow = labels.findIndex((label, index) => {
      // serialize_story_labels separates adjacent labels with one tab.
      bytes += (index ? 1 : 0) + link_file_name_byte_length(label)
      return bytes > config.label_max_bytes
    })
    report(label_items?.[overflow], 'SE11', `标签总长度超过 ${config.label_max_bytes} 字节`)
  }
  const is_rating = (label: string) => content_rating_tiers.some(tier => label === `#${tier}`)
  const rating = labels.find(is_rating)
  if (rating) {
    const conflict = labels.findIndex(label => label !== rating && is_rating(label))
    if (conflict !== - 1)
      report(label_items?.[conflict], 'SE12', '评分标签冲突，请只保留一个')
  }
  if (description && link_file_name_byte_length(description) > config.desc_max_bytes)
    report(frontMatterValueRange(field('description')!), 'SE13', `说明太长了，最多 ${config.desc_max_bytes} 字节`)
  if (cover && link_file_name_byte_length(cover) > config.cover_max_bytes)
    report(cover_range, 'SE14', `封面太长了，最多 ${config.cover_max_bytes} 字节`)
  if (coverReference && coverReference.scheme === 'att' && (config.private_attachment_paths?.some(path => content_name_key(path) === content_name_key(coverReference.target)) ?? attachment_path_is_private(coverReference.target)))
    report(cover_range, 'SE15', coverAccessMessages.privateCover)

  const titles = config.existing_titles && new Set(config.existing_titles.map(item => content_name_key(item.title)))
  const attachment_targets = config.attachment_targets && index_attachment_targets(config.attachment_targets)
  for (const occurrence of story_html_references(source, doc)) {
    const { ref } = occurrence
    const target = content_name_key(ref.target)
    let message: string | undefined
    let code: ArchiveDiagnosticCode | undefined
    if (ref.scheme === 'story') {
      if (target === titleKey) {
        message = '不允许自我引用'
        code = 'SE16'
      }
      else if (titles && ! titles.has(target)) {
        message = `引用目标『${ref.target}』不可用`
        code = 'W11'
      }
    }
    else if (ref.scheme === 'att') {
      const kind = attachment_targets?.get(target)
      if (attachment_targets && ! kind) {
        message = `附件『${ref.target}』不存在`
        code = 'W12'
      }
      else if (kind && kind !== 'image' && occurrence.media) {
        message = `引用的附件『${ref.target}』不是图片`
        code = 'W43'
      }
      else if (kind === 'folder' && ! occurrence.folderCard) {
        message = `链接卡无法打开文件夹『${ref.target}』，请改用附件卡片`
        code = 'W44'
      }
    }
    if (code && message) {
      const blockHeaderFrom = occurrence.cover && occurrence.yaml === 'block' ? cover_field?.valueFrom : undefined
      const { from, to } = occurrence.value
      issues.push({ from, to, line: line(from), code, severity: archiveLintSeverity(code), source: 'reference', message,
        ... (blockHeaderFrom === undefined ? {} : { suppressionFrom: blockHeaderFrom }) })
    }
  }

  const dates = time?.split('~').map(part => part.trim().split('/').map(value => value.padStart(2, '0')).join('-')) ?? []
  const event_precision = dates[0]?.length === 7 ? 'month' : 'day'
  const event_entries = dates.length === 2
    ? (event_precision === 'day' ? expand_day_range : expand_month_range)(dates[0]!, dates[1]!)
    : dates
  const meta = doc.structureValid && ! issues.some(issue => issue.severity === 'error')
    ? { title, labels, description: description ?? null, cover, event_precision, event_entries } satisfies StoryHtmlMeta
    : null
  return { meta, document: doc, issues: sort_issues() }
}

export function story_html_template() {
  return '---\ntitle: 新建档案\nlabels:\n  - /人上人\n---\n\n<p></p>\n'
}

export function has_private_story_html(source: string, doc = parseArchive(source)): boolean {
  const has_good = (nodes: readonly ArchiveNode[]): boolean => nodes.some(node => node.type === 'element' && (node.tag === 'good' || has_good(node.children)))
  return ! doc.structureValid || ! doc.meta || has_good(doc.nodes)
}

/** Name references still occur in historical content and unfinished editor input. */
export function story_html_references(source: string, document: ArchiveDocument) {
  return referenceOccurrences(source, document).flatMap((occurrence) => {
    const ref = parseArchiveReference(occurrence.destination)
    const cover = occurrence.context === 'cover'
    if (! ref || (cover && ref.scheme !== 'att'))
      return []
    return [{ ... occurrence, ref, cover, media: cover || occurrence.context === 'media', folderCard: occurrence.context === 'directory' }]
  })
}
