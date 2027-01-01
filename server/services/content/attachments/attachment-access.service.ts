import type { StorageBucket } from '@server/lib/storage'
import type { AuthUser } from '@server/types/auth'
import type { ContentImageRole } from '@shared/content/attachments/image-format'
import type { ContentKind } from '@shared/content/kinds'
import type { RowDataPacket } from 'mysql2/promise'
import { createHash } from 'node:crypto'
import { ApiError } from '@server/errors/ApiError'
import { db } from '@server/lib/db'
import { create_esa } from '@server/lib/esa'
import { image_read_role } from '@server/lib/esa-access'
import { attachment_access_version } from '@server/services/content-attachments.service'
import { attachment_download_name } from '@shared/content/attachment-path'
import { content_image_formats } from '@shared/content/attachments/image-format'
import { content_kinds } from '@shared/content/kinds'
import { has_permission } from '@shared/permissions'
import { settings } from '@shared/settings'
import { z } from 'zod'
import { effective_content_version } from '../versions/selection'
import { requires_original_read } from './images/image-presentation'
import { attachment_identity } from './object-identity'

export interface ImageAccessRow {
  id?: number
  entry_id?: number | null
  storage_provider?: string
  file_size?: number | string
  is_folder?: number
  owner_kind: ContentKind
  frozen_at_version?: number | null
  object_key: string | null
  file_name: string
  version: string
  storage_bucket: StorageBucket
  oss_version_id?: string | null
  is_private: number
  mime_type?: string | null
  original_key?: string | null
  display_key?: string | null
  fallback_key?: string | null
  image_metadata?: unknown
  read_revision?: number | string
  link_version_seed?: number
}
export type ImageReadRole = z.infer<typeof image_read_role>
export const attachment_read_query = z.strictObject({
  version: z.string().min(1),
  role: image_read_role.default('auto'),
  policy_version: z.string().regex(/^[1-9]\d{0,19}$/).optional(),
})

export function require_attachment_read(row: ImageAccessRow, viewer: AuthUser | null) {
  if (row.is_private && ! has_permission(viewer, 'story_access', 'private_read'))
    throw new ApiError(403, '你没有机密附件的读取权限')
}
/** Originals may keep EXIF such as GPS; check the owning Kind's original-read permission. */
export function require_original_read(viewer: AuthUser | null, kind: ContentKind) {
  const profile = content_kinds[kind]
  if (! has_permission(viewer, profile.access, profile.originalRead))
    throw new ApiError(403, '你没有原图的读取权限')
}

export async function require_delivery_scope(row: ImageAccessRow, viewer: AuthUser | null, role: ImageReadRole,
  executor: Pick<typeof db, 'execute'> = db, public_version?: string | true) {
  if (row.owner_kind === 'story')
    return
  if (row.owner_kind !== 'legal')
    throw new ApiError(404, '附件空间不存在')
  if (typeof public_version !== 'string' && has_permission(viewer, 'policy_access', 'full'))
    return
  if (role === 'original' || row.is_private || row.frozen_at_version == null || ! public_version)
    throw new ApiError(404, '附件不存在或已变化，请刷新后重试')
  const [[authorization]] = await executor.execute<RowDataPacket[]>(`WITH RECURSIVE ancestors AS (
    SELECT id,parent_id,frozen_at_version FROM content_attachments WHERE entry_id=? AND id=? AND is_private=0
    UNION DISTINCT
    SELECT a.id,a.parent_id,a.frozen_at_version FROM ancestors child JOIN content_attachments a ON a.id=child.parent_id
      WHERE a.entry_id=? AND a.is_folder=1 AND a.file_name<>'' AND a.is_private=0 AND a.frozen_at_version<=child.frozen_at_version
  ) SELECT 1 FROM content_references r JOIN content_versions v ON v.id=r.version_id
    JOIN ancestors a ON a.id=r.attachment_id
    WHERE v.entry_id=? AND ${effective_content_version('v')} AND v.version>=? AND r.confidential=0
    AND (r.attachment_id=? OR r.directory IS NOT NULL)
    ${public_version === true ? '' : 'AND v.id=?'} LIMIT 1`,
  [row.entry_id!, row.id!, row.entry_id!, row.entry_id!, row.frozen_at_version, row.id!, ... (public_version === true ? [] : [public_version])])
  if (! authorization)
    throw new ApiError(404, '附件不存在或已变化，请刷新后重试')
}
export function image_download_name(name: string, role: ContentImageRole) {
  return `${attachment_download_name(name).replace(/\.[^.]+$/, '')}.${content_image_formats[role].extension}`
}
export async function resolve_attachment_role(row: ImageAccessRow, role: ImageReadRole, viewer: AuthUser | null, authorize?: (row: ImageAccessRow) => Promise<void>) {
  if (! image_read_role.safeParse(role).success)
    throw new ApiError(400, '附件读取方式无效')
  async function check(current: ImageAccessRow) {
    if (authorize)
      await authorize(current)
    else
      require_attachment_read(current, viewer)
  }
  await check(row)
  if (role === 'original') {
    require_original_read(viewer, row.owner_kind)
    if (! row.original_key)
      throw new ApiError(404, '原图存档不存在')
    const metadata = typeof row.image_metadata === 'string' ? JSON.parse(row.image_metadata) : row.image_metadata as { original?: { name?: string } } | null
    return { key: row.original_key, name: attachment_download_name(metadata?.original?.name ?? row.file_name) }
  }
  if (row.display_key && row.fallback_key) {
    const fallback = role === 'fallback'
    if (requires_original_read(row, fallback ? 'fallback' : 'display'))
      require_original_read(viewer, row.owner_kind)
    return { key: fallback ? row.fallback_key : row.display_key, name: image_download_name(row.file_name, fallback ? 'fallback' : 'display') }
  }
  if (role !== 'auto')
    throw new ApiError(409, '图片尚未处理就绪')
  if (! row.object_key)
    throw new ApiError(404, '附件不存在或已被删除')
  if (requires_original_read(row))
    require_original_read(viewer, row.owner_kind)
  return { key: row.object_key, name: attachment_download_name(row.file_name) }
}

