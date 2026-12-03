import type { ArchiveDocument, ArchiveElement, ArchiveMeta, ArchiveNode } from '../../prototypes/story-html/src/core'
import type { ContentStoryAttachment, ContentStorySummary } from './types/content'
import { archiveProtocol, parseArchiveReference } from '../../prototypes/story-html/src/references'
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
}

type ResourceUse = 'link' | 'file' | 'image' | 'cover' | 'media'

const fallbackOrigin = 'https://archive.invalid'
const denied = Object.freeze({ status: 'denied' } as const)
const invalid = Object.freeze({ status: 'invalid' } as const)
const flowTags = new Set('article aside audio blockquote caption col colgroup dd details div dl dt figcaption figure h1 h2 h3 h4 h5 h6 hr iframe iframe-card li ol p pre section table tbody td tfoot th thead tr ul video'.split(' '))
const phrasingTags = new Set('a abbr b bdi bdo cite code del dt em h1 h2 h3 h4 h5 h6 i ins kbd mark p pre q rp rt ruby s samp small span strong sub summary sup time u var'.split(' '))
const movableCardTags = new Set(['carousel', 'good', 'image-card', 'link-card'])
const anchorWrappers = new Set(['carousel', 'good', 'image-card', 'iframe-card', 'link-card'])
const standaloneCards = new Set(['file-card', 'image-card', 'link-card'])

function webUrl(value: string | null | undefined, use: ResourceUse) {
  if (! value || /[\s\p{Cc}\\<>]/u.test(value) || value.startsWith('//'))
    return null
  if (use === 'link' && /^(?:mailto|tel):.+/i.test(value))
    return value
  try {
    const url = new URL(value, fallbackOrigin)
    if ((url.protocol === 'https:' || url.protocol === 'http:') && ! url.username && ! url.password)
      return value
  }
  catch { /* Invalid URLs render as a placeholder. */ }
  return null
}

