import type { LegacyArchiveFacts, MigrationCatalog, MigrationDestination } from '@stupig/stml/markdown-migration-audit'
import type { ContentStoryAttachment, ContentStorySummary } from '../../../server/shared/types/content.ts'
import { create_story_markdown } from '../../../app/features/content/markdown/render/index.ts'
import { attachment_mime_type, attachment_name_without_private_suffix, attachment_privacy, attachment_redaction_path, map_content_refs, strip_front_matter } from '../../../server/shared/content-markdown.ts'
import { private_content_boundary_scan, redact_private_content } from '../../../server/shared/content-private.ts'
import { content_name_key, content_ref_suffix, decode_content_destination, format_attachment_ref, parse_content_ref } from '../../../server/shared/content-reference.ts'
import { readLegacyCover, readLegacyFrontMatter } from './legacy-front-matter.ts'

function reference(destination: string, placement: MigrationDestination['placement'], folderCard?: boolean): MigrationDestination | undefined {
  const parsed = parse_content_ref(destination)
  if (! parsed)
    return undefined
  const suffix = content_ref_suffix(destination)
  return parsed.kind === 'attachment'
    ? { scheme: 'att', target: parsed.path, suffix, placement, folderCard }
    : { scheme: 'content', target: parsed.title, suffix, placement }
}

function coverReference(markdown: string, publishedCover?: string | null) {
  let destination = publishedCover
  if (destination === undefined) {
    const field = readLegacyFrontMatter(markdown).fields.get('cover')
    destination = field ? readLegacyCover(field)?.destination : undefined
  }
  if (! destination)
    return undefined
  const direct = reference(destination, 'cover')
  if (direct)
    return direct.scheme === 'att' ? { ... direct, suffix: '' } : undefined
  if (destination.startsWith('#') || /^[a-z][\w+.-]*:/i.test(destination) || ! destination.split('/').every(Boolean))
    return undefined
  return reference(format_attachment_ref(destination), 'cover')
}

function rendererInputs(catalog: MigrationCatalog) {
  const paths = new Map(catalog.attachments.map((item, index) => [content_name_key(item.path), { item, url: `/__archive_dry_run__/attachment/${index + 1}` }]))
  const inferPrivacy = attachment_privacy(catalog.attachments.map(item => ({ path: item.path, is_folder: !! item.isFolder })))
  const full: ContentStoryAttachment[] = []
  const visible: ContentStoryAttachment[] = []
  const folders: string[] = []
  for (const { item, url } of paths.values()) {
    if (item.isFolder) {
      folders.push(item.path)
      continue
    }
    const privateAttachment = item.isPrivate ?? inferPrivacy(item.path, false)
    const twinPath = attachment_redaction_path(item.path)
    const twin = privateAttachment && twinPath && item.hasRedacted !== false ? paths.get(content_name_key(twinPath)) : null
    const redactedUrl = twin && ! twin.item.isFolder && ! (twin.item.isPrivate ?? inferPrivacy(twin.item.path, false)) ? twin.url : null
    const mime = attachment_mime_type(attachment_name_without_private_suffix(item.path))
    const row: ContentStoryAttachment = {
      file_name: item.path,
      mime_type: mime,
      file_size: 0,
      is_image: !! mime?.startsWith('image/'),
      is_private: privateAttachment,
      redacted_url: redactedUrl,
      version: '',
      url,
    }
    full.push(row)
    visible.push(privateAttachment ? { ... row, url: null } : row)
  }
  const stories = catalog.stories.map((story, index): ContentStorySummary => ({
    id: index + 1,
    title: story.title,
    labels: [],
    event_precision: 'day',
    event_dates: [],
    created_at: '',
    updated_at: '',
    desc: null,
    cover: null,
    cover_label: null,
    cover_version: null,
    cover_url: null,
  }))
  return { full, visible, folders, stories }
}

function traceRenderedReferences(markdown: string, cover: MigrationDestination | undefined, inputs: ReturnType<typeof rendererInputs>, publicView: boolean) {
  const references = cover ? [cover] : []
  let malformedReferences = 0
  const record = (destination: string | null | undefined, placement: MigrationDestination['placement'], folderCard?: boolean) => {
    if (! destination)
      return
    const parsed = reference(destination, placement, folderCard)
    if (parsed)
      references.push(parsed)
    else if (/^(?:att|content):/i.test(decode_content_destination(destination)))
      malformedReferences ++
  }

  const md = create_story_markdown({
    story_id: () => 1,
    attachments: () => publicView ? inputs.visible : inputs.full,
    folders: () => inputs.folders,
    can_read_private: () => ! publicView,
    stories: () => inputs.stories,
    static_url: path => path,
    lqip_max_bytes: 0,
    folder_card_openable: () => true,
  })
  const renderLink = md.renderer.rules.link_open!
  md.renderer.rules.link_open = (tokens, index, options, env, renderer) => {
    record(tokens[index]?.attrGet('href'), 'link', tokens[index + 1]?.type === 'link_close')
    return renderLink(tokens, index, options, env, renderer)
  }
  const renderImage = md.renderer.rules.image!
  md.renderer.rules.image = (tokens, index, options, env, renderer) => {
    record(tokens[index]?.attrGet('src'), 'image')
    return renderImage(tokens, index, options, env, renderer)
  }
  md.render(strip_front_matter(markdown), { images: [] })
  return { references, malformedReferences }
}

function scannerOnlyReferences(markdown: string, rendered: readonly MigrationDestination[]) {
  const stableKey = (destination: MigrationDestination) => JSON.stringify([destination.scheme, content_name_key(destination.target), destination.placement])
  const available = new Map<string, number>()
  for (const item of rendered) {
    const key = stableKey(item)
    available.set(key, (available.get(key) ?? 0) + 1)
  }
  let count = 0
  map_content_refs(strip_front_matter(markdown), (destination, _from, _to, imageOnly) => {
    const scanned = reference(destination, imageOnly ? 'image' : 'link')
    if (scanned) {
      const key = stableKey(scanned)
      const matches = available.get(key) ?? 0
      if (matches)
        available.set(key, matches - 1)
      else
        count ++
    }
    return destination
  })
  return count
}

export function legacyArchiveFacts(markdown: string, catalog: MigrationCatalog, publishedCover?: string | null): LegacyArchiveFacts {
  const privacy = private_content_boundary_scan(markdown)
  const cover = coverReference(markdown, publishedCover)
  const inputs = rendererInputs(catalog)
  const full = traceRenderedReferences(markdown, cover, inputs, false)
  // Existing detail entry points pass server-redacted Markdown to the public renderer.
  const publicReferences = traceRenderedReferences(redact_private_content(markdown), cover, inputs, true).references
  return {
    privateRegions: privacy.ranges.length,
    ambiguousPrivacy: privacy.diagnostics.length > 0,
    references: full.references,
    publicReferences,
    malformedReferences: full.malformedReferences,
    scannerOnlyReferences: scannerOnlyReferences(markdown, full.references),
  }
}
