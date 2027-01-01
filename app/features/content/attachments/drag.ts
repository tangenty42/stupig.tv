import type { ImageAttachment } from '@shared/content/attachment-path'
import type { ContentAttachment } from '@shared/types/content'
import { content_name_key } from '@shared/content-reference'
import { attachment_folder_of, compare_attachment_names } from '@shared/content/attachment-path'
import { formatIdReference, validReferenceId } from '@stupig/stml/id-references'
import { attachmentCardMarkup, attachmentGroupMarkup, formatArchiveReference } from '@stupig/stml/references'

export const content_attachment_drag_type = 'application/x-stupig-content-attachment'
export const content_folder_drag_type = 'application/x-stupig-content-folder'

export interface ContentFolderDragData {
  folder: string
  file_names?: string[]
}

export type ContentAttachmentDragData = Pick<ContentAttachment, 'file_name' | 'is_image' | 'url'> & {
  /** All file names being dragged when a multi-selection is dragged; absent for single drags. */
  file_names?: string[]
}

export function attachment_id_url(id: number | string) {
  if (typeof id === 'number' && ! Number.isSafeInteger(id))
    return ''
  return validReferenceId(String(id)) ? formatIdReference({ scheme: 'att', id: String(id), suffix: '' }) : ''
}

export function content_attachment_stml(attachment: ImageAttachment, id?: number | string) {
  const src = id === undefined
    ? formatArchiveReference('att', attachment.file_name)
    : attachment_id_url(id)
  if (! src)
    return ''
  return attachmentCardMarkup(src, attachment.is_image)
}

export type AttachmentStmlItem = { path: string } & ({ kind: 'folder' } | { kind: 'file', is_image: boolean })
export type FolderStmlMode = 'folder' | 'files' | 'images'

export function resolve_stml_selection(paths: readonly string[], attachments: readonly ImageAttachment[], folders: readonly string[]) {
  const items = new Map<string, AttachmentStmlItem>()
  for (const path of folders)
    items.set(content_name_key(path), { path, kind: 'folder' })
  for (const file of attachments)
    items.set(content_name_key(file.file_name), { path: file.file_name, kind: 'file', is_image: file.is_image })
  return paths.flatMap(path => items.get(content_name_key(path)) ?? [])
}

export function content_selection_stml(selection: readonly AttachmentStmlItem[], attachments: readonly ImageAttachment[], mode: FolderStmlMode, carousel: boolean, ids?: ReadonlyMap<string, number>) {
  const serialize = (file: ImageAttachment) => content_attachment_stml(file, ids ? ids.get(file.file_name) ?? 0 : undefined)
  const children = new Map<string, ImageAttachment[]>()
  if (mode !== 'folder') {
    const folder_keys = new Set(selection.filter(item => item.kind === 'folder').map(item => content_name_key(item.path)))
    for (const file of attachments) {
      const parent = attachment_folder_of(file.file_name)
      if (! parent || (mode === 'images' && ! file.is_image))
        continue
      const key = content_name_key(parent)
      if (! folder_keys.has(key))
        continue
      const siblings = children.get(key) ?? []
      siblings.push(file)
      children.set(key, siblings)
    }
  }
  const lines: string[] = []
  const seen = new Set<string>()
  const empty_folders: string[] = []
  const append = (path: string, stml: string) => {
    const key = content_name_key(path)
    if (stml && ! seen.has(key)) {
      seen.add(key)
      lines.push(stml)
    }
  }
  for (const item of selection) {
    if (item.kind === 'file') {
      append(item.path, serialize({ file_name: item.path, is_image: item.is_image }))
    }
    else if (mode === 'folder') {
      append(item.path, serialize({ file_name: item.path, is_image: false }))
    }
    else {
      const files = children.get(content_name_key(item.path))
      if (! files?.length) {
        empty_folders.push(item.path)
        continue
      }
      files.sort((a, b) => compare_attachment_names(a.file_name, b.file_name))
      for (const file of files)
        append(file.file_name, serialize(file))
    }
  }
  return { stml: attachmentGroupMarkup(lines, carousel), items: lines, empty_folders }
}
