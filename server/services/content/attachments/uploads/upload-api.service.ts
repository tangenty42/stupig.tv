import type { UploadBatch } from '@shared/content/attachments/upload'
import type { ContentUploadCompletion, ContentUploadSession } from '@shared/types/content-upload'
import { runtime_config } from '@config/loader'
import { ApiError } from '@server/errors/ApiError'
import { create_aliyun_oss } from '@server/lib/aliyun-oss'
import { db } from '@server/lib/db'
import { observe_upload, with_upload_context } from '@server/lib/upload-observation'
import { wake_background } from '@server/services/background/wakeup'
import { settings } from '@shared/settings'
import { get_attachment_workspace } from '../attachment-workspace.service'
import { lock_workspace_scope, require_workspace_actor } from '../workspace-auth.service'
import { admit_upload_batch } from './upload-admission.service'
import { create_upload_images } from './upload-image.service'
import { create_upload_lifecycle } from './upload-lifecycle.service'
import { create_upload_sessions } from './upload-session.service'

/** All runtime uploads require Aliyun and the workspace session protocol. */
function service() {
  const target = runtime_config().aliyun.oss
  if (! target)
    throw new ApiError(503, '阿里云上传目标尚未配置')
  const storage = create_aliyun_oss(target)
  const images = create_upload_images(db, storage, runtime_config().app.contentImages)
  const lifecycle = create_upload_lifecycle(db, storage, runtime_config().app.contentUploads, images.cancel)
  const uploads = create_upload_sessions({
    pool: db, storage, target: { bucket: target.bucket, endpoint: target.endpoint, region: target.region },
    on_sealed: images.sealed, on_cancel: lifecycle.cancel,
    authorize: async (connection, actor, intent) => {
      const { kind } = await lock_workspace_scope(connection, intent.scope_id)
      // Redaction reads a confidential source even though its output is public.
      await require_workspace_actor(actor, connection, kind)
    },
    limits: {
      part_size: settings.app.content.attachment.upload.partSizeMb * 1024 ** 2, lease_seconds: settings.app.content.attachment.workspace.leaseSeconds,
      heartbeat_seconds: settings.app.content.attachment.workspace.heartbeatSeconds, url_ttl_seconds: settings.app.content.attachment.upload.urlTtlSeconds,
    },
  })
  return { ... uploads, images, lifecycle }
}
export async function list_upload_sessions(scope: number, actor: number) {
  const uploads = service()
  const { kind } = await lock_workspace_scope(db, scope, true)
  await require_workspace_actor(actor, db, kind)
  const sessions = await Promise.all((await uploads.list(scope, actor)).map(uploads.images.state))
  return { sessions, reservations: await uploads.reservations(scope, actor) }
}
export async function begin_upload_batch(actor: number, input: UploadBatch) {
  const uploads = service()
  const { refresh: _refresh, ... result } = await admit_upload_batch(actor, input)
  // Acceptance is durable before any multipart creation. A lost response can
  // replay this receipt; clients initialize each accepted session independently.
  return { ... result, sessions: await Promise.all(result.accepted.map(item => uploads.get(item.session_id, actor))) }
}
async function completed_workspace(scope: number, attachment_id: number, actor: number): Promise<ContentUploadCompletion> {
  // Project current permissions/names/revisions rather than replaying a stale
  // workspace stored at publication time or enqueueing another invalidation.
  const { kind } = await lock_workspace_scope(db, scope, true)
  const viewer = await require_workspace_actor(actor, db, kind)
  const workspace = await get_attachment_workspace(scope, viewer)
  return { attachment_id, attachment: workspace.attachments.find(file => file.id === attachment_id) ?? null, workspace }
}
export async function adopt_upload_session(session: string, actor: number) {
  return observe_upload('upload_adopt', async () => {
    const uploads = service()
    const state = await uploads.get(session, actor)
    const receipt = await uploads.adopt(session, actor, uploads.images.publish)
    // Read after commit (also on receipt replay): the file, its ancestors and the
    // namespace revision must agree before the client retires its task row.
    return completed_workspace(state.scope_id!, receipt.attachment_id, actor)
  }, { session_id: session })
}
export async function operate_upload_session(operation: 'get' | 'initialize' | 'resume' | 'seal' | 'cancel', session: string, actor: number): Promise<ContentUploadSession> {
  const action = async () => {
    const uploads = service()
    if (operation === 'resume') {
      await uploads.get(session, actor)
      await uploads.images.retry(session, actor)
    }
    const current = await uploads[operation](session, actor)
    if (operation === 'get' && current.status === 'completed') {
      if (! current.attachment_id)
        throw new ApiError(409, '上传完成回执缺失，请刷新后重试')
      return { ... current, completion: await completed_workspace(current.scope_id!, current.attachment_id, actor) }
    }
    const state = await uploads.images.state(current)
    // seal/retry have committed before a consumer can inspect their new intent.
    if ((operation === 'seal' || operation === 'resume') && ['queued', 'ready'].includes(state.image_status ?? ''))
      wake_background('images')
    return state
  }
  return operation === 'seal'
    ? observe_upload('upload_seal', action, { session_id: session })
    : with_upload_context({ session_id: session }, action)
}
export async function sign_upload_session_part(session: string, actor: number, part: number, md5: string) {
  return service().sign(session, actor, part, md5)
}

export async function sweep_content_images(signal?: AbortSignal) {
  if (signal?.aborted)
    return
  if (! runtime_config().app.contentImages.enabled || ! runtime_config().aliyun.oss)
    return
  const uploads = service()
  await uploads.images.sweep(uploads, signal)
}

let upload_cleanup_cursor = ''
let image_cleanup_cursor = ''
export async function sweep_content_uploads(signal?: AbortSignal) {
  if (signal?.aborted)
    return
  if (! runtime_config().app.contentUploads.enabled || ! runtime_config().aliyun.oss)
    return
  const uploads = service()
  await uploads.lifecycle.expire(signal)
  upload_cleanup_cursor = await uploads.lifecycle.cleanup(upload_cleanup_cursor, signal)
  const cleanup = await uploads.images.jobs.cleanup(image_cleanup_cursor, signal)
  image_cleanup_cursor = cleanup.next_cursor ?? ''
}
