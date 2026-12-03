import type { ArchiveDocument, ArchiveElement, ArchiveMeta, ArchiveNode } from '@stupig/stml'
import type { ArchiveQuoteVariant } from '@stupig/stml/quote-variants'
import type { ArchiveDestinationKind } from '@stupig/stml/urls'
import type { ContentStoryAttachment, ContentStorySummary } from './types/content'
import { archiveCardTags } from '@stupig/stml'
import { archiveChildrenInline, createArchiveLayout } from '@stupig/stml/archive-layout'
import { archiveProtocol, parseArchiveReference } from '@stupig/stml/references'
import { archiveAttachmentRoute, archiveIframeUrl, authoredArchiveUrl, nativeWebUrl } from '@stupig/stml/urls'
import { attachment_base_name, attachment_name_without_private_suffix, attachment_path_is_private, attachment_privacy, attachment_redaction_path, folder_item_count, is_attachment_folder } from './content-markdown'
import { content_name_key } from './content-reference'

export type ContentHtmlSourceKind = 'link' | 'file' | 'story' | 'folder'

export interface ContentHtmlStory extends Pick<ContentStorySummary, 'id' | 'title' | 'labels' | 'event_precision' | 'event_dates' | 'created_at' | 'updated_at' | 'desc'> {
  cover?: ContentHtmlResource
  coverAlt?: string
}

export type ContentHtmlResource
  = | {
    status: 'ready'
    url: string
    privacy?: 'private' | 'redacted'
    image?: ContentStoryAttachment['image']
    title?: string
    folder?: string
    bytes?: number
    mime?: string | null
    itemCount?: number
    story?: ContentHtmlStory
    attachmentUrl?: string
    downloadName?: string
  }
  | { status: 'denied' | 'invalid' }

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
  meta: Pick<ArchiveMeta, 'title' | 'labels' | 'time' | 'desc'> & { cover?: ContentHtmlResource }
  nodes: ContentHtmlNode[]
}

