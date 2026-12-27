import type { ArchiveDocument, ArchiveElement, ArchiveMeta, ArchiveNode } from '@stupig/stml'
import type { ReferenceEditorTarget } from '@stupig/stml/reference-editor-types'
import type { ArchiveDestinationKind } from '@stupig/stml/urls'
import type { ContentAttachment, ContentStorySummary } from './types/content'
import { archiveCardTags } from '@stupig/stml'
import { archiveChildrenInline, createArchiveLayout } from '@stupig/stml/archive-layout'
import { parseIdReference, referenceProtocol } from '@stupig/stml/id-references'
import { parseArchiveReference } from '@stupig/stml/references'
import { archiveAttachmentRoute, archiveIframeUrl, authoredArchiveUrl, nativeWebUrl } from '@stupig/stml/urls'
import { content_name_key } from './content-reference'
import { attachment_base_name, attachment_name_without_private_suffix, attachment_path_is_private, attachment_privacy, attachment_redaction_path, folder_item_count, is_attachment_folder } from './content/attachment-path'
import { story_path } from './content/story-path'

export type ContentHtmlSourceKind = 'link' | 'file' | 'story' | 'legal' | 'folder'

export interface ContentHtmlStory extends Pick<ContentStorySummary, 'id' | 'title' | 'labels' | 'event_precision' | 'event_dates' | 'created_at' | 'updated_at' | 'desc' | 'visit_total'> {
  cover?: ContentHtmlResource
  coverAlt?: string
}

export type ContentHtmlResource
  = | {
    status: 'ready'
    url: string
    privacy?: 'private' | 'redacted'
    image?: ContentAttachment['image']
    title?: string
    folder?: string
    bytes?: number
    mime?: string | null
    itemCount?: number
    legal?: { key: string, version: number, description?: string | null, policy?: ReferenceEditorTarget['policy'] }
    story?: ContentHtmlStory
    attachmentUrl?: string
    downloadName?: string
  }
  | { status: 'denied', reason?: 'original_denied' }
  | { status: 'invalid' | 'pending' }

export interface ContentHtmlElement {
  type: 'element'
  tag: string
  attrs: Readonly<Record<string, string>>
  children: ContentHtmlNode[]
  block: boolean
  resource?: ContentHtmlResource
  poster?: ContentHtmlResource
  sourceKind?: ContentHtmlSourceKind
  line?: number
  /** Exclusive body line after a standalone carousel's close tag. */
  endLine?: number
}

export type ContentHtmlNode
  = | { type: 'text', text: string }
    | { type: 'redacted', placement: 'inline' | 'block', line?: number }
    | ContentHtmlElement

export interface ContentHtmlView {
  meta: Pick<ArchiveMeta, 'title' | 'labels' | 'time' | 'description'> & { cover?: ContentHtmlResource }
  nodes: ContentHtmlNode[]
}

export type ContentHtmlDocument = Pick<ArchiveDocument, 'meta' | 'nodes' | 'structureValid' | 'diagnostics'> & {
  frontMatter: Pick<ArchiveDocument['frontMatter'], 'bodyFrom'>
}

export interface ContentHtmlViewOptions {
  canReadPrivate: boolean
  attachments?: readonly ContentAttachment[]
  stories?: readonly ContentStorySummary[]
  storyLinks?: readonly { title: string, id: string }[]
  legal?: readonly { key: string, version?: number, title: string, description?: string | null }[]
  entryTargets?: ReadonlyMap<string, { id: string, key: string | null, title: string, description?: string | null, policy?: ReferenceEditorTarget['policy'] }>
  folderTargets?: ReadonlyMap<string, string>
  /** Historical protocols resolve only against the original binding at this source position. */
  historicalReferences?: ReadonlyMap<number, string>
  folders?: readonly string[]
  origin?: string
  source?: string
  sourceAnchors?: boolean
  /** Block descendants removed from compiled public <good> nodes. */
  redactedFlow?: ReadonlySet<number>
}

const fallbackOrigin = 'https://archive.invalid'
const denied = Object.freeze({ status: 'denied' } as const)
const invalid = Object.freeze({ status: 'invalid' } as const)
const anchorWrappers = new Set(['carousel', 'good', 'image-card', 'iframe-card', 'link-card'])

