import type { ArchiveDocument, ArchiveElement, ArchiveNode, SourceRange } from '../../prototypes/story-html/src/core'
import type { ContentLintIssue, ContentMarkdownConfig, ContentStoryMeta, ImageAttachment } from './content-markdown'
import { stringify } from 'yaml'
import { parseArchive } from '../../prototypes/story-html/src/core'
import { archiveSpecialLabels } from '../../prototypes/story-html/src/labels'
import { parseArchiveReference } from '../../prototypes/story-html/src/references'
import { attachment_ancestor_folders, attachment_base_name, attachment_name_without_private_suffix, attachment_path_is_private, attachment_redaction_path, content_rating_tiers, expand_day_range, expand_month_range, link_file_name_byte_length, private_cover_error_message } from './content-markdown'
import { content_name_key } from './content-reference'

export interface StoryHtmlIssue extends ContentLintIssue, SourceRange {}

export function serialize_story_labels(labels: readonly string[]) {
  return labels.join('\t')
}

export function read_story_labels(value: string) {
  return value.split('\t').filter(Boolean)
}

/** Absolute source offsets and line numbers both include the YAML header. */
export function parse_story_html(source: string, config: ContentMarkdownConfig, parsed?: ArchiveDocument): { meta: ContentStoryMeta | null, issues: StoryHtmlIssue[] } {
  if (link_file_name_byte_length(source) > config.markdown_max_bytes) {
    return { meta: null, issues: [{ from: 0, to: 0, line: 1, severity: 'error', source: 'document', message: `内容太长了，最多 ${config.markdown_max_bytes} 字节` }] }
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
  const issues: StoryHtmlIssue[] = doc.diagnostics.map(({ from, to, severity, source, message }) => ({ from, to, line: line(from), severity, source, message }))
  const metadata = doc.meta
  if (! metadata)
    return { meta: null, issues }

  function report(field: string, message: string, severity: StoryHtmlIssue['severity'] = 'error') {
    const location = doc.frontMatter.fields.find(item => item.name === field)
    const from = location?.valueFrom ?? 0
    issues.push({ from, to: location?.valueTo ?? from, line: line(from), severity, source: 'front-matter', message })
  }

  const { title, desc, time } = metadata
  const titleKey = content_name_key(title)
  const labels = (metadata.labels ?? []).map(label => archiveSpecialLabels.includes(label) ? `#${label.slice(1)}` : label)
  const coverReference = metadata.cover && parseArchiveReference(metadata.cover)
  const cover = coverReference && coverReference.scheme === 'att' ? coverReference.target : metadata.cover ?? null
  if (link_file_name_byte_length(title) > config.title_max_length)
    report('title', `标题太长了，最多 ${config.title_max_length} 字节`)
  else if (config.existing_titles?.some(item => content_name_key(item.title) === titleKey))
    report('title', `标题『${title}』已被使用，请换一个标题`)
  if (link_file_name_byte_length(serialize_story_labels(labels)) > config.label_max_bytes)
    report('labels', `标签太长了，最多 ${config.label_max_bytes} 字节`)
  if (new Set(labels.filter(label => content_rating_tiers.some(tier => label === `#${tier}`))).size > 1)
    report('labels', '评分标签冲突，请只保留一个')
  if (desc && link_file_name_byte_length(desc) > config.desc_max_bytes)
    report('desc', `描述太长了，最多 ${config.desc_max_bytes} 字节`)
  if (cover && link_file_name_byte_length(cover) > config.cover_max_bytes)
    report('cover', `cover 太长了，最多 ${config.cover_max_bytes} 字节`)
  if (coverReference && coverReference.scheme === 'att' && (config.private_attachment_paths?.some(path => content_name_key(path) === content_name_key(coverReference.target)) ?? attachment_path_is_private(coverReference.target)))
    report('cover', private_cover_error_message)

  const titles = config.existing_titles && new Set(config.existing_titles.map(item => content_name_key(item.title)))
  const attachments = config.attachment_paths && new Set(config.attachment_paths.map(content_name_key))
  for (const occurrence of story_html_references(source, doc)) {
    const ref = parseArchiveReference(occurrence.destination)!
    const target = content_name_key(ref.target)
    let message: string | undefined
    if (ref.scheme === 'content') {
      if (target === titleKey)
        message = '不允许自我引用'
      else if (titles && ! titles.has(target))
        message = `档案『${ref.target}』不可引用`
    }
    else if (attachments && ! attachments.has(target)) {
      message = `附件『${ref.target}』不存在`
    }
    if (message)
      issues.push({ from: occurrence.from, to: occurrence.to, line: line(occurrence.from), severity: 'warning', source: 'reference', message })
  }

  const dates = time?.split('~').map(part => part.trim().split('/').map(value => value.padStart(2, '0')).join('-')) ?? []
  const event_precision = dates[0]?.length === 7 ? 'month' : 'day'
  const event_entries = dates.length === 2
    ? (event_precision === 'day' ? expand_day_range : expand_month_range)(dates[0]!, dates[1]!)
    : dates
  const meta = doc.structureValid && ! issues.some(issue => issue.severity === 'error')
    ? { title, labels, desc: desc ?? null, cover, cover_label: null, event_precision, event_entries } satisfies ContentStoryMeta
    : null
  return { meta, issues: issues.sort((a, b) => a.from - b.from || a.to - b.to) }
}

export function story_html_template() {
  return '---\ntitle: 新建档案\nlabels:\n  - /人上人\n---\n<p></p>\n'
}

export function has_private_story_html(source: string, doc = parseArchive(source)): boolean {
  const has_good = (nodes: readonly ArchiveNode[]): boolean => nodes.some(node => node.type === 'element' && (node.tag === 'good' || has_good(node.children)))
  return ! doc.structureValid || ! doc.meta || has_good(doc.nodes)
}

interface StoryHtmlReference extends SourceRange {
  destination: string
  media: boolean
  folderCard: boolean
  cover: boolean
  confidential: boolean
  quote?: '"' | '\''
  label?: SourceRange & { text: string }
}

export function story_html_references(source: string, doc = parseArchive(source)): StoryHtmlReference[] {
  const references: StoryHtmlReference[] = []
  const cover = doc.frontMatter.fields.find(field => field.name === 'cover')
  if (cover && typeof cover.value === 'string' && parseArchiveReference(cover.value)?.scheme === 'att') {
    const quote = cover.style === 'single' ? '\'' : cover.style === 'double' ? '"' : undefined
    references.push({ from: cover.valueFrom, to: cover.valueTo, destination: cover.value, media: true, folderCard: false, cover: true, confidential: false, quote })
  }
  function walk(node: ArchiveNode, private_parent: boolean) {
    if (node.type !== 'element')
      return
    const confidential = private_parent || node.tag === 'good'
    const seen = new Set<string>()
    for (const attribute of node.attributes) {
      if (attribute.name !== 'href' && attribute.name !== 'src' && attribute.name !== 'poster')
        continue
      if (seen.has(attribute.name))
        continue
      seen.add(attribute.name)
      const destination = node.attrs[attribute.name]
      if (! destination || ! parseArchiveReference(destination) || attribute.valueFrom === undefined || attribute.valueTo === undefined)
        continue
      const quote = source[attribute.valueFrom - 1]
      const media = attribute.name === 'poster' || (attribute.name === 'src' && ! ['file-card', 'link-card'].includes(node.tag))
      const folderCard = node.tag === 'file-card' || (node.tag === 'link-card' && ! node.children.some(child => child.type === 'element' || child.text.trim()))
      references.push({ from: attribute.valueFrom, to: attribute.valueTo, destination, media, folderCard, cover: false, confidential, quote: quote === '"' || quote === '\'' ? quote : undefined, label: ! media || node.tag === 'image-card' ? literal_reference_label(node) : undefined })
    }
    for (const child of node.children)
      walk(child, confidential)
  }
  for (const node of doc.nodes)
    walk(node, false)
  return references
}

function literal_reference_label(node: ArchiveElement) {
  const child = node.children.length === 1 ? node.children[0] : undefined
  return child?.type === 'text' && child.from === node.openTo && child.to === node.closeFrom ? child : undefined
}

function rewrite_label(label: string, before: string, after: string) {
  const oldRef = parseArchiveReference(before)
  const newRef = parseArchiveReference(after)
  if (! oldRef || ! newRef || oldRef.scheme !== newRef.scheme)
    return label
  if (oldRef.scheme === 'content')
    return label === oldRef.target ? newRef.target : label
  const options = [
    [oldRef.target, newRef.target],
    [attachment_base_name(oldRef.target), attachment_base_name(newRef.target)],
    [attachment_name_without_private_suffix(oldRef.target), attachment_name_without_private_suffix(newRef.target)],
    [attachment_name_without_private_suffix(attachment_base_name(oldRef.target)), attachment_name_without_private_suffix(attachment_base_name(newRef.target))],
  ]
  return options.find(([oldLabel]) => content_name_key(oldLabel!) === content_name_key(label))?.[1] ?? label
}

function html_text(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function encode_destination(value: string, occurrence: StoryHtmlReference, source: string) {
  if (occurrence.cover) {
    const scalar = stringify(value, { lineWidth: 0, defaultStringType: occurrence.quote === '\'' ? 'QUOTE_SINGLE' : occurrence.quote === '"' ? 'QUOTE_DOUBLE' : 'PLAIN' }).trimEnd()
    const newline = source.slice(occurrence.from, occurrence.to).match(/(?:\r?\n)+$/u)?.[0] ?? ''
    return scalar + newline
  }
  const encoded = html_text(value)
  if (occurrence.quote === '\'')
    return encoded.replaceAll('\'', '&#39;')
  if (occurrence.quote === '"')
    return encoded.replaceAll('"', '&quot;')
  return /[\s"'`=]/.test(value) ? `"${encoded.replaceAll('"', '&quot;')}"` : encoded
}

/** Apply original-source ranges, leaving unrelated source and editor history intact. */
export function map_story_html_refs(source: string, transform: (destination: string, occurrence: StoryHtmlReference) => string) {
  const changes: { from: number, to: number, insert: string }[] = []
  for (const occurrence of story_html_references(source)) {
    const { from, to, destination, label } = occurrence
    const next = transform(destination, occurrence)
    if (next === destination)
      continue
    changes.push({ from, to, insert: encode_destination(next, occurrence, source) })
    if (label) {
      const nextLabel = rewrite_label(label.text, destination, next)
      if (nextLabel !== label.text)
        changes.push({ from: label.from, to: label.to, insert: html_text(nextLabel) })
    }
  }
  changes.sort((a, b) => a.from - b.from || a.to - b.to)
  let offset = 0
  const chunks: string[] = []
  for (const change of changes) {
    if (change.from < offset)
      throw new Error('HTML reference changes overlap')
    chunks.push(source.slice(offset, change.from), change.insert)
    offset = change.to
  }
  chunks.push(source.slice(offset))
  return { markdown: chunks.join(''), changes }
}

export function referenced_story_html_attachment_keys(source: string, attachments: readonly (ImageAttachment & { has_redacted?: boolean })[], folders: readonly string[], published_cover?: string | null, parsed?: ArchiveDocument) {
  const files = new Set(attachments.map(item => content_name_key(item.file_name)))
  const directories = new Set(folders.map(content_name_key))
  const used = new Set<string>()
  const subtrees = new Set<string>()
  for (const path of [... files, ... directories]) {
    for (const parent of attachment_ancestor_folders(path))
      directories.add(parent)
  }
  function mark(path: string) {
    used.add(path)
    for (const parent of attachment_ancestor_folders(path))
      used.add(parent)
  }
  for (const occurrence of story_html_references(source, parsed)) {
    if (occurrence.cover && published_cover !== undefined)
      continue
    const ref = parseArchiveReference(occurrence.destination)!
    if (ref.scheme !== 'att')
      continue
    const key = content_name_key(ref.target)
    if (files.has(key)) {
      mark(key)
    }
    else if (! occurrence.media && directories.has(key)) {
      mark(key)
      if (occurrence.folderCard)
        subtrees.add(key)
    }
  }
  if (published_cover && files.has(content_name_key(published_cover)))
    mark(content_name_key(published_cover))
  for (const path of [... files, ... directories]) {
    if (attachment_ancestor_folders(path).some(parent => subtrees.has(parent)))
      used.add(path)
  }
  for (const { file_name, has_redacted } of attachments) {
    if (! has_redacted || ! used.has(content_name_key(file_name)))
      continue
    const twin = attachment_redaction_path(file_name)
    const key = twin && content_name_key(twin)
    if (key && files.has(key))
      mark(key)
  }
  return used
}
