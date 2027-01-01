import type { ContentAttachment } from '@shared/types/content'
import { attachment_mime_type } from '@shared/content/attachment-path'
import { content_image_formats } from '@shared/content/attachments/image-format'
import { settings } from '@shared/settings'

/** An automatic URL can negotiate either representation, so both must be safe for a public projection. */
export function requires_original_read(row: {
  file_name: string
  mime_type?: string | null
  object_key: string | null
  original_key?: string | null
  display_key?: string | null
  fallback_key?: string | null
}, representation?: 'display' | 'fallback') {
  if (row.display_key && row.fallback_key) {
    return (representation !== 'fallback' && row.display_key === row.original_key)
      || (representation !== 'display' && row.fallback_key === row.original_key)
  }
  return !! row.object_key && (row.original_key === row.object_key || !! row.mime_type?.startsWith('image/') || !! attachment_mime_type(row.file_name)?.startsWith('image/'))
}

/** Deliberately omit every image field when the viewer cannot read its pixels. */
export function image_presentation(row: {
  is_private: number | boolean
  image_revision?: number
  image_metadata?: unknown
  lqip?: Buffer | null
  display_key?: string | null
  fallback_key?: string | null
  object_key: string | null
  original_key?: string | null
}, private_readable: boolean): ContentAttachment['image'] | undefined {
  if ((row.is_private && ! private_readable) || ! row.display_key || ! row.fallback_key || row.object_key !== row.display_key || ! row.image_revision)
    return undefined
  const metadata = typeof row.image_metadata === 'string' ? JSON.parse(row.image_metadata) : row.image_metadata
  if (! metadata || typeof metadata !== 'object' || ! ('width' in metadata) || ! ('height' in metadata)
    || typeof metadata.width !== 'number' || typeof metadata.height !== 'number' || ! Number.isSafeInteger(metadata.width) || ! Number.isSafeInteger(metadata.height)
    || metadata.width <= 0 || metadata.height <= 0) {
    return undefined
  }
  const bytes = row.lqip
  const lqip = Buffer.isBuffer(bytes) && bytes.length >= 4 && bytes.length <= settings.app.content.attachment.image.lqipMaxBytes
    && bytes.readUInt16BE(0) === 0xFFD8 && bytes.readUInt16BE(bytes.length - 2) === 0xFFD9
    ? `data:${content_image_formats.placeholder.mime};base64,${bytes.toString('base64')}`
    : null
  return { revision: Number(row.image_revision), width: metadata.width, height: metadata.height, lqip, has_original: Boolean(row.original_key) }
}
