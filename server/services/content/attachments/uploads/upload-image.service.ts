import type { runtime_config } from '@config/loader'
import type { create_aliyun_oss } from '@server/lib/aliyun-oss'
import type { ContentUploadSession } from '@shared/types/content-upload'
import type { Connection, Pool, RowDataPacket } from 'mysql2/promise'
import type { UploadRow } from './upload-session.repository'
import type { create_upload_sessions } from './upload-session.service'
import { ApiError } from '@server/errors/ApiError'
import { with_upload_context } from '@server/lib/upload-observation'
import { wake_background } from '@server/services/background/wakeup'
import { pending_image_upload, plain_fallback } from '../images/image-job-state'
import { create_image_jobs } from '../images/image-job.service'
import { publish_uploaded_attachment } from './upload-publication.service'
import { get_upload_image_job } from './upload-session.repository'

type RuntimeOptions = ReturnType<typeof runtime_config>['app']['contentImages']
type Options = Omit<RuntimeOptions, 'profile' | 'profileVersion'>
/** Upload reservation and image intent are committed together, before any encoding. */
export function create_upload_images(pool: Pick<Pool, 'execute' | 'getConnection'>, storage: ReturnType<typeof create_aliyun_oss>, options: Options) {
  const current = options.cloud
  const jobs = create_image_jobs(pool, storage, options.leaseSeconds, options.heartbeatSeconds)
  async function sealed(connection: Connection, row: UploadRow) {
    if (! row.intent.image)
      return
    if (! options.enabled || ! current.enabled)
      throw new ApiError(503, '图片处理暂未启用')
    const input = row.result
    if (! input || ! ('key' in input))
      throw new ApiError(409, '上传对象尚未就绪')
    const request = `${row.id.slice(0, 8)}-${row.id.slice(8, 12)}-${row.id.slice(12, 16)}-${row.id.slice(16, 20)}-${row.id.slice(20)}`
    const job = await jobs.enqueue_in_transaction(connection, request, {
      scope_id: Number(row.scope_id), actor_id: Number(row.actor_id), ... row.intent.image,
      is_private: row.intent.target_access === 'private',
      input: { key: input.key, etag: input.etag, version_id: input.oss_version_id, size: input.size },
      profile_version: current.profileVersion, profile: current.profile,
      processor: 'oss',
    })
    await connection.execute('INSERT IGNORE INTO content_upload_images (session_id, job_id) VALUES (?, ?)', [row.id, job.id])
  }
  async function state(value: ContentUploadSession) {
    const [rows] = await pool.execute<RowDataPacket[]>(`SELECT j.status, j.error_code, j.result FROM content_upload_images u JOIN content_image_jobs j ON j.id = u.job_id WHERE u.session_id = ?`, [value.id])
    const result = typeof rows[0]?.result === 'string' ? JSON.parse(rows[0].result) : rows[0]?.result
    return rows[0] && ! plain_fallback(rows[0]) ? { ... value, image_status: String(rows[0].status), ... (rows[0].status === 'failed' ? { image_error: typeof result?.error_message === 'string' ? result.error_message : '图片发布失败，请重试；来源或权限变化时需取消后重新操作' } : {}) } : value
  }
  async function publish(connection: Connection, row: UploadRow) {
    if (! row.intent.image)
      return publish_uploaded_attachment(connection, row)
    const job = await get_upload_image_job(connection, row)
    if (plain_fallback(job))
      return publish_uploaded_attachment(connection, row)
    if (! ['ready', 'completed'].includes(job.status))
      throw new ApiError(409, '图片仍在处理或处理失败，请查看上传状态')
    const result = typeof job.result === 'string' ? JSON.parse(job.result) : job.result
    return publish_uploaded_attachment(connection, row, { key: result.display.key, etag: result.display.etag,
      adopt: (connection, attachment, revision) => jobs.adopt(connection, job.id, Number(row.actor_id), Number(row.scope_id), attachment, revision) })
  }
  async function retry(session: string, actor: number) {
    const [rows] = await pool.execute<RowDataPacket[]>(`SELECT j.id, j.status FROM content_upload_images u JOIN content_image_jobs j ON j.id = u.job_id WHERE u.session_id = ? AND j.actor_id = ?`, [session, actor])
    if (rows[0]?.status === 'failed')
      await jobs.retry(String(rows[0].id), actor, current.profile)
  }
  async function sweep(uploads: ReturnType<typeof create_upload_sessions>, signal?: AbortSignal) {
    if (! options.enabled || signal?.aborted)
      return
    const [rows] = await pool.execute<RowDataPacket[]>(`SELECT s.id, s.actor_id, s.scope_id, j.id AS job_id, j.status AS image_status, j.execution_epoch AS image_epoch
      FROM content_transfer_sessions s JOIN content_upload_images u ON u.session_id = s.id JOIN content_image_jobs j ON j.id = u.job_id
      WHERE ${pending_image_upload}
      ORDER BY j.updated_at LIMIT ${options.scanLimit}`)
    const queue = [... rows]
    await Promise.all(Array.from({ length: Math.min(options.concurrency, queue.length) }, async () => {
      while (queue.length && ! signal?.aborted) {
        const row = queue.shift()!
        await with_upload_context({ session_id: row.id, job_id: row.job_id }, async () => {
          let observed = { epoch: Number(row.image_epoch), status: String(row.image_status) }
          try {
            if (row.image_status !== 'ready' && row.image_status !== 'cancelled') {
              const claimed = await jobs.run(row.job_id, Number(row.actor_id), observed.epoch)
              if (! claimed)
                return
              observed = claimed
            }
            await uploads.adopt(row.id, Number(row.actor_id), publish)
            wake_background('sync')
          }
          catch {
            await jobs.fail_publication(row.job_id, observed.epoch, observed.status, Number(row.scope_id), row.id)
          }
        })
      }
    }))
  }
  return { sealed, cancel: jobs.cancel_upload, state, publish, retry, sweep, jobs }
}
