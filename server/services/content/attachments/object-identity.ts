import type { RowDataPacket } from 'mysql2/promise'
import type { ImageAccessRow } from './attachment-access.service'
import { image_object_identity } from './images/image-original-object'

// Use the same role identities for publication, downloads and edge authorization.
const object_schema = image_object_identity.strip()

export function attachment_identity(row: RowDataPacket | ImageAccessRow) {
  if (! row || row.is_private || row.is_folder || ! row.file_name || ! row.id
    || row.storage_provider !== 'aliyun' || row.storage_bucket !== 'private'
    || row.file_size == null || ! Number.isSafeInteger(Number(row.file_size)) || Number(row.file_size) < 0
    || ! row.object_key || ! row.version || ! row.oss_version_id || row.oss_version_id === 'null') {
    return null
  }
  const main = { key: String(row.object_key), version_id: String(row.oss_version_id), etag: String(row.version), size: Number(row.file_size) }
  const identity = { id: String(row.id), path: String(row.file_name), provider: row.storage_provider, bucket: row.storage_bucket, main }
  if (! row.display_key && ! row.fallback_key && ! row.original_key && ! row.image_metadata)
    return { ... identity, image: null }
  let metadata
  try {
    metadata = typeof row.image_metadata === 'string' ? JSON.parse(row.image_metadata) : row.image_metadata
  }
  catch { return null }
  const display = object_schema.safeParse(metadata?.display).data
  const fallback = object_schema.safeParse(metadata?.fallback).data
  const original = object_schema.safeParse(metadata?.original).data
  if (! display || ! fallback || display.key !== row.display_key || fallback.key !== row.fallback_key
    || display.key !== main.key || display.etag !== main.etag || display.version_id !== main.version_id || display.size !== main.size
    || fallback.version_id === 'null' || original?.version_id === 'null'
    || (row.original_key ?? undefined) !== original?.key) {
    return null
  }
  return { ... identity, image: { display, fallback, original: original ?? null } }
}