export interface ContentHtmlViewOptions {
  canReadPrivate: boolean
  attachments?: readonly ContentStoryAttachment[]
  stories?: readonly ContentStorySummary[]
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
const cutoverAlertVariants = { note: 'info', tip: 'tip', important: 'warning', warning: 'warning', caution: 'error' } as const satisfies Record<string, ArchiveQuoteVariant>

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

function imagePresentation(image: ContentStoryAttachment['image']) {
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
  const coverAlt = cover?.status === 'ready' ? story.cover_label?.trim() || fallbackAlt : undefined
  return {
    id, title, labels: [... labels], event_precision, event_dates: [... event_dates], created_at, updated_at, desc, cover, coverAlt,
  }
}

function sourcePositions(document: ArchiveDocument, options: ContentHtmlViewOptions, includeSourcePositions: boolean) {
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

// The frozen Markdown cutover writes its generated title as a plain <p><strong>…</strong></p>.
function projectCutoverAlert(node: ArchiveElement): ArchiveElement {
  if (node.tag !== 'blockquote' || node.attrs.var !== undefined || node.attrs.title !== undefined)
    return node
  const kind = /^markdown-alert markdown-alert-(\w+)$/u.exec(node.attrs.class ?? '')?.[1]
  if (! kind || ! Object.hasOwn(cutoverAlertVariants, kind))
    return node
  const index = node.children.findIndex(child => child.type !== 'text' || child.text.trim())
  const paragraph = node.children[index]
  const strong = paragraph?.type === 'element' && paragraph.tag === 'p' && paragraph.attributes.length === 0 && paragraph.children.length === 1 ? paragraph.children[0] : undefined
  if (strong?.type !== 'element' || strong.tag !== 'strong' || strong.attributes.length || strong.children.length !== 1 || strong.children[0]?.type !== 'text')
    return node
  const { class: _class, ... attrs } = node.attrs
  return {
    ... node,
    attrs: { ... attrs, var: cutoverAlertVariants[kind as keyof typeof cutoverAlertVariants], title: strong.children[0].text },
    children: node.children.slice(index + 1),
  }
}

/** Project a freshly parsed archive using catalogs from the current viewer's read scope. */
export function projectContentHtml(document: ArchiveDocument, options: ContentHtmlViewOptions): ContentHtmlView | null {
  return createContentHtmlView(document, options, options.canReadPrivate)
}

/** The author already has the entire source, including when simulating the public view. */
export function projectAuthoredContentHtml(document: ArchiveDocument, source: string, options: Omit<ContentHtmlViewOptions, 'source' | 'sourceAnchors'>): ContentHtmlView | null {
  return createContentHtmlView(document, { ... options, source, sourceAnchors: true }, true)
}

function createContentHtmlView(document: ArchiveDocument, options: ContentHtmlViewOptions, includeSourcePositions: boolean): ContentHtmlView | null {
  if (! document.meta || (! options.canReadPrivate && (! document.structureValid || document.diagnostics.some(issue => issue.severity === 'error'))))
    return null

  const attachments = options.attachments ?? []
  const folders = options.folders ?? []
  const byPath = new Map(attachments.map(item => [content_name_key(item.file_name), item]))
  const byId = new Map(attachments.flatMap(item => item.id === undefined ? [] : [[String(item.id), item] as const]))
  const stories = new Map(options.stories?.map(story => [content_name_key(story.title), story]))
  const hasPathPrivacy = attachment_privacy(attachments.map(item => ({ path: item.file_name, is_folder: false })))
  const isPrivate = (item: ContentStoryAttachment) => item.is_private ?? hasPathPrivacy(item.file_name, false)
  const lineAt = sourcePositions(document, options, includeSourcePositions)
  const origin = options.origin ? new URL(options.origin).origin : fallbackOrigin

  function fileResource(file: ContentStoryAttachment, use: ArchiveDestinationKind, suffix: string): ContentHtmlResource {
    const restricted = isPrivate(file)
    if (restricted && (! options.canReadPrivate || use === 'cover' || ! file.url)) {
      const path = attachment_redaction_path(file.file_name)
      const twin = path ? byPath.get(content_name_key(path)) : undefined
      const publicTwin = twin && ! isPrivate(twin) ? twin : undefined
      const url = nativeWebUrl(file.redacted_url ?? publicTwin?.url, use)
      if (! url)
        return denied
      if ((use === 'image' || use === 'cover') && publicTwin && ! publicTwin.is_image)
        return invalid
      return {
        status: 'ready', url, privacy: 'redacted', image: imagePresentation(file.redacted_image ?? publicTwin?.image),
        attachmentUrl: url, downloadName: publicTwin?.file_name, title: path ? attachment_base_name(publicTwin?.file_name ?? path) : undefined,
        mime: publicTwin?.mime_type ?? file.mime_type, bytes: publicTwin?.file_size ?? file.file_size,
      }
    }
    const url = nativeWebUrl(file.url, use)
    if (! url || ((use === 'image' || use === 'cover') && ! file.is_image))
      return invalid
    return {
      status: 'ready', url: withReferenceSuffix(url, suffix), attachmentUrl: url, downloadName: file.file_name,
      title: attachment_name_without_private_suffix(attachment_base_name(file.file_name)), bytes: file.file_size, mime: file.mime_type,
      privacy: restricted ? 'private' : file.is_redaction ? 'redacted' : undefined, image: imagePresentation(file.image),
    }
  }

  function resolveArchiveResource(value: string | undefined, use: ArchiveDestinationKind, tag: string, kind?: ContentHtmlSourceKind): { resource: ContentHtmlResource, kind?: ContentHtmlSourceKind } {
    const source = authoredArchiveUrl(value, tag)
    const reference = source && parseArchiveReference(source)
    if (reference) {
      if (reference.scheme === 'content') {
        const story = stories.get(content_name_key(reference.target))
        if (use !== 'link' || ! story)
          return { resource: invalid, kind }
        const url = withReferenceSuffix(`/content/${story.id}`, reference.suffix)
        const resource: ContentHtmlResource = { status: 'ready', url, story: kind === 'story' ? storyPresentation(story, cover => webResource(cover, 'cover')) : undefined }
        return { resource, kind }
      }
      const file = byPath.get(content_name_key(reference.target))
      if (file)
        return { resource: fileResource(file, use, reference.suffix), kind }
      if (is_attachment_folder(attachments, reference.target, folders)) {
        const restricted = attachment_path_is_private(reference.target)
        const folderKind = use === 'file' ? 'folder' as const : kind
        if (restricted && ! options.canReadPrivate)
          return { resource: denied, kind: folderKind }
        if (use === 'file') {
          const resource: ContentHtmlResource = {
            status: 'ready', url: '', folder: reference.target, title: attachment_base_name(reference.target),
            itemCount: folder_item_count(attachments, reference.target, folders), privacy: restricted ? 'private' : undefined,
          }
          return { resource, kind: folderKind }
        }
      }
      return { resource: invalid, kind }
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
    return nodes.map((raw, index) => {
      // Match the browser's newline preprocessing when Vue serializes preformatted text into SSR HTML.
      if (raw.type === 'text')
        return { type: 'text', text: inPre ? raw.text.replace(/\r\n?/gu, '\n') : raw.text }
      const node = projectCutoverAlert(raw)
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
      else if (tag === 'link-card' || tag === 'file-card' || tag === 'story-card') {
        const bareAttachment = tag === 'link-card' && archiveProtocol(destination ?? '') === 'att'
          && ! node.children.some(child => child.type === 'element' || !! child.text.trim())
        const use = tag === 'file-card' || bareAttachment ? 'file' : 'link'
        const kind = tag === 'story-card' ? 'story' : use
        const target = resolveArchiveResource(destination, use, tag, kind)
        resource = target.resource
        sourceKind = target.kind
      }
      else if (iframe) {
        const url = archiveIframeUrl(destination ?? '')
        resource = url ? { status: 'ready', url } : invalid
      }
      else if (tag === 'image-card') {
        resource = resolveArchiveResource(destination, 'image', tag).resource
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

  const { title, labels, time, desc, cover } = document.meta
  return {
    meta: { title, labels, time, desc, cover: cover ? resolveArchiveResource(cover, 'cover', 'cover').resource : undefined },
    nodes: project(document.nodes),
  }
}
