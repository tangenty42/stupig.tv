import type { AuthUser } from '@server/types/auth'
import type { ContentAttachmentDownload } from '@shared/types/content'
import type { RowDataPacket } from 'mysql2/promise'
import { ApiError } from '@server/errors/ApiError'
import { db } from '@server/lib/db'
import { create_esa } from '@server/lib/esa'
import { attachment_access_version, list_scope_file_rows } from '@server/services/content-attachments.service'
import { has_permission } from '@shared/permissions'
import { settings } from '@shared/settings'
import { require_delivery_scope, resolve_attachment_delivery } from '../attachment-access.service'
import { version_path } from '../version-folders'
/** ESA rechecks the signed grant before serving a download, including cache hits. */
export async function sign_attachment_download({ story_id, file_name, id, version, role }: ContentAttachmentDownload, viewer: AuthUser | null = null) {
  if (role !== 'display' && role !== 'original')
    throw new ApiError(400, '附件下载方式无效')
  const [stories] = await db.execute<RowDataPacket[]>('SELECT id FROM content_stories WHERE id = ?', [story_id])
  if (! stories.length) {
    const [[legal]] = await db.execute<RowDataPacket[]>('SELECT id FROM content_entries WHERE id=? AND kind=\'legal\'', [story_id])
    if (! legal)
      throw new ApiError(404, '档案不存在或已被删除')
  }
  const owner_kind = stories.length ? 'story' as const : 'legal' as const
  if (owner_kind === 'legal' && ! has_permission(viewer, 'policy_access', 'full'))
    throw new ApiError(404, '档案不存在或已被删除')
  const relative = owner_kind === 'legal' ? file_name.slice(file_name.indexOf('/') + 1) : file_name
  const rows = await list_scope_file_rows(story_id, [relative])
  // The same path may have changed hands since the user opened the menu.
  const row = rows.find(candidate => Number(candidate.id) === id && (owner_kind === 'legal' ? version_path(candidate) : candidate.file_name) === file_name)
  if (! row?.object_key || attachment_access_version(row) !== version)
    throw new ApiError(404, '附件不存在或已变化，请刷新后重试')
  if (row.is_private && ! has_permission(viewer, 'story_access', 'private_read'))
    throw new ApiError(403, '你没有机密附件的读取权限')

  await require_delivery_scope({ ... row, owner_kind }, viewer, role === 'original' ? 'original' : 'auto')
  const selected = role === 'original' ? 'original' : row.display_key ? 'display' : 'auto'
  const object = await resolve_attachment_delivery({ ... row, owner_kind }, selected, viewer)
  return { url: create_esa().signed_read_url(object.key, settings.app.content.attachment.download.urlTtlSeconds, 'GET', object.name, 'attachment', object.grant) }
}
