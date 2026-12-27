import type { create_aliyun_oss } from '@server/lib/aliyun-oss'
import type { Connection, Pool, ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import type { ImageAccessRow } from '../attachment-access.service'
import { createHash, randomUUID } from 'node:crypto'
import { webp_processing_options_schema } from '@config/schema'
import { ApiError } from '@server/errors/ApiError'
import { AnimatedImageSourceError, copy_oss_image_original, create_oss_image_processor } from '@server/lib/oss-image-processing'
import { observe_upload, record_upload_duration } from '@server/lib/upload-observation'
import { content_image_formats } from '@shared/content/attachments/image-format'
import { image_job_mode_schema, image_source_schema } from '@shared/content/attachments/upload'
import { settings } from '@shared/settings'
import { z } from 'zod'
import { require_adoptable_objects } from '../../object-adoption.service'
import { enqueue_object_retirement } from '../../object-retirement.repository'
import { enqueue_preload } from '../../preload.repository'
import { image_download_name, resolve_attachment_role } from '../attachment-access.service'
import { lock_workspace_scope, require_workspace_actor } from '../workspace-auth.service'
import { enqueue_workspace_change } from '../workspace-sync.service'
import { create_image_attempt_cleanup } from './image-attempt-cleanup.service'
import { animated_image_error_code, pending_image_upload } from './image-job-state'
import { image_object_identity, image_original_key } from './image-original-object'

const uuid = () => randomUUID().replaceAll('-', '')
export const image_job_intent_schema = z.strictObject({
  scope_id: z.number().int().positive(), actor_id: z.number().int().positive(),
  mode: image_job_mode_schema, is_private: z.boolean(),
  input: image_object_identity, original_name: z.string().min(1).max(255), original_mime: z.string().min(1).max(255),
  source: image_source_schema.nullable(),
  profile_version: z.number().int().positive(), profile: webp_processing_options_schema,
  processor: z.literal('oss'),
  input_basis: z.enum(['display', 'original']).optional(),
  /** A public copy of a private source, saved as its 删减版. */
  redaction: z.literal(true).optional(),
}).superRefine((value, ctx) => {
  if ((value.mode === 'upload') !== (value.source === null)
    || (value.redaction && (value.mode !== 'copy' || ! value.source?.is_private || value.is_private))
    || (value.mode === 'overwrite' && value.is_private !== value.source?.is_private)
    || (value.mode === 'copy' && value.source?.is_private && ! value.is_private && ! value.redaction)) {
    ctx.addIssue({ code: 'custom', message: '图片保存模式与来源权限不一致' })
  }
})
export type ImageJobIntent = z.infer<typeof image_job_intent_schema>
const produced = z.strictObject({
  display: image_object_identity, fallback: image_object_identity, width: z.number().int().positive(), height: z.number().int().positive(),
  original: image_object_identity.nullable(),
  lqip: z.string().max(Math.ceil(settings.app.content.attachment.image.lqipMaxBytes / 3) * 4),
})
interface JobRow extends RowDataPacket {
  id: string
  actor_id: number
  scope_id: number
  fingerprint: string
  intent: ImageJobIntent | string
  status: string
  execution_epoch: number
  active_attempt_id: string | null
  busy: number
  queue_ms?: number | string
  result: z.infer<typeof produced> | string | null
  attachment_id: number | null
}
function parse_intent(row: JobRow) {
  const intent = typeof row.intent === 'string' ? JSON.parse(row.intent) : row.intent
  const parsed = image_job_intent_schema.safeParse(intent)
  if (! parsed.success)
    throw new ApiError(409, '图片任务格式已失效，请重新上传')
  return parsed.data
}
function conflict() {
  return new ApiError(409, '图片处理状态、权限或版本已变化')
}
function jpeg_bytes(base64: string) {
  const bytes = Buffer.from(base64, 'base64')
  if (bytes.toString('base64') !== base64 || bytes.length > settings.app.content.attachment.image.lqipMaxBytes
    || bytes.length < 4 || bytes.readUInt16BE(0) !== 0xFFD8 || bytes.readUInt16BE(bytes.length - 2) !== 0xFFD9) {
    throw new ApiError(400, '图片占位数据无效')
  }
  return bytes
}

/**
 * Internal producer: callers must hold the existing namespace/upload reservation.
 * No arbitrary-key public API and no process-local promise owns this ledger.
 * Each admitted intent owns its provider/profile; retries only refresh budgets.
 */
export function create_image_jobs(pool: Pick<Pool, 'getConnection' | 'execute'>, storage: ReturnType<typeof create_aliyun_oss>, lease_seconds: number, heartbeat_seconds: number, cloud = create_oss_image_processor, cloud_copy = copy_oss_image_original) {
  if (! Number.isInteger(lease_seconds) || lease_seconds < 1 || heartbeat_seconds <= 0 || heartbeat_seconds >= lease_seconds)
    throw new ApiError(400, '图片处理租约无效')
  async function transaction<T>(action: (connection: Connection) => Promise<T>) {
    const connection = await pool.getConnection()
    try {
      await connection.beginTransaction()
      const result = await action(connection)
      await connection.commit()
      return result
    }
    catch (error) {
      await connection.rollback()
      throw error
    }
    finally {
      connection.release()
    }
  }
  async function changed(connection: Connection, job: string, scope: number) {
    const [uploads] = await connection.execute<RowDataPacket[]>('SELECT session_id FROM content_upload_images WHERE job_id = ?', [job])
    if (uploads.length)
      await enqueue_workspace_change(connection, scope, { upload_sessions: uploads.map(row => String(row.session_id)) })
  }
  async function authorize(connection: Connection, scope: number, actor_id: number) {
    const { kind } = await lock_workspace_scope(connection, scope)
    const actor = await require_workspace_actor(actor_id, connection, kind)
    return { kind, actor }
  }
  async function check_source(connection: Connection, intent: ImageJobIntent, { kind, actor }: Awaited<ReturnType<typeof authorize>>) {
    if (intent.source) {
      const [rows] = await connection.execute<(RowDataPacket & Omit<ImageAccessRow, 'owner_kind'>)[]>('SELECT * FROM content_attachments WHERE id = ? AND entry_id = ? FOR UPDATE', [intent.source.id, intent.scope_id])
      const row = rows[0]
      if (! row || row.frozen_at_version != null || row.display_key !== intent.source.key || Number(row.image_revision) !== intent.source.revision
        || Number(row.node_revision) !== intent.source.node_revision || Boolean(row.is_private) !== intent.source.is_private) {
        throw conflict()
      }
      if (intent.input_basis === 'original') {
        await resolve_attachment_role({ ... row, owner_kind: kind }, 'original', actor)
      }
    }
  }
  async function locked_job(connection: Connection, id: string, actor: number, scope: number) {
    const owner = await authorize(connection, scope, actor)
    const [rows] = await connection.execute<JobRow[]>(`SELECT *, lease_until > CURRENT_TIMESTAMP(3) AS busy,
      TIMESTAMPDIFF(MICROSECOND, updated_at, CURRENT_TIMESTAMP(3)) / 1000 AS queue_ms
      FROM content_image_jobs WHERE id = ? AND actor_id = ? AND scope_id = ? FOR UPDATE`, [id, actor, scope])
    const row = rows[0]
    if (! row)
      throw new ApiError(404, '图片处理不存在')
    const intent = parse_intent(row)
    if (intent.scope_id !== scope || intent.actor_id !== actor)
      throw conflict()
    if (row.status !== 'completed')
      await check_source(connection, intent, owner)
    return { row, intent }
  }
  async function with_job<T>(id: string, actor: number, action: (connection: Connection, row: JobRow, intent: ImageJobIntent) => Promise<T>) {
    z.string().regex(/^[\da-f]{32}$/).parse(id)
    // Do not open an InnoDB snapshot before acquiring the workspace lock.
    const [found] = await pool.execute<RowDataPacket[]>('SELECT scope_id FROM content_image_jobs WHERE id = ? AND actor_id = ?', [id, actor])
    if (! found[0])
      throw new ApiError(404, '图片处理不存在')
    const scope = Number(found[0].scope_id)
    return transaction(async (connection) => {
      const { row, intent } = await locked_job(connection, id, actor, scope)
      return action(connection, row, intent)
    })
  }
  async function enqueue_in_transaction(connection: Connection, request: string, input: ImageJobIntent) {
    z.uuid().parse(request)
    const intent = image_job_intent_schema.parse(input)
    const encoded = JSON.stringify(intent)
    const fingerprint = createHash('sha256').update(encoded).digest('hex')
    const owner = await authorize(connection, intent.scope_id, intent.actor_id)
    const [previous] = await connection.execute<JobRow[]>('SELECT * FROM content_image_jobs WHERE actor_id = ? AND request_id = ? FOR UPDATE', [intent.actor_id, request])
    if (previous[0]) {
      if (previous[0].fingerprint !== fingerprint)
        throw conflict()
      return { id: previous[0].id, status: previous[0].status }
    }
    await check_source(connection, intent, owner)
    const id = uuid()
    await require_adoptable_objects(connection, [intent.input.key, intent.source?.key])
    await connection.execute(`INSERT IGNORE INTO content_image_jobs (id, scope_id, actor_id, request_id, fingerprint, intent)
        VALUES (?, ?, ?, ?, ?, CAST(? AS JSON))`, [id, intent.scope_id, intent.actor_id, request, fingerprint, encoded])
    const [rows] = await connection.execute<JobRow[]>('SELECT * FROM content_image_jobs WHERE actor_id = ? AND request_id = ? FOR UPDATE', [intent.actor_id, request])
    if (! rows[0] || rows[0].fingerprint !== fingerprint)
      throw conflict()
    return { id: rows[0].id, status: rows[0].status }
  }
  async function enqueue(request: string, input: ImageJobIntent) {
    return transaction(connection => enqueue_in_transaction(connection, request, input))
  }
  async function run(id: string, actor: number, expected_epoch?: number) {
    const claim = await observe_upload('image_claim', () => with_job(id, actor, async (connection, row, intent) => {
      if (expected_epoch !== undefined && Number(row.execution_epoch) !== expected_epoch)
        return null
      if (row.status === 'ready' || row.status === 'completed')
        return null
      if (! ['queued', 'processing'].includes(row.status) || row.busy)
        throw conflict()
      const epoch = Number(row.execution_epoch) + 1
      const executor = uuid()
      const attempt = uuid()
      const prefix = `content/att/images/${id}/${attempt}`
      await connection.execute('UPDATE content_image_attempts SET cleanup_required = 1 WHERE job_id = ? AND adopted = 0', [id])
      await connection.execute(`INSERT INTO content_image_attempts (id, job_id, display_key, fallback_key) VALUES (?, ?, ?, ?)`, [attempt, id, `${prefix}.${content_image_formats.display.extension}`, `${prefix}.${content_image_formats.fallback.extension}`])
      await connection.execute(`UPDATE content_image_jobs SET status = 'processing', execution_epoch = ?, executor_id = ?, active_attempt_id = ?,
        lease_until = TIMESTAMPADD(SECOND, ?, CURRENT_TIMESTAMP(3)), result = NULL, error_code = NULL WHERE id = ?`, [epoch, executor, attempt, lease_seconds, id])
      await changed(connection, id, intent.scope_id)
      return { epoch, executor, attempt, intent, prefix, queue_ms: row.status === 'queued' ? Number(row.queue_ms) : null }
    }), { job_id: id })
    if (! claim)
      return
    if (claim.queue_ms !== null)
      record_upload_duration('image_queue', claim.queue_ms, { job_id: id, execution_epoch: claim.epoch })
    return observe_upload('image_job', async () => {
      const fence = `id = ? AND execution_epoch = ? AND executor_id = ? AND status = 'processing' AND lease_until > CURRENT_TIMESTAMP(3)`
      const values = [id, claim.epoch, claim.executor]
      const abort = new AbortController()
      let heartbeat: Promise<void> | null = null
      async function renew() {
        const [result] = await transaction(connection => connection.execute<ResultSetHeader>(`UPDATE content_image_jobs SET lease_until = TIMESTAMPADD(SECOND, ?, CURRENT_TIMESTAMP(3)) WHERE ${fence}`, [lease_seconds, ... values]))
        if (result.affectedRows !== 1)
          throw conflict()
      }
      const timer = setInterval(() => {
        if (! heartbeat)
          heartbeat = renew().catch(() => abort.abort()).finally(() => { heartbeat = null })
      }, heartbeat_seconds * 1000)
      timer.unref()
      try {
        const { input, profile } = claim.intent
        if (input.size > profile.maxInputBytes)
          throw new ApiError(400, '图片超过处理大小限制')
        const archive = (source: ImageJobIntent['input']) => observe_upload('image_archive', () => cloud_copy(storage, source, image_original_key(id, claim.attempt), abort.signal))
        const produce = async () => {
          const result = await cloud()({ storage, input, profile, prefix: claim.prefix, signal: abort.signal, checkpoint: renew, require_png: !! claim.intent.source })
          jpeg_bytes(result.lqip.toString('base64'))
          return result
        }
        const { result, original } = await (async () => {
          if (claim.intent.mode === 'upload') {
          // Both targets are already owned by this attempt. Neither is adopted
          // until both complete; keep the lease/slots while a failed sibling drains.
            const pending = [produce(), archive(input)] as const
            try {
              const [result, original] = await Promise.all(pending)
              return { result, original }
            }
            catch (error) {
              abort.abort(error)
              await Promise.allSettled(pending)
              throw error
            }
          }
          const result = await produce()
          const original = claim.intent.mode === 'copy'
            ? await archive(result.display)
            : null
          return { result, original }
        })()
        const { display, fallback } = result
        await observe_upload('image_ready_commit', async () => {
          await renew()
          await with_job(id, actor, async (connection) => {
            const [updated] = await connection.execute<ResultSetHeader>(`UPDATE content_image_jobs SET status = 'ready', result = CAST(? AS JSON), lease_until = NULL, executor_id = NULL WHERE ${fence}`,
              [JSON.stringify({ display, fallback, original, width: result.width, height: result.height, lqip: result.lqip.toString('base64') }), ... values])
            if (updated.affectedRows !== 1)
              throw conflict()
            await changed(connection, id, claim.intent.scope_id)
          })
        })
        return { epoch: claim.epoch, status: 'ready' as const }
      }
      catch (error) {
      // Late workers may neither publish nor change a replacement worker's state.
        const error_message = error instanceof ApiError ? error.message : '图片处理失败，请重试或联系管理员'
        // Animated plain uploads are kept as ordinary files, like GIF. Edits and redactions still fail.
        const plain = claim.intent.mode === 'upload' && error instanceof AnimatedImageSourceError
        await transaction(async (connection) => {
          const [updated] = plain
            ? await connection.execute<ResultSetHeader>(`UPDATE content_image_jobs SET status = 'cancelled', error_code = '${animated_image_error_code}', result = NULL, lease_until = NULL, executor_id = NULL WHERE ${fence}`, values)
            : await connection.execute<ResultSetHeader>(`UPDATE content_image_jobs SET status = 'failed', error_code = 'image_processing_failed', result = CAST(? AS JSON), lease_until = NULL, executor_id = NULL WHERE ${fence}`, [JSON.stringify({ error_message }), ... values])
          if (plain && ! updated.affectedRows)
            throw conflict()
          if (updated.affectedRows)
            await changed(connection, id, claim.intent.scope_id)
        })
        if (! plain)
          throw error
        return { epoch: claim.epoch, status: 'cancelled' as const }
      }
      finally {
        clearInterval(timer)
        await heartbeat
      }
    }, { job_id: id, execution_epoch: claim.epoch })
  }
  // Session cleanup must be able to cancel a linked job even if the original intent format is retired.
  async function cancel_upload(connection: Connection, session: { id: string, actor_id: number }) {
    await connection.execute(`UPDATE content_image_jobs j JOIN content_upload_images u ON u.job_id = j.id
      SET j.status = 'cancelled', j.execution_epoch = j.execution_epoch + 1, j.lease_until = NULL, j.executor_id = NULL
      WHERE u.session_id = ? AND j.actor_id = ? AND j.status NOT IN ('completed', 'cancelled')`, [session.id, session.actor_id])
  }
  async function retry(id: string, actor: number, budgets?: Pick<ImageJobIntent['profile'], 'maxInputBytes' | 'maxPixels' | 'timeoutSeconds'>) {
    return with_job(id, actor, async (connection, row, intent) => {
      if (row.status !== 'failed')
        throw conflict()
      if (budgets) {
        intent.profile = webp_processing_options_schema.parse({ ... intent.profile,
          maxInputBytes: budgets.maxInputBytes, maxPixels: budgets.maxPixels, timeoutSeconds: budgets.timeoutSeconds })
      }
      // The original admission fingerprint remains the request identity. Only
      // execution budgets may change on explicit retry; encoding/source do not.
      // A delayed pre-claim failure from the previous scan must not undo this retry.
      await connection.execute('UPDATE content_image_jobs SET status = \'queued\', execution_epoch = execution_epoch + 1, error_code = NULL, result = NULL, intent = CAST(? AS JSON) WHERE id = ?', [JSON.stringify(intent), id])
      await changed(connection, id, intent.scope_id)
    })
  }
  async function fail_publication(id: string, epoch: number, status: string, scope: number, session: string) {
    await transaction(async (connection) => {
      const [updated] = await connection.execute<ResultSetHeader>(`UPDATE content_transfer_sessions s
        JOIN content_upload_images u ON u.session_id = s.id JOIN content_image_jobs j ON j.id = u.job_id
        SET j.status = 'failed', j.error_code = 'image_publish_failed', j.lease_until = NULL, j.executor_id = NULL
        WHERE s.id = ? AND s.scope_id = ? AND j.id = ? AND j.execution_epoch = ? AND j.status = ?
          AND (j.lease_until IS NULL OR j.lease_until <= CURRENT_TIMESTAMP(3)) AND ${pending_image_upload}`, [session, scope, id, epoch, status])
      if (updated.affectedRows)
        await enqueue_workspace_change(connection, scope, { upload_sessions: [session] })
    })
  }
  /** Called by the namespace publisher INSIDE its transaction, before its receipt. */
  async function adopt(connection: Connection, id: string, actor: number, scope: number, attachment_id: number, node_revision: number) {
    const { row: job, intent } = await locked_job(connection, id, actor, scope)
    if (job.status === 'completed') {
      if (Number(job.attachment_id) !== attachment_id)
        throw conflict()
      return
    }
    if (job.status !== 'ready' || ! job.result)
      throw conflict()
    const result = produced.parse(typeof job.result === 'string' ? JSON.parse(job.result) : job.result)
    const [rows] = await connection.execute<RowDataPacket[]>('SELECT * FROM content_attachments WHERE id = ? AND entry_id = ? FOR UPDATE', [attachment_id, intent.scope_id])
    const row = rows[0]
    if (! row || row.is_folder || row.frozen_at_version != null || Number(row.node_revision) !== node_revision || Boolean(row.is_private) !== intent.is_private
      || (intent.mode === 'overwrite' ? Number(row.id) !== intent.source?.id : row.object_key !== intent.input.key)) {
      throw conflict()
    }
    const previous = typeof row.image_metadata === 'string' ? JSON.parse(row.image_metadata) : row.image_metadata
    const archive = intent.mode === 'upload' ? intent.input : intent.mode === 'copy' ? result.display : null
    if (!! archive !== !! result.original || (result.original && (result.original.key !== image_original_key(id, job.active_attempt_id!)
      || result.original.size !== archive!.size))) {
      throw conflict()
    }
    const original = archive ? result.original!.key : intent.mode === 'overwrite' ? row.original_key : null
    await require_adoptable_objects(connection, [result.display.key, result.fallback.key, original])
    const metadata = { display: result.display, fallback: result.fallback, width: result.width, height: result.height,
      original: archive ? { ... result.original!, name: intent.mode === 'copy' ? image_download_name(row.file_name, 'display') : intent.original_name, mime: intent.mode === 'copy' ? content_image_formats.display.mime : intent.original_mime } : intent.mode === 'overwrite' ? previous?.original ?? null : null }
    await connection.execute(`UPDATE content_attachments SET original_key = ?, display_key = ?, fallback_key = ?,
      image_revision = image_revision + 1, image_metadata = CAST(? AS JSON), lqip = ?,
      object_key = ?, version = ?, oss_version_id = ?, file_size = ?, mime_type = '${content_image_formats.display.mime}', node_revision = node_revision + 1 WHERE id = ?`,
    [original, result.display.key, result.fallback.key, JSON.stringify(metadata), jpeg_bytes(result.lqip),
      result.display.key, result.display.etag, result.display.version_id, result.display.size, attachment_id])
    if (intent.mode === 'overwrite') {
      for (const key of [row.display_key, row.fallback_key].filter(Boolean))
        await enqueue_object_retirement(connection, key, intent.scope_id, 'image-overwrite')
    }
    await enqueue_object_retirement(connection, intent.input.key, intent.scope_id, 'image-input')
    await connection.execute('UPDATE content_image_attempts SET adopted = 1, cleanup_required = 0 WHERE id = ? AND job_id = ?', [job.active_attempt_id, id])
    await connection.execute('UPDATE content_image_jobs SET status = \'completed\', attachment_id = ? WHERE id = ?', [attachment_id, id])
    await enqueue_preload(connection, intent.scope_id, attachment_id, [result.display, result.fallback])
  }
  const cleanup = create_image_attempt_cleanup(pool, storage)
  return { enqueue, enqueue_in_transaction, run, cancel_upload, retry, adopt, cleanup, fail_publication }
}