/** Bind a capability to the current attachment's authorization state. */
export async function resolve_attachment_delivery(row: ImageAccessRow, role: ImageReadRole, viewer: AuthUser | null) {
  if (viewer && (! Number.isSafeInteger(viewer.session_id) || viewer.session_id <= 0
    || ! Number.isSafeInteger(viewer.token_generation_id) || Number(viewer.token_generation_id) <= 0)) {
    throw new ApiError(403, '读取会话无效')
  }
  const dependencies = new Map<number, unknown>()
  const object = await resolve_attachment_role(row, role, viewer, async (current) => {
    require_attachment_read(current, viewer)
    if (! Number.isSafeInteger(Number(current.id)) || Number(current.id) <= 0 || ! /^[1-9]\d*$/.test(String(current.read_revision)))
      throw new ApiError(503, '附件读取身份不完整')
    // Preserve the tuple layout across column removal. Changes to image metadata still invalidate the grant.
    dependencies.set(Number(current.id), [current.id, String(current.read_revision), attachment_access_version(current),
      current.original_key ?? null, current.display_key ?? null, current.fallback_key ?? null, current.image_metadata ?? null,
      null, null, current.link_version_seed ?? 0])
  })
  let frozen
  if (row.owner_kind === 'legal' && row.frozen_at_version != null) {
    const identity = attachment_identity(row)
    frozen = role === 'original'
      ? identity?.image?.original
      : role === 'fallback' ? identity?.image?.fallback : identity?.main
    if (! frozen || frozen.key !== object.key || ! frozen.key.startsWith('content/att/'))
      throw new ApiError(409, '冻结附件的对象身份不完整')
    // Invalidate draft grants even if freezing did not change the object key.
    dependencies.set(0, [row.frozen_at_version, identity])
  }
  const revision = createHash('sha256').update(JSON.stringify([... dependencies.values()])).digest('hex')
  return { ... object, frozen, grant: { id: Number(row.id), revision, role, session: viewer?.session_id ?? 0, generation: viewer?.token_generation_id ?? 0 } }
}

/** Stable attachment identity; signatures are issued only against current DB state. */
export async function attachment_redirect(id: number, version: string, viewer: AuthUser | null, method: 'GET' | 'HEAD' = 'GET', role: ImageReadRole = 'auto', accept = '', policy_version?: string) {
  const [rows] = await db.execute<(RowDataPacket & ImageAccessRow)[]>(
    'SELECT a.*,e.kind owner_kind FROM content_attachments a INNER JOIN content_entries e ON e.id=a.entry_id WHERE a.id=? AND a.is_folder=0', [id],
  )
  const row = rows[0]
  // The version (which hashes the privacy state) is checked before privacy and
  // shares the missing-row 404, so probing ids cannot tell deleted, private and
  // public apart without a version only readers of the current state receive.
  if (! row?.object_key || ! version || attachment_access_version(row) !== version)
    throw new ApiError(404, '附件不存在或已变化，请刷新后重试')
  require_attachment_read(row, viewer)
  await require_delivery_scope(row, viewer, role, db, policy_version)
  const selected = role === 'auto' && row.display_key && row.fallback_key && ! accept.includes(content_image_formats.display.mime) ? 'fallback' : role
  const object = await resolve_attachment_delivery(row, selected, viewer)
  return create_esa().signed_read_url(object.key, settings.app.content.attachment.read.urlTtlSeconds, method, object.name, 'inline', object.grant)
}

export async function image_editor_source(id: number, version: string, viewer: AuthUser) {
  const [rows] = await db.execute<(RowDataPacket & ImageAccessRow)[]>('SELECT a.*,e.kind owner_kind FROM content_attachments a INNER JOIN content_entries e ON e.id=a.entry_id WHERE a.id=? AND a.is_folder=0', [id])
  const row = rows[0]
  if (! row)
    throw new ApiError(404, '图片不存在')
  if ((row.owner_kind !== 'story' && row.owner_kind !== 'legal') || ! has_permission(viewer, content_kinds[row.owner_kind].access, 'full'))
    throw new ApiError(403, '你没有编辑此图片的权限')
  if (row.frozen_at_version != null)
    throw new ApiError(409, '已冻结的协议附件不能编辑')
  require_attachment_read(row, viewer)
  if (attachment_access_version(row) !== version || ! row.display_key || ! row.fallback_key)
    throw new ApiError(409, '图片尚未处理就绪或版本已变化')
  const base = `/api/links/attachments/${id}?version=${version}`
  const display_url = `${base}&role=display`
  try {
    await resolve_attachment_role(row, 'original', viewer)
    return { display_url, original_url: `${base}&role=original`, original_reason: '' }
  }
  catch (error) {
    if (! (error instanceof ApiError) || ! [403, 404].includes(error.statusCode))
      throw error
    return { display_url, original_url: null, original_reason: error.message }
  }
}
