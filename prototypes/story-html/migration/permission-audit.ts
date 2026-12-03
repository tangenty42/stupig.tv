import type { ArchiveDocument, ArchiveNode } from '@stupig/stml'
import type { MigrationAttachment, MigrationCatalog } from '@stupig/stml/markdown-migration-audit'
import type { ContentHtmlNode, ContentHtmlResource } from '../../../server/shared/content-html-view.ts'
import type { ContentStoryAttachment, ContentStorySummary } from '../../../server/shared/types/content.ts'
import { randomUUID } from 'node:crypto'
/* eslint-disable perfectionist/sort-imports -- Frozen cutover bundles depend on this import order. */
import { projectContentHtml } from '../../../server/shared/content-html-view.ts'
import { attachment_mime_type, attachment_name_without_private_suffix } from '../../../server/shared/content-markdown.ts'
import { parseArchiveReference } from '@stupig/stml/references'
/* eslint-enable perfectionist/sort-imports */

interface ExpectedPrivateResource {
  replacementUrl: string | undefined
}

const origin = 'https://permission-rehearsal.invalid'
const media = new Set(['audio', 'video', 'source'])
const images = new Set(['img', 'image-card'])
const links = new Set(['a', 'file-card', 'link-card'])

function key(name: string) {
  return name.normalize('NFC').toLowerCase()
}

function privatePath(path: string) {
  return path.split('/').some(segment => segment.endsWith('.good'))
}

function fixedAttachmentId(value: string) {
  try {
    const url = new URL(value, origin)
    if (url.origin !== origin)
      return undefined
    const path = decodeURIComponent(url.pathname).replace(/\/{2,}/gu, '/')
    const match = /^\/api\/links\/attachments\/([^/]+)\/?$/u.exec(path)
    const id = Number(match?.[1])
    if (Number.isSafeInteger(id) && id > 0)
      return String(id)
  }
  catch { /* Ignore non-URLs when inspecting plain DTO strings. */ }
}

