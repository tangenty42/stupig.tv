import type { create_aliyun_oss } from '@server/lib/aliyun-oss'
import type { ContentUploadReservation, ContentUploadSession } from '@shared/types/content-upload'
import type { Connection, Pool, RowDataPacket } from 'mysql2/promise'
import type { TransferClaim } from './transfer-session.repository'
import type { UploadAttempt, UploadIntent, UploadPublication, UploadRow } from './upload-session.repository'
import { randomUUID } from 'node:crypto'
import { ApiError } from '@server/errors/ApiError'
import { require_private_oss_identity } from '@server/lib/oss-object-identity'
import { observe_upload } from '@server/lib/upload-observation'
import { z } from 'zod'
import { enqueue_workspace_change } from '../workspace-sync.service'
import { attach_transfer_upload, cancel_transfer, claim_transfer, create_transfer_attempt, fail_transfer_attempt, heartbeat_transfer, record_multipart_receipt, release_interrupted_transfer, verify_transfer_attempt } from './transfer-session.repository'
import { adopt_upload_in_transaction, claim_upload_completion, confirm_upload_parts, get_upload, get_upload_attempt, release_upload, reserve_upload_part, upload_publication_schema } from './upload-session.repository'

interface Dependencies {
  pool: Pick<Pool, 'getConnection' | 'execute'>
  storage: ReturnType<typeof create_aliyun_oss>
  target: ContentUploadSession['target']
  /** Rechecks current actor grants and locks the scope, before locking the session. */
  authorize: (connection: Connection, actor: number, intent: Pick<UploadIntent, 'scope_id'>) => Promise<void>
  limits: { part_size: number, lease_seconds: number, heartbeat_seconds: number, url_ttl_seconds: number }
  on_sealed?: (connection: Connection, row: UploadRow) => Promise<void>
  on_cancel?: (connection: Connection, row: UploadRow) => Promise<void>
}