function withReferenceSuffix(value: string, suffix: string) {
  if (! suffix)
    return value
  const url = new URL(value, fallbackOrigin)
  const hash = suffix.indexOf('#')
  for (const [name, option] of new URLSearchParams(hash < 0 ? suffix : suffix.slice(0, hash))) {
    if (! url.searchParams.has(name))
      url.searchParams.append(name, option)
  }
  if (hash >= 0)
    url.hash = suffix.slice(hash)
  return value.startsWith('/') ? url.pathname + url.search + url.hash : url.href
}

// The attachment route accepts only the query issued for this viewer and representation.
function withAttachmentFragment(url: string, suffix: string) {
  const hash = suffix.indexOf('#')
  return hash < 0 ? url : withReferenceSuffix(url, suffix.slice(hash))
}

/** Strip private descendants while retaining the layout facts needed to place placeholders. */
export function buildPublicContentHtmlBody(document: ArchiveDocument) {
  if (! document.meta || ! document.structureValid || document.diagnostics.some(issue => issue.severity === 'error'))
    return null

  const privateFlow: number[] = []
  const { hasBlock } = createArchiveLayout()
  function redact(nodes: readonly ArchiveNode[]): ArchiveNode[] {
    return nodes.map((node) => {
      if (node.type === 'text')
        return node
      if (node.tag === 'good') {
        if (node.children.some(hasBlock))
          privateFlow.push(node.from)
        return { ... node, attrs: {}, attributes: [], children: [] }
      }
      return { ... node, children: redact(node.children) }
    })
  }

  return { nodes: redact(document.nodes), privateFlow }
}

function imagePresentation(image: ContentAttachment['image']) {
  if (! image)
    return undefined
  const { revision, width, height, lqip, has_original } = image
  return { revision, width, height, lqip, has_original }
}

function storyPresentation(story: ContentStorySummary, resolveCover: (source: string) => ContentHtmlResource): ContentHtmlStory {
  const { id, title, labels, event_precision, event_dates, created_at, updated_at, desc } = story
  const url = nativeWebUrl(story.cover_url, 'cover')
  let cover: ContentHtmlResource | undefined
  if (url)
    cover = { status: 'ready', url, image: imagePresentation(story.cover_image) }
  else if (story.cover)
    cover = /^(?:https:\/\/|\/[^/])/i.test(story.cover) ? resolveCover(story.cover) : invalid
  const fallbackAlt = story.cover && ! attachment_path_is_private(story.cover) ? attachment_base_name(story.cover) : title
  const coverAlt = cover?.status === 'ready' ? fallbackAlt : undefined
  return {
    id, title, labels: [... labels], event_precision, event_dates: [... event_dates], created_at, updated_at, desc, cover, coverAlt, visit_total: story.visit_total,
  }
}

function sourcePositions(document: ContentHtmlDocument, options: ContentHtmlViewOptions, includeSourcePositions: boolean) {
  if (! includeSourcePositions || ! options.sourceAnchors || options.source === undefined)
    return undefined
  const starts = [document.frontMatter.bodyFrom]
  for (const lineBreak of options.source.slice(document.frontMatter.bodyFrom).matchAll(/\r\n?|\n/gu))
    starts.push(document.frontMatter.bodyFrom + lineBreak.index + lineBreak[0].length)
  return (position: number) => {
    let low = 0
    let high = starts.length
    while (low + 1 < high) {
      const middle = (low + high) >>> 1
      if (starts[middle]! <= position)
        low = middle
      else
        high = middle
    }
    return low
  }
}

function presentationAttrs({ attrs }: ArchiveElement) {
  const { href: _href, src: _src, poster: _poster, ... presentation } = attrs
  return presentation
}

/** Project a freshly parsed archive using catalogs from the current viewer's read scope. */
export function projectContentHtml(document: ContentHtmlDocument, options: ContentHtmlViewOptions): ContentHtmlView | null {
  return createContentHtmlView(document, options, options.canReadPrivate)
}

interface DraftCardLoading {
  pendingCards?: 'initial' | ReadonlySet<string>
  storiesLoading?: boolean
  attachmentsLoading?: boolean
}

/** The author already has the entire source, including when simulating the public view. */
export function projectAuthoredContentHtml(document: ArchiveDocument, source: string, options: Omit<ContentHtmlViewOptions, 'source' | 'sourceAnchors'> & DraftCardLoading): ContentHtmlView | null {
  return createContentHtmlView(document, { ... options, source, sourceAnchors: true }, true)
}