function iframeUrl(value: string | undefined, alias: boolean) {
  const url = webUrl(alias ? value?.replace(/^iframe:\/\//i, 'https://') : value, 'media')
  if (! url || ! /^https:\/\/[^/]/i.test(url))
    return null
  const parsed = new URL(url)
  return parsed.origin === 'https://player.bilibili.com' && parsed.pathname === '/player.html' ? parsed.href : null
}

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

function hasFlow(nodes: readonly ArchiveNode[]): boolean {
  return nodes.some(node => node.type === 'element' && (flowTags.has(node.tag) || (movableCardTags.has(node.tag) && hasFlow(node.children))))
}

function imagePresentation(image: ContentStoryAttachment['image']) {
  if (! image)
    return undefined
  const { revision, width, height, lqip, has_original } = image
  return { revision, width, height, lqip, has_original }
}

function storyPresentation(story: ContentStorySummary, resolveCover: (source: string) => ContentHtmlResource): ContentHtmlStory {
  const { id, title, labels, event_precision, event_dates, created_at, updated_at, desc } = story
  const url = webUrl(story.cover_url, 'cover')
  let cover: ContentHtmlResource | undefined
  if (url)
    cover = { status: 'ready', url, image: imagePresentation(story.cover_image) }
  else if (story.cover)
    cover = /^(?:https?:\/\/|\/[^/])/i.test(story.cover) ? resolveCover(story.cover) : invalid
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

function blockPlacement(nodes: readonly ArchiveNode[], index: number, inline: boolean, source?: string) {
  const node = nodes[index]!
  if (inline || node.type !== 'element')
    return false
  if (hasFlow(node.children))
    return true
  if (source !== undefined) {
    const lineStart = source.lastIndexOf('\n', node.from - 1) + 1
    const lineEnd = source.indexOf('\n', node.from)
    if (source.slice(lineStart, node.from).trim())
      return false
    return (lineEnd >= 0 && node.to > lineEnd) || ! source.slice(node.to, lineEnd < 0 ? source.length : lineEnd).trim()
  }
  const previous = nodes[index - 1]
  const next = nodes[index + 1]
  return (! previous || (previous.type === 'text' && (/\n[\t ]*$/u.test(previous.text) || (index === 1 && ! previous.text.trim()))))
    && (! next || (next.type === 'text' && (/^[\t \r]*\n/u.test(next.text) || (index === nodes.length - 2 && ! next.text.trim()))))
}

function presentationAttrs({ attrs }: ArchiveElement) {
  const { href: _href, src: _src, poster: _poster, ... presentation } = attrs
  return presentation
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

  function fileResource(file: ContentStoryAttachment, use: ResourceUse, suffix: string): ContentHtmlResource {
    const restricted = isPrivate(file)
    if (restricted && (! options.canReadPrivate || use === 'cover' || ! file.url)) {
      const path = attachment_redaction_path(file.file_name)
      const twin = path ? byPath.get(content_name_key(path)) : undefined
      const publicTwin = twin && ! isPrivate(twin) ? twin : undefined
      const url = webUrl(file.redacted_url ?? publicTwin?.url, use)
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
    const url = webUrl(file.url, use)
    if (! url || ((use === 'image' || use === 'cover') && ! file.is_image))
      return invalid
    return {
      status: 'ready', url: withReferenceSuffix(url, suffix), attachmentUrl: url, downloadName: file.file_name,
      title: attachment_name_without_private_suffix(attachment_base_name(file.file_name)), bytes: file.file_size, mime: file.mime_type,
      privacy: restricted ? 'private' : file.is_redaction ? 'redacted' : undefined, image: imagePresentation(file.image),
    }
  }

  function resolve(value: string | undefined, use: ResourceUse, kind?: ContentHtmlSourceKind): { resource: ContentHtmlResource, kind?: ContentHtmlSourceKind } {
    const reference = value && parseArchiveReference(value)
    if (reference) {
      if (reference.scheme === 'content') {
        const story = stories.get(content_name_key(reference.target))
        if (use !== 'link' || ! story)
          return { resource: invalid, kind }
        const url = withReferenceSuffix(`/content/${story.id}`, reference.suffix)
        const resource: ContentHtmlResource = { status: 'ready', url, story: kind === 'story' ? storyPresentation(story, source => resolve(source, 'cover').resource) : undefined }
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

    // An authored fixed attachment link must use the same viewer-scoped
    // resolution as att://, including when its version appears in the source.
    const url = value && ! archiveProtocol(value) ? webUrl(value, use) : null
    if (! url || use === 'file')
      return { resource: invalid, kind }
    const resolved = new URL(url, origin)
    if (! options.origin || resolved.origin === origin) {
      try {
        const path = decodeURIComponent(resolved.pathname).replace(/\/{2,}/gu, '/')
        const route = /^\/api\/links\/attachments\/([^/]+)\/?$/u.exec(path)
        if (route) {
          const id = Number(route[1])
          const file = Number.isSafeInteger(id) && id > 0 ? byId.get(String(id)) : undefined
          return { resource: file ? fileResource(file, use, resolved.search + resolved.hash) : invalid, kind }
        }
      }
      catch { return { resource: invalid, kind } }
    }
    const resource: ContentHtmlResource = { status: 'ready', url }
    return { resource, kind }
  }

  function project(nodes: readonly ArchiveNode[], inline = false, anchors = true): ContentHtmlNode[] {
    return nodes.map((node, index) => {
      if (node.type === 'text')
        return { type: 'text', text: node.text }
      const { tag } = node
      const placement = (tag === 'good' || tag === 'carousel') && blockPlacement(nodes, index, inline, options.source)
      if (tag === 'good' && ! options.canReadPrivate) {
        const line = lineAt && anchors && ! inline && placement ? lineAt(node.from) : undefined
        return { type: 'redacted', placement: placement ? 'block' : 'inline', ... (line === undefined ? {} : { line }) }
      }

      const link = tag === 'a' || tag === 'link-card' || tag === 'file-card'
      const image = tag === 'img' || tag === 'image-card'
      const media = tag === 'audio' || tag === 'video' || tag === 'source'
      const iframe = tag === 'iframe' || tag === 'iframe-card'
      const destination = node.attrs[tag === 'a' ? 'href' : 'src']
      let resource: ContentHtmlResource | undefined
      let sourceKind: ContentHtmlSourceKind | undefined
      if (link) {
        const bare = tag === 'link-card' && ! node.children.some(child => child.type === 'element' || !! child.text.trim())
        const protocol = archiveProtocol(destination ?? '')
        const use = tag === 'file-card' || (bare && protocol === 'att') ? 'file' : 'link'
        const target = resolve(destination, use, use === 'file' ? 'file' : bare && protocol === 'content' ? 'story' : 'link')
        resource = target.resource
        sourceKind = target.kind
      }
      else if (iframe) {
        const url = iframeUrl(destination, tag === 'iframe-card')
        resource = url ? { status: 'ready', url } : invalid
      }
      else if (image || (media && destination !== undefined)) {
        resource = resolve(destination, image ? 'image' : 'media').resource
      }
      const poster = tag === 'video' && node.attrs.poster !== undefined ? resolve(node.attrs.poster, 'image').resource : undefined
      const blocked = resource?.status === 'denied'
      const keepsChildren = ! blocked || image
      const block = flowTags.has(tag) || placement || (keepsChildren && movableCardTags.has(tag) && hasFlow(node.children))
      const line = lineAt && anchors && ! inline && (block || (standaloneCards.has(tag) && blockPlacement(nodes, index, inline, options.source))) ? lineAt(node.from) : undefined
      const endLine = lineAt && line !== undefined && tag === 'carousel' && node.closeTo !== undefined ? lineAt(node.closeTo - 1) + 1 : undefined
      return {
        type: 'element', tag,
        attrs: blocked ? {} : presentationAttrs(node),
        children: keepsChildren ? project(node.children, inline || phrasingTags.has(tag), anchors && ! anchorWrappers.has(tag)) : [],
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
    meta: { title, labels, time, desc, cover: cover ? resolve(cover, 'cover').resource : undefined },
    nodes: project(document.nodes),
  }
}
