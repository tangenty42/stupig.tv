import type { ReferenceOccurrence } from '@stupig/stml/reference-occurrences'
import type { ImageAttachment } from '../attachment-path'
import { parseIdReference } from '@stupig/stml/id-references'
import { parseArchiveReference } from '@stupig/stml/references'
import { content_name_key } from '../../content-reference'
import { attachment_ancestor_folders, attachment_redaction_path } from '../attachment-path'

export function referenced_attachment_keys(
  occurrences: readonly ReferenceOccurrence[],
  attachments: readonly (ImageAttachment & { id?: number, reference_id?: string, has_redacted?: boolean })[],
  folders: readonly string[],
  published_cover?: string | null,
  folder_ids?: ReadonlyMap<string, string>,
) {
  const file_ids = new Map(attachments.map(file => [file.reference_id ?? String(file.id), content_name_key(file.file_name)]))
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
  for (const occurrence of occurrences) {
    if (occurrence.context === 'cover' && published_cover !== undefined)
      continue
    const stable = parseIdReference(occurrence.destination)
    const named = stable ? null : parseArchiveReference(occurrence.destination)
    if (stable?.scheme !== 'att' && named?.scheme !== 'att')
      continue
    const path = stable ? file_ids.get(stable.id) ?? folder_ids?.get(stable.id) : named?.target
    if (! path)
      continue
    const key = content_name_key(path)
    if (files.has(key)) {
      mark(key)
    }
    else if (occurrence.context !== 'media' && occurrence.context !== 'cover' && directories.has(key)) {
      mark(key)
      if (occurrence.context === 'directory')
        subtrees.add(key)
    }
  }
  if (published_cover) {
    const stable = parseIdReference(published_cover)
    const key = stable ? stable.scheme === 'att' && file_ids.get(stable.id) : content_name_key(published_cover)
    if (key && files.has(key))
      mark(key)
  }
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