function createContentHtmlView(document: ContentHtmlDocument, options: ContentHtmlViewOptions & DraftCardLoading, includeSourcePositions: boolean): ContentHtmlView | null {
  if (! document.meta || ! document.structureValid || document.diagnostics.some(issue => issue.severity === 'error'))
    return null

  const attachments = options.attachments ?? []
  const folders = options.folders ?? []
  const byPath = new Map(attachments.map(item => [content_name_key(item.file_name), item]))
  const byId = new Map(attachments.flatMap((item) => {
    const identity = item.reference_id ?? (Number.isSafeInteger(item.id) ? String(item.id) : undefined)
    return identity ? [[identity, item] as const] : []
  }))
  const stories = new Map(options.stories?.map(story => [content_name_key(story.title), story]))
  const storiesById = new Map(options.stories?.map(story => [String(story.id), story]))
  const storyLinks = new Map(options.storyLinks?.map(story => [content_name_key(story.title), story.id]))
  const legal = new Map(options.legal?.map(item => [item.version === undefined ? item.key : `${item.key}/${item.version}`, item]))
  const hasPathPrivacy = attachment_privacy(attachments.map(item => ({ path: item.file_name, is_folder: false })))
  const isPrivate = (item: ContentAttachment) => item.is_private ?? hasPathPrivacy(item.file_name, false)
  const lineAt = sourcePositions(document, options, includeSourcePositions)
  const origin = options.origin ? new URL(options.origin).origin : fallbackOrigin

  function fileResource(file: ContentAttachment, use: ArchiveDestinationKind, suffix: string): ContentHtmlResource {
    const restricted = isPrivate(file)
    if (restricted && (! options.canReadPrivate || use === 'cover' || ! file.url)) {
      const path = attachment_redaction_path(file.file_name)
      const twin = path ? byPath.get(content_name_key(path)) : undefined
      const publicTwin = twin && ! isPrivate(twin) ? twin : undefined
      if (publicTwin?.original_only)
        return denied
      const url = nativeWebUrl(file.redacted_url ?? publicTwin?.url, use)
      if (! url)
        return denied
      if ((use === 'image' || use === 'cover') && publicTwin && ! publicTwin.is_image)
        return invalid
      return {
        status: 'ready', url: withAttachmentFragment(url, suffix), privacy: 'redacted', image: imagePresentation(file.redacted_image ?? publicTwin?.image),
        attachmentUrl: url, downloadName: publicTwin?.file_name, title: path ? attachment_base_name(publicTwin?.file_name ?? path) : undefined,
        mime: publicTwin?.mime_type ?? file.mime_type, bytes: publicTwin?.file_size ?? file.file_size,
      }
    }
    if (file.original_only && (! options.canReadPrivate || use === 'cover' || ! file.url))
      return { status: 'denied', reason: 'original_denied' }
    const url = nativeWebUrl(file.url, use)
    if (! url || ((use === 'image' || use === 'cover') && ! file.is_image))
      return invalid
    return {
      status: 'ready', url: withAttachmentFragment(url, suffix), attachmentUrl: url, downloadName: file.file_name,
      title: attachment_name_without_private_suffix(attachment_base_name(file.file_name)), bytes: file.file_size, mime: file.mime_type,
      privacy: restricted ? 'private' : file.is_redaction ? 'redacted' : undefined, image: imagePresentation(file.image),
    }
  }

  function resolveFolder(path: string, use: ArchiveDestinationKind, kind?: ContentHtmlSourceKind): { resource: ContentHtmlResource, kind?: ContentHtmlSourceKind } {
    const restricted = attachment_path_is_private(path)
    const folderKind = use === 'file' ? 'folder' as const : kind
    if (restricted && ! options.canReadPrivate)
      return { resource: denied, kind: folderKind }
    if (use !== 'file')
      return { resource: invalid, kind }
    return { resource: {
      status: 'ready', url: '', folder: path, title: attachment_base_name(path),
      itemCount: folder_item_count(attachments, path, folders), privacy: restricted ? 'private' : undefined,
    }, kind: folderKind }
  }

  function legalResource(key: string | null, version: number | undefined, target: { title: string, description?: string | null, policy?: ReferenceEditorTarget['policy'] }, card: boolean, latest = false): ContentHtmlResource {
    const edition = latest ? target.policy?.version : version
    if (! key || (card && ! edition))
      return invalid
    return {
      status: 'ready', url: `/legal/${key}/${version ?? 'latest'}`, title: target.title,
      legal: card && edition ? { key, version: edition, description: target.description, policy: target.policy } : undefined,
    }
  }

  function resolveArchiveResource(value: string | undefined, use: ArchiveDestinationKind, tag: string, kind?: ContentHtmlSourceKind, from?: number): { resource: ContentHtmlResource, kind?: ContentHtmlSourceKind } {
    const source = authoredArchiveUrl(value, tag)
    const historical = from === undefined ? undefined : options.historicalReferences?.get(from)
    const stable = parseIdReference(historical ?? source ?? '')
    if (stable) {
      const key = `${stable.scheme}/${stable.id}/${stable.version ?? ''}`
      const pending = options.pendingCards === 'initial' || options.pendingCards?.has(key)
      if (stable.scheme === 'att') {
        const file = byId.get(stable.id)
        const folder = options.folderTargets?.get(stable.id)
        if (file)
          return { resource: fileResource(file, use, stable.suffix), kind }
        if (folder && ! options.attachmentsLoading)
          return resolveFolder(folder, use, kind)
        return { resource: options.attachmentsLoading || pending ? { status: 'pending' } : invalid, kind }
      }
      const target = options.entryTargets?.get(key)
      if (use !== 'link')
        return { resource: invalid, kind }
      if (stable.scheme === 'legal') {
        if (! target)
          return { resource: pending ? { status: 'pending' } : invalid, kind }
        return { resource: legalResource(target.key, stable.version, target, kind === 'legal', stable.latest), kind }
      }
      // Draft SSR can already have the published catalog before CodeMirror resolves IDs.
      const story = storiesById.get(stable.id)
      if (kind === 'story' && ! story)
        return { resource: pending || options.storiesLoading ? { status: 'pending' } : invalid, kind }
      if (! target && (! pending || kind !== 'story'))
        return { resource: pending ? { status: 'pending' } : invalid, kind }
      return { resource: {
        status: 'ready', url: withReferenceSuffix(story_path(stable.id), stable.suffix),
        story: kind === 'story' && story ? storyPresentation(story, cover => webResource(cover, 'cover')) : undefined,
      }, kind }
    }
    const reference = source && parseArchiveReference(source)
    if (reference) {
      if (options.historicalReferences)
        return { resource: invalid, kind }
      if (reference.scheme === 'story') {
        const key = content_name_key(reference.target)
        const story = stories.get(key)
        const id = story?.id ?? storyLinks.get(key)
        if (use !== 'link' || ! id || (kind === 'story' && ! story))
          return { resource: invalid, kind }
        const url = withReferenceSuffix(story_path(id), reference.suffix)
        const resource: ContentHtmlResource = { status: 'ready', url, story: kind === 'story' && story ? storyPresentation(story, cover => webResource(cover, 'cover')) : undefined }
        return { resource, kind }
      }
      if (reference.scheme === 'legal') {
        const target = legal.get(reference.version === undefined ? reference.policyKey : reference.target)
        return { resource: use === 'link' && target ? legalResource(reference.policyKey, reference.version, target, kind === 'legal') : invalid, kind }
      }
      const file = byPath.get(content_name_key(reference.target))
      if (file)
        return { resource: fileResource(file, use, reference.suffix), kind }
      if (is_attachment_folder(attachments, reference.target, folders))
        return resolveFolder(reference.target, use, kind)
      return { resource: options.attachmentsLoading ? { status: 'pending' } : invalid, kind }
    }

    return { resource: webResource(value, use, tag), kind }
  }

  function webResource(value: string | undefined, use: ArchiveDestinationKind, tag?: string): ContentHtmlResource {
    const allowed = tag === undefined || !! authoredArchiveUrl(value, tag)
    const url = nativeWebUrl(value, use, ! allowed)
    if (! url || use === 'file')
      return invalid
    const resolved = new URL(url, origin)
    // Fixed attachment URLs still require viewer-scoped access even on native HTML elements.
    if (! options.origin || resolved.origin === origin) {
      try {
        const route = archiveAttachmentRoute(resolved.pathname)
        if (route !== undefined) {
          const id = Number(route)
          const file = Number.isSafeInteger(id) && id > 0 ? byId.get(String(id)) : undefined
          if (! file && allowed && options.attachmentsLoading)
            return { status: 'pending' }
          const resource = file ? fileResource(file, use, resolved.search + resolved.hash) : invalid
          return allowed || resource.status === 'denied' ? resource : invalid
        }
      }
      catch { return invalid }
    }
    return allowed ? { status: 'ready', url } : invalid
  }

  const layout = createArchiveLayout(options)
  function project(nodes: readonly ArchiveNode[], inline = false, anchors = true, inPre = false): ContentHtmlNode[] {
    return nodes.map((node, index) => {
      // Match the browser's newline preprocessing when Vue serializes preformatted text into SSR HTML.
      if (node.type === 'text')
        return { type: 'text', text: inPre ? node.text.replace(/\r\n?/gu, '\n') : node.text }
      const { tag } = node
      if (tag === 'good' && ! options.canReadPrivate) {
        const placement = layout.blockPlacement(nodes, index, inline)
        const line = lineAt && anchors && ! inline && placement ? lineAt(node.from) : undefined
        return { type: 'redacted', placement: placement ? 'block' : 'inline', ... (line === undefined ? {} : { line }) }
      }

      // The parser drops invalid URLs from attrs but keeps their authored attribute names.
      const image = tag === 'img' || tag === 'image-card'
      const media = tag === 'audio' || tag === 'video' || tag === 'source'
      const iframe = tag === 'iframe' || tag === 'iframe-card'
      const destination = node.attrs[tag === 'a' ? 'href' : 'src']
      let resource: ContentHtmlResource | undefined
      let sourceKind: ContentHtmlSourceKind | undefined
      if (tag === 'a' && node.attributes.some(attr => attr.name === 'href')) {
        resource = webResource(destination, 'link', tag)
        sourceKind = 'link'
      }
      else if (tag === 'link-card' || tag === 'file-card' || tag === 'content-card') {
        const bareAttachment = tag === 'link-card' && referenceProtocol(destination ?? '') === 'att'
          && ! node.children.some(child => child.type === 'element' || !! child.text.trim())
        const use = tag === 'file-card' || bareAttachment ? 'file' : 'link'
        const kind = tag === 'content-card' ? (referenceProtocol(destination ?? '') === 'legal' ? 'legal' : 'story') : use
        const target = resolveArchiveResource(destination, use, tag, kind, node.attributes.find(attr => attr.name === 'src')?.valueFrom)
        resource = target.resource
        sourceKind = target.kind
      }
      else if (iframe) {
        const url = archiveIframeUrl(destination ?? '')
        resource = url ? { status: 'ready', url } : invalid
      }
      else if (tag === 'image-card') {
        resource = resolveArchiveResource(destination, 'image', tag, undefined, node.attributes.find(attr => attr.name === 'src')?.valueFrom).resource
      }
      else if (image || (media && destination !== undefined)) {
        resource = webResource(destination, image ? 'image' : 'media', tag)
      }
      const poster = tag === 'video' && node.attrs.poster !== undefined ? webResource(node.attrs.poster, 'image', tag) : undefined
      const blocked = resource?.status === 'denied'
      const keepsChildren = ! blocked || image
      const block = layout.isBlock(nodes, index, inline, keepsChildren)
      const line = lineAt && anchors && ! inline && (block || (archiveCardTags.has(tag) && layout.blockPlacement(nodes, index, inline))) ? lineAt(node.from) : undefined
      const endLine = lineAt && line !== undefined && tag === 'carousel' && node.closeTo !== undefined ? lineAt(node.closeTo - 1) + 1 : undefined
      return {
        type: 'element', tag,
        attrs: blocked ? {} : presentationAttrs(node),
        children: keepsChildren ? project(node.children, archiveChildrenInline(tag, inline), anchors && ! anchorWrappers.has(tag), inPre || tag === 'pre') : [],
        block,
        ... (line === undefined ? {} : { line }),
        ... (endLine === undefined ? {} : { endLine }),
        ... (resource ? { resource } : {}),
        ... (poster && ! blocked ? { poster } : {}),
        ... (sourceKind ? { sourceKind } : {}),
      }
    })
  }

  const { title, labels, time, description, cover } = document.meta
  return {
    meta: { title, labels, time, description, cover: cover ? resolveArchiveResource(cover, 'cover', 'cover').resource : undefined },
    nodes: project(document.nodes),
  }
}