export function auditPermissionProjection(document: ArchiveDocument, catalog: MigrationCatalog, source?: string) {
  const token = randomUUID()
  const byPath = new Map(catalog.attachments.map(item => [key(item.path), item]))
  const byId = new Map(catalog.attachments.filter(item => ! item.isFolder).map(item => [String(item.id), item]))
  const folders = new Set<string>()
  for (const item of catalog.attachments) {
    const parts = item.path.split('/')
    if (! item.isFolder)
      parts.pop()
    while (parts.length) {
      folders.add(key(parts.join('/')))
      parts.pop()
    }
  }

  function restricted(item: MigrationAttachment) {
    if (item.isPrivate !== undefined)
      return item.isPrivate
    const path = key(item.path)
    const original = byPath.get(`${path}.good`)
    return privatePath(path) && (item.isFolder || path.endsWith('.good') || ! original || !! original.isFolder)
  }

  function publicTwin(item: MigrationAttachment) {
    const path = key(item.path)
    if (item.isFolder || ! path.endsWith('.good') || item.hasRedacted === false)
      return undefined
    const twin = byPath.get(path.slice(0, - 5))
    return twin && ! twin.isFolder && ! restricted(twin) ? twin : undefined
  }

  function syntheticUrl(item: MigrationAttachment) {
    return `/api/links/attachments/${item.id}?version=${restricted(item) ? token : 'public'}-${item.id}`
  }

  function mimeType(item: MigrationAttachment) {
    return attachment_mime_type(attachment_name_without_private_suffix(item.path))
  }

  function expected(destination: string | undefined, image: boolean): ExpectedPrivateResource | undefined {
    if (! destination)
      return undefined
    const ref = parseArchiveReference(destination)
    if (ref?.scheme === 'content')
      return undefined
    const logicalPath = ref?.scheme === 'att' ? key(ref.target) : undefined
    const item = logicalPath ? byPath.get(logicalPath) : byId.get(fixedAttachmentId(destination) ?? '')
    if (! item)
      return logicalPath && folders.has(logicalPath) && privatePath(logicalPath) ? { replacementUrl: undefined } : undefined
    if (! restricted(item))
      return undefined
    const twin = publicTwin(item)
    const compatible = twin && (! image || mimeType(twin)?.startsWith('image/'))
    return { replacementUrl: compatible ? syntheticUrl(twin) : undefined }
  }

  const attachments = [... byId.values()].map((item): ContentStoryAttachment => {
    const twin = publicTwin(item)
    const mime = mimeType(item)
    const image = !! mime?.startsWith('image/')
    return {
      id: Number(item.id), file_name: item.path, file_size: 0, mime_type: mime, is_image: image,
      is_private: restricted(item), is_redaction: ! restricted(item) && !! byPath.get(`${key(item.path)}.good`),
      version: 'rehearsal', url: syntheticUrl(item), redacted_url: twin ? syntheticUrl(twin) : null,
      image: image ? { revision: 1, width: 1, height: 1, lqip: restricted(item) ? token : null, has_original: restricted(item) } : undefined,
    }
  })
  const stories = catalog.stories.map((story): ContentStorySummary => ({
    id: Number(story.id), title: story.title, labels: [], event_precision: 'day', event_dates: [],
    created_at: '', updated_at: '', desc: null, cover: null, cover_label: null, cover_version: null, cover_url: null,
  }))
  const report = {
    checked: false,
    expectedRedactions: 0,
    verifiedRedactions: 0,
    expectedDenials: 0,
    verifiedDenials: 0,
    expectedPrivateRegions: 0,
    verifiedPrivateRegions: 0,
    mismatches: 0,
    privateRouteLeaks: 0,
  }

  const view = projectContentHtml(document, { canReadPrivate: false, attachments, folders: [... folders], origin, source, sourceAnchors: true, stories })
  if (! view)
    return report
  report.checked = true

  function check(expectedResource: ExpectedPrivateResource | undefined, actual: ContentHtmlResource | undefined) {
    if (! expectedResource)
      return
    if (expectedResource.replacementUrl !== undefined) {
      report.expectedRedactions ++
      if (actual?.status === 'ready' && actual.privacy === 'redacted' && actual.url === expectedResource.replacementUrl
        && actual.attachmentUrl === expectedResource.replacementUrl) {
        report.verifiedRedactions ++
      }
      else {
        report.mismatches ++
      }
    }
    else {
      report.expectedDenials ++
      if (actual?.status === 'denied' && Object.keys(actual).length === 1)
        report.verifiedDenials ++
      else
        report.mismatches ++
    }
  }

  function compare(nodes: readonly ArchiveNode[], projected: readonly ContentHtmlNode[]) {
    if (nodes.length !== projected.length)
      report.mismatches ++
    for (const [index, node] of nodes.entries()) {
      const output = projected[index]
      if (node.type === 'text')
        continue
      if (node.tag === 'good') {
        report.expectedPrivateRegions ++
        if (output?.type === 'redacted' && Object.keys(output).length === 2)
          report.verifiedPrivateRegions ++
        else
          report.mismatches ++
        continue
      }
      const element = output?.type === 'element' ? output : undefined
      const isImage = images.has(node.tag)
      const destination = links.has(node.tag) || isImage || media.has(node.tag)
        ? node.attrs[node.tag === 'a' ? 'href' : 'src']
        : undefined
      const primary = expected(destination, isImage)
      check(primary, element?.resource)
      if (primary && primary.replacementUrl === undefined) {
        // Denied images keep captions, but a denied link removes its label.
        if (element && Object.keys(element.attrs).length)
          report.mismatches ++
        if (! isImage) {
          if (element?.children.length || element?.poster)
            report.mismatches ++
          continue
        }
      }
      if (node.tag === 'video')
        check(expected(node.attrs.poster, true), element?.poster)
      compare(node.children, element?.children ?? [])
    }
  }

  function inspect(value: unknown) {
    if (typeof value === 'string') {
      const id = fixedAttachmentId(value)
      const original = id ? byId.get(id) : undefined
      if (value.includes(token) || (original && restricted(original)))
        report.privateRouteLeaks ++
    }
    else if (value && typeof value === 'object') {
      for (const part of Object.values(value))
        inspect(part)
    }
  }

  check(expected(document.meta?.cover, true), view.meta.cover)
  compare(document.nodes, view.nodes)
  inspect(view)
  return report
}