/** Request-independent state; no in-memory map owns an upload or its receipts. */
export function create_upload_sessions({ pool, storage, target, authorize, limits, on_sealed, on_cancel }: Dependencies) {
  z.object({ part_size: z.number().int().min(100 * 1024).max(5 * 1024 ** 3), lease_seconds: z.number().int().min(1).max(600),
    heartbeat_seconds: z.number().positive(), url_ttl_seconds: z.number().int().min(1).max(604_800) })
    .refine(value => value.heartbeat_seconds < value.lease_seconds).parse(limits)
  async function transaction<T>(action: (connection: Connection) => Promise<T>) {
    const connection = await pool.getConnection()
    try {
      await connection.beginTransaction()
      const value = await action(connection)
      await connection.commit()
      return value
    }
    catch (error) {
      await connection.rollback()
      throw error
    }
    finally {
      connection.release()
    }
  }
  async function owned<T>(session_id: string, actor: number, action: (connection: Connection, row: UploadRow) => Promise<T>) {
    z.string().regex(/^[\da-f]{32}$/).parse(session_id)
    z.number().int().positive().parse(actor)
    // An ordinary read inside REPEATABLE READ would pin the snapshot before
    // the scope lock. Only discover the scope here, then use the locked session.
    const [rows] = await pool.execute<RowDataPacket[]>('SELECT scope_id FROM content_transfer_sessions WHERE id = ? AND actor_id = ? AND operation = \'upload\'', [session_id, actor])
    if (! rows[0])
      throw new ApiError(404, '上传会话不存在')
    const scope_id = Number(rows[0].scope_id)
    return transaction(async (connection) => {
      await authorize(connection, actor, { scope_id })
      const row = await get_upload(connection, session_id, actor)
      if (Number(row.scope_id) !== scope_id || row.intent.scope_id !== scope_id)
        throw new ApiError(409, '上传会话所属空间已变化')
      return action(connection, row)
    })
  }
  const public_state = (row: UploadRow, attempt: UploadAttempt | null, parts: ContentUploadSession['parts'] = []): ContentUploadSession => ({
    id: row.id, scope_id: Number(row.scope_id), status: row.result && 'key' in row.result && row.status === 'verifying' ? 'ready' : row.status,
    ... (row.status === 'running' && row.result && 'multipart' in row.result ? { seal_pending: true as const } : {}),
    ... (row.status === 'completed' ? { attachment_id: upload_publication_schema.parse(row.result).attachment_id } : {}),
    path: (row.intent.current_id ? 'current/' : '') + String(row.target_path ?? row.intent.target_path), size: Number(row.expected_size),
    parent_id: row.intent.target_parent_id, source_id: row.intent.source?.id, purpose: row.intent.purpose,
    ... (row.intent.image?.mode === 'overwrite' ? { image_overwrite: true as const } : {}),
    ... (row.intent.image?.mode === 'copy' ? { image_save_as: true as const } : {}),
    revision: Number(row.revision),
    key: row.result && 'multipart' in row.result ? null : attempt?.target_key ?? null,
    upload_id: row.result && 'multipart' in row.result ? null : attempt?.upload_id ?? null,
    part_size: attempt ? Number(attempt.part_size) : null, parts,
    target, object_etag: row.result && 'etag' in row.result ? row.result.etag : null,
  })
  // Completed sessions only need the publication receipt, even during a late retry.
  function current_attempt(connection: Connection, row: UploadRow) {
    return row.active_attempt_id && ! ['cancelled', 'expired', 'failed', 'completed'].includes(row.status) ? get_upload_attempt(connection, row) : null
  }
  async function snapshot(session: string, actor: number) {
    return owned(session, actor, async (connection, row) => {
      const attempt = await current_attempt(connection, row)
      return { row, attempt }
    })
  }
  async function get(session: string, actor: number) {
    return owned(session, actor, async (connection, row) => {
      const attempt = await current_attempt(connection, row)
      const [parts] = attempt ? await connection.execute<RowDataPacket[]>('SELECT part_number, byte_length, etag FROM content_transfer_parts WHERE attempt_id = ? ORDER BY part_number', [attempt.id]) : [[]]
      return public_state(row, attempt, parts.map(part => ({ part_number: Number(part.part_number), size: Number(part.byte_length), etag: String(part.etag) })))
    })
  }
  async function list(scope: number, actor: number) {
    const ids = await transaction(async (connection) => {
      await authorize(connection, actor, { scope_id: scope })
      const [rows] = await connection.execute<RowDataPacket[]>(`SELECT id FROM content_transfer_sessions
        WHERE scope_id = ? AND actor_id = ? AND operation = 'upload' AND expires_at > CURRENT_TIMESTAMP(3)
        AND status IN ('queued', 'running', 'uploading', 'verifying') ORDER BY created_at`, [scope, actor])
      return rows.map(row => String(row.id))
    })
    const states: ContentUploadSession[] = []
    for (const id of ids) {
      try {
        const state = await get(id, actor)
        if (! ['cancelled', 'expired', 'failed', 'completed'].includes(state.status))
          states.push(state)
      }
      catch (error) {
        if (! (error instanceof ApiError) || ! [404, 409].includes(error.statusCode))
          throw error
      }
    }
    return states
  }
  async function reservations(scope: number, actor: number) {
    return transaction(async (connection) => {
      await authorize(connection, actor, { scope_id: scope })
      const [rows] = await connection.execute<RowDataPacket[]>(`SELECT id, target_parent_id, target_path, source_attachment_id, JSON_EXTRACT(intent,'$.current_id') current_id
        FROM content_transfer_sessions WHERE scope_id = ? AND operation = 'upload'
        AND status IN ('queued', 'running', 'uploading', 'verifying') AND expires_at > CURRENT_TIMESTAMP(3) ORDER BY id`, [scope])
      return rows.map((row): ContentUploadReservation => ({
        id: String(row.id), path: (row.current_id ? 'current/' : '') + String(row.target_path),
        parent_id: row.target_parent_id == null ? undefined : Number(row.target_parent_id),
        source_id: row.source_attachment_id == null ? undefined : Number(row.source_attachment_id),
      }))
    })
  }
  async function run_attempt<T>(actor: number, claim: TransferClaim, attempt_id: string, action: () => Promise<T>) {
    try {
      return await action()
    }
    catch (error) {
      // Preserve a recorded receipt or an ambiguous Complete. A new owner, a
      // terminal state or a committed write must not be undone by this request.
      await owned(claim.id, actor, async (connection, row) => {
        if (await release_interrupted_transfer(connection, claim, attempt_id))
          await enqueue_workspace_change(connection, Number(row.scope_id), { upload_sessions: [claim.id] })
      }).catch(() => {}) // The lease still expires if the database is unavailable.
      throw error
    }
  }
  async function initialize(session: string, actor: number) {
    const executor = randomUUID().replaceAll('-', '')
    const preparation = await owned(session, actor, async (connection, row) => {
      if (row.result || ['uploading', 'verifying', 'completed'].includes(row.status))
        return null
      if (row.active_attempt_id && (await get_upload_attempt(connection, row)).upload_id)
        return null
      const claim = await claim_transfer(connection, row.id, executor, limits.lease_seconds, 1000)
      if (! claim)
        throw new ApiError(409, '上传正在初始化，请稍后重试')
      await enqueue_workspace_change(connection, Number(row.scope_id), { upload_sessions: [session] })
      return { claim, attempt: await create_transfer_attempt(connection, claim, limits.part_size), mime: row.intent.mime_type ?? 'application/octet-stream' }
    })
    if (preparation) {
      const { attempt, claim, mime } = preparation
      await run_attempt(actor, claim, attempt.id, async () => {
        const upload = await storage.create_multipart_upload(attempt.key, mime)
        let committing = false
        try {
          await owned(session, actor, async (connection, row) => {
            await attach_transfer_upload(connection, claim, attempt.id, upload)
            await release_upload(connection, session, executor, claim.epoch, false)
            await enqueue_workspace_change(connection, Number(row.scope_id), { upload_sessions: [session] })
            committing = true
          })
        }
        catch (error) {
          // A lost COMMIT acknowledgement may already have made this UploadId
          // resumable. The attempt ledger can clean up an uncommitted upload by key.
          if (! committing)
            await storage.abort_multipart_upload(attempt.key, upload).catch(() => {})
          throw error
        }
      })
    }
    const current = await snapshot(session, actor)
    return public_state(current.row, current.attempt)
  }
  async function sign(session: string, actor: number, part: number, md5: string) {
    const plan = await owned(session, actor, async (connection, row) => {
      const attempt = await get_upload_attempt(connection, row)
      const size = await reserve_upload_part(connection, row, attempt, part, md5)
      return { key: attempt.target_key, upload: attempt.upload_id!, size, ttl: Math.min(limits.url_ttl_seconds, Number(row.remaining_seconds)) }
    })
    return storage.signed_part_upload(plan.key, plan.upload, part, plan.size, md5, plan.ttl)
  }
  async function resume(session: string, actor: number) {
    const current = await snapshot(session, actor)
    if (current.row.status !== 'uploading' || ! current.attempt?.upload_id)
      return public_state(current.row, current.attempt)
    const parts: ContentUploadSession['parts'] = []
    let marker = 0
    do {
      const page = await storage.list_multipart_parts(current.attempt.target_key, current.attempt.upload_id, marker).catch(async (error: unknown) => {
        if ((error as { code?: string }).code !== 'NoSuchUpload')
          throw error
        // Complete/abort removes the multipart outside our transaction. Recheck
        // authorized state before interpreting that absence as a storage failure.
        const latest = await snapshot(session, actor)
        if (latest.row.status !== 'uploading' || latest.attempt?.id !== current.attempt!.id)
          return null
        throw error
      })
      if (! page)
        return get(session, actor)
      parts.push(... page.parts)
      if (parts.length > 10_000 || (page.next_marker !== null && page.next_marker <= marker))
        throw new ApiError(502, 'OSS 分片分页异常')
      if (page.next_marker === null)
        break
      marker = page.next_marker
    } while (true)
    await owned(session, actor, async (connection, row) => {
      // Another client may have completed, cancelled or replaced this attempt
      // while ListParts was in flight. Never apply its old inventory afterwards.
      if (row.status !== 'uploading' || row.active_attempt_id !== current.attempt!.id)
        return
      await confirm_upload_parts(connection, row, await get_upload_attempt(connection, row), parts)
      await enqueue_workspace_change(connection, Number(row.scope_id), { upload_sessions: [session] })
    })
    return get(session, actor)
  }
  async function seal(session: string, actor: number) {
    const state = await resume(session, actor)
    if (state.status === 'ready' || state.status === 'completed')
      return state
    const prepared = await owned(session, actor, async (connection, row) => {
      if (row.result && ! ('multipart' in row.result))
        return null
      const attempt = await get_upload_attempt(connection, row)
      const [parts] = await connection.execute<RowDataPacket[]>('SELECT part_number, byte_length AS size, etag FROM content_transfer_parts WHERE attempt_id = ? ORDER BY part_number', [attempt.id])
      const count = Math.ceil(Number(row.expected_size) / Number(attempt.part_size))
      if (parts.length !== count || parts.some((part, index) => Number(part.part_number) !== index + 1 || Number(part.size) !== Math.min(Number(attempt.part_size), Number(row.expected_size) - index * Number(attempt.part_size))))
        throw new ApiError(409, '上传分片尚未完整确认')
      await enqueue_workspace_change(connection, Number(row.scope_id), { upload_sessions: [session] })
      return { attempt, claim: await claim_upload_completion(connection, row, randomUUID().replaceAll('-', ''), limits.lease_seconds), parts, receipt: row.result?.multipart }
    })
    if (! prepared)
      return resume(session, actor)
    const { attempt, claim, parts } = prepared
    async function reject_identity(message: string): Promise<never> {
      // Commit the failure before reporting it. Cleanup uses the attempt ledger
      // and checks for live references independently of this request.
      await owned(session, actor, async (connection, row) => {
        await fail_transfer_attempt(connection, claim, attempt.id)
        await enqueue_workspace_change(connection, Number(row.scope_id), { upload_sessions: [session] })
      })
      throw new ApiError(409, message)
    }
    await run_attempt(actor, claim, attempt.id, async () => {
      let receipt = prepared.receipt
      let metadata = await storage.head_object(attempt.target_key).catch((error: unknown) => {
        if (! receipt && (error as { status?: number }).status === 404)
          return null
        throw error
      })
      if (! metadata) {
        const completed = await observe_upload('multipart_complete', () => storage.complete_multipart_upload(attempt.target_key, attempt.upload_id!, parts.map(part => ({ part_number: Number(part.part_number), etag: part.etag }))), { session_id: session })
        if (! completed.version_id || ! completed.etag || completed.etag.length > 255 || completed.version_id.length > 255)
          return reject_identity('合并回执中的上传对象身份无效')
        const received = { attempt_id: attempt.id, etag: completed.etag, version_id: completed.version_id }
        await owned(session, actor, async (connection, row) => {
          await record_multipart_receipt(connection, claim, received)
          await enqueue_workspace_change(connection, Number(row.scope_id), { upload_sessions: [session] })
        })
        receipt = received
        metadata = await storage.head_object(attempt.target_key)
      }
      if (receipt && (receipt.etag !== metadata.etag || receipt.version_id !== metadata.version_id))
        return reject_identity('合并回执与上传对象身份不符')
      if (metadata.size !== state.size || ! metadata.version_id || await storage.get_object_access(attempt.target_key) !== 'private')
        throw new ApiError(409, '上传对象大小或私密状态不符')
      const snapshot_intent = (await snapshot(session, actor)).row.intent
      if (snapshot_intent.image?.source) {
        const signature = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
        const expected = Math.min(signature.length, state.size)
        const { stream, size } = await storage.get_object_stream(attempt.target_key, metadata.etag, undefined, { start: 0, end: expected - 1 })
        const image_header = new Uint8Array(expected)
        let read = 0
        try {
          if (size !== expected)
            throw new ApiError(409, '图片格式头大小不符')
          for await (const chunk of stream) {
            if (read + chunk.length > expected)
              throw new ApiError(409, '图片格式头超过请求范围')
            image_header.set(chunk, read)
            read += chunk.length
          }
        }
        finally { stream.destroy() }
        if (read !== expected)
          throw new ApiError(409, '图片格式头不完整')
        if (! signature.equals(image_header))
          throw new ApiError(400, '图片编辑输出必须为无损 PNG')
      }
      const [latest, access] = await Promise.all([storage.head_object(attempt.target_key), storage.get_object_access(attempt.target_key)])
      if (latest.etag !== metadata.etag || latest.version_id !== metadata.version_id)
        return reject_identity('上传对象身份已变化')
      const verified = require_private_oss_identity(latest, access, metadata, '上传对象大小、身份或私密状态不符')
      if (verified.etag.length > 255 || verified.version_id.length > 255)
        throw new ApiError(409, '上传对象身份超出允许长度')
      await owned(session, actor, async (connection, row) => {
        await heartbeat_transfer(connection, claim, limits.lease_seconds)
        await verify_transfer_attempt(connection, claim, attempt.id, verified.size)
        await connection.execute('UPDATE content_transfer_sessions SET result = CAST(? AS JSON) WHERE id = ?', [JSON.stringify({ key: attempt.target_key, etag: verified.etag, oss_version_id: verified.version_id, size: verified.size }), session])
        await release_upload(connection, session, claim.executor_id, claim.epoch, true)
        if (on_sealed)
          await on_sealed(connection, await get_upload(connection, session, actor))
        await enqueue_workspace_change(connection, Number(row.scope_id), { upload_sessions: [session] })
      })
    })
    return resume(session, actor)
  }
  async function cancel(session: string, actor: number) {
    const target = await owned(session, actor, async (connection, row) => {
      const attempt = await current_attempt(connection, row)
      await cancel_transfer(connection, session, actor)
      if (! ['cancelled', 'expired', 'failed', 'completed'].includes(row.status)) {
        await on_cancel?.(connection, row)
        await enqueue_workspace_change(connection, Number(row.scope_id), { upload_sessions: [session] })
      }
      return attempt
    })
    if (target?.upload_id)
      await storage.abort_multipart_upload(target.target_key, target.upload_id).catch(() => {})
    const current = await snapshot(session, actor)
    return public_state(current.row, current.attempt)
  }
  async function adopt(session: string, actor: number, publish: (connection: Connection, row: UploadRow) => Promise<UploadPublication>) {
    return owned(session, actor, async (connection, row) => {
      if (row.status === 'completed') {
        const receipt = upload_publication_schema.parse(row.result)
        await enqueue_workspace_change(connection, Number(row.scope_id), { ... receipt.refresh, upload_sessions: [session] })
        return receipt
      }
      if (row.status !== 'verifying' || ! row.result || ! ('key' in row.result))
        throw new ApiError(409, '上传对象尚未就绪')
      const result = await publish(connection, row)
      await adopt_upload_in_transaction(connection, row, result)
      await enqueue_workspace_change(connection, Number(row.scope_id), { ... result.refresh, upload_sessions: [session] })
      return result
    })
  }
  return { get, list, reservations, initialize, sign, resume, seal, cancel,
    adopt: (session: string, actor: number, publish: Parameters<typeof adopt>[2]) => observe_upload('upload_adopt_commit', () => adopt(session, actor, publish), { session_id: session }) }
}
