import type { StorageBucket } from '@server/lib/storage'
import type { AuthUser } from '@server/types/auth'
import type { ContentImageRole } from '@shared/content-image-format'
import type { RowDataPacket } from 'mysql2/promise'
import { createHash } from 'node:crypto'
import { ApiError } from '@server/errors/ApiError'
import { db } from '@server/lib/db'
import { create_esa } from '@server/lib/esa'
import { attachment_access_version } from '@server/services/content-attachments.service'
import { content_image_formats } from '@shared/content-image-format'
import { attachment_download_name } from '@shared/content-markdown'
import { has_permission } from '@shared/permissions'
import { settings } from '@shared/settings'

export interface ImageAccessRow {
  id?: number
  story_id?: number | null
  object_key: string | null
  file_name: string
  version: string
  storage_bucket: StorageBucket
  oss_version_id?: string | null
  is_private: number
  original_key?: string | null
  display_key?: string | null
  fallback_key?: string | null
  image_metadata?: unknown
  read_revision?: number | string
  link_version_seed?: number
}
export type ImageReadRole = 'auto' | 'display' | 'fallback' | 'original' | 'redacted_display' | 'redacted_fallback' | 'redacted'
export function require_attachment_read(row: ImageAccessRow, viewer: AuthUser | null) {
  if (row.is_private && ! has_permission(viewer, 'content_access', 'private_read'))
    throw new ApiError(403, '你没有机密附件的读取权限')
}
/** Originals may keep EXIF such as GPS; only 机密可读 (implied by 完全) may read them. */
export function require_original_read(viewer: AuthUser | null) {
  if (! has_permission(viewer, 'content_access', 'private_read'))
    throw new ApiError(403, '你没有原图的读取权限')
}
export function image_download_name(name: string, role: ContentImageRole) {
  return `${attachment_download_name(name).replace(/\.[^.]+$/, '')}.${content_image_formats[role].extension}`
}
export async function resolve_attachment_role(row: ImageAccessRow, role: ImageReadRole, viewer: AuthUser | null, authorize?: (row: ImageAccessRow) => Promise<void>) {
  if (role === 'redacted' || role === 'redacted_display' || role === 'redacted_fallback')
    throw new ApiError(404, '删减版尚未创建或已删除')
  async function check(current: ImageAccessRow) {
    if (authorize)
      await authorize(current)
    else
      require_attachment_read(current, viewer)
  }
  await check(row)
  if (role === 'original') {
    if (! row.original_key)
      throw new ApiError(404, '原图存档不存在')
    const metadata = typeof row.image_metadata === 'string' ? JSON.parse(row.image_metadata) : row.image_metadata as { original?: { name?: string } } | null
    return { key: row.original_key, name: attachment_download_name(metadata?.original?.name ?? row.file_name) }
  }
  if (row.display_key && row.fallback_key) {
    const fallback = role === 'fallback'
    return { key: fallback ? row.fallback_key : row.display_key, name: image_download_name(row.file_name, fallback ? 'fallback' : 'display') }
  }
  if (role !== 'auto')
    throw new ApiError(409, '图片尚未处理就绪')
  if (! row.object_key)
    throw new ApiError(404, '附件不存在或已被删除')
  return { key: row.object_key, name: attachment_download_name(row.file_name) }
}

/** Bind a capability to the current attachment's authorization state. */
export async function resolve_attachment_delivery(row: ImageAccessRow, role: ImageReadRole, viewer: AuthUser | null) {
  if (viewer && (! Number.isSafeInteger(viewer.session_id) || viewer.session_id <= 0
    || ! Number.isSafeInteger(viewer.token_generation_id) || Number(viewer.token_generation_id) <= 0)) {
    throw new ApiError(403, '读取会话无效')
  }
  if (role === 'original')
    require_original_read(viewer)
  const dependencies = new Map<number, unknown>()
  const object = await resolve_attachment_role(row, role, viewer, async (current) => {
    require_attachment_read(current, viewer)
    if (! Number.isSafeInteger(Number(current.id)) || Number(current.id) <= 0 || ! /^[1-9]\d*$/.test(String(current.read_revision)))
      throw new ApiError(503, '附件读取身份不完整')
    // Keep the two vacant positions so grants issued before column removal still verify.
    dependencies.set(Number(current.id), [current.id, String(current.read_revision), attachment_access_version(current),
      current.original_key ?? null, current.display_key ?? null, current.fallback_key ?? null, current.image_metadata ?? null,
      null, null, current.link_version_seed ?? 0])
  })
  const revision = createHash('sha256').update(JSON.stringify([... dependencies.values()])).digest('hex')
  return { ... object, grant: { id: Number(row.id), revision, role, session: viewer?.session_id ?? 0, generation: viewer?.token_generation_id ?? 0 } }
}

/** Stable attachment identity; signatures are issued only against current DB state. */
export async function attachment_redirect(id: number, version: string, viewer: AuthUser | null, method: 'GET' | 'HEAD' = 'GET', role: ImageReadRole = 'auto', accept = '') {
  const [rows] = await db.execute<(RowDataPacket & ImageAccessRow)[]>(
    'SELECT a.* FROM content_story_attachments a INNER JOIN content_stories s ON s.id = a.story_id WHERE a.id = ? AND a.is_folder = 0', [id],
  )
  const row = rows[0]
  // The version (which hashes the privacy state) is checked before privacy and
  // shares the missing-row 404, so probing ids cannot tell deleted, private and
  // public apart without a version only readers of the current state receive.
  if (! row?.object_key || ! version || attachment_access_version(row) !== version)
    throw new ApiError(404, '附件不存在或已变化，请刷新后重试')
  if (row.is_private && ! has_permission(viewer, 'content_access', 'private_read'))
    throw new ApiError(403, '你没有机密附件的读取权限')
  const selected = role === 'auto' && row.display_key && ! accept.includes(content_image_formats.display.mime) ? 'fallback' : role
  const object = await resolve_attachment_delivery(row, selected, viewer)
  return create_esa().signed_read_url(object.key, settings.app.content.read.urlTtlSeconds, method, object.name, 'inline', object.grant)
}

export async function image_editor_source(id: number, version: string, viewer: AuthUser, redacted = false) {
  const [rows] = await db.execute<(RowDataPacket & ImageAccessRow)[]>('SELECT a.* FROM content_story_attachments a INNER JOIN content_stories s ON s.id = a.story_id WHERE a.id = ? AND a.is_folder = 0', [id])
  const row = rows[0]
  if (! row)
    throw new ApiError(404, '图片不存在')
  require_attachment_read(row, viewer)
  if (attachment_access_version(row) !== version || ! row.display_key || ! row.fallback_key)
    throw new ApiError(409, '图片尚未处理就绪或版本已变化')
  if (redacted)
    throw new ApiError(404, '删减版尚未创建或已删除')
  const base = `/api/links/attachments/${id}?version=${version}`
  const display_url = `${base}&role=display`
  try {
    require_original_read(viewer)
    await resolve_attachment_role(row, 'original', viewer)
    return { display_url, original_url: `${base}&role=original`, original_reason: '' }
  }
  catch (error) {
    if (! (error instanceof ApiError) || ! [403, 404].includes(error.statusCode))
      throw error
    return { display_url, original_url: null, original_reason: error.message }
  }
}
