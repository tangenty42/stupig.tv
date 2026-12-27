import type { ContentAttachment } from '@shared/types/content'
import { attachment_base_name, attachment_mime_type, attachment_name_without_private_suffix } from '@shared/content/attachment-path'

export function attachment_is_restricted(attachment: Pick<ContentAttachment, 'is_private'>) {
  return !! attachment.is_private
}

export function attachment_can_read(attachment: Pick<ContentAttachment, 'url'>) {
  return !! attachment.url
}

export const file_icon_names = [
  'lucide:file',
  'lucide:file-archive',
  'lucide:file-audio',
  'lucide:file-code-2',
  'lucide:file-image',
  'lucide:file-text',
  'lucide:file-video',
  'lucide:sheet',
] as const

// The names carry the collection prefix so Nuxt Icon's client-bundle scan
// (which matches literal `lucide:*` strings) picks them up.
export function file_icon(attachment: Pick<ContentAttachment, 'file_name' | 'mime_type'>) {
  const name = attachment_name_without_private_suffix(attachment_base_name(attachment.file_name))
  const mime_type = attachment.mime_type ?? attachment_mime_type(name) ?? ''
  const extension = name.split('.').pop()?.toLowerCase() ?? ''
  if (mime_type.startsWith('image/'))
    return 'lucide:file-image'
  if (mime_type.startsWith('video/'))
    return 'lucide:file-video'
  if (mime_type.startsWith('audio/'))
    return 'lucide:file-audio'
  if (mime_type.startsWith('text/') || mime_type === 'application/pdf')
    return 'lucide:file-text'
  if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz'].includes(extension))
    return 'lucide:file-archive'
  if (['js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'vue', 'html', 'css', 'json', 'xml', 'yaml', 'yml'].includes(extension))
    return 'lucide:file-code-2'
  if (['csv', 'xls', 'xlsx', 'ods'].includes(extension))
    return 'lucide:sheet'
  return 'lucide:file'
}

/**
 * Whether the row is viewable in a browser tab (image, video, audio): it opens
 * inline by default and is exempt from the forced download; a download stays
 * available as its own action.
 */
export function attachment_is_media(attachment: Pick<ContentAttachment, 'mime_type'>) {
  return /^(?:image|video|audio)\//.test(attachment.mime_type ?? '')
}
