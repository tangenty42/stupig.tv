import type { Connection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import { createHash, randomUUID } from 'node:crypto'
import { ApiError } from '@server/errors/ApiError'
import { upload_intent_schema } from '@shared/content/attachments/upload'
import { z } from 'zod'

export { upload_intent_schema }

const id = z.string().regex(/^[\da-f]{32}$/)
const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
type Intent = z.infer<typeof upload_intent_schema>
export interface TransferClaim { id: string, executor_id: string, epoch: number }
export interface MultipartReceipt { attempt_id: string, etag: string, version_id: string }
interface SessionRow extends RowDataPacket {
  id: string
  actor_id: number
  fingerprint: string
  intent: Intent | string
  status: 'uploading' | 'queued' | 'running' | 'verifying' | 'completed' | 'cancelled' | 'failed' | 'expired'
  execution_epoch: number
  active_attempt_id: string | null
  expected_size: number
  expired: number
  result: object | string | null
}

const terminal = new Set(['completed', 'cancelled', 'failed', 'expired'])
function conflict() {
  return new ApiError(409, '传输会话状态或执行权已变化')
}
function claim_values(claim: TransferClaim) {
  return [id.parse(claim.id), id.parse(claim.executor_id), integer.positive().parse(claim.epoch)]
}
// Every mutation is called inside the caller's transaction. Business services
// lock/authorize the scope first, then this session; no storage I/O in that tx.
// This repository is not an authorized API or a background worker.
const lease = `id = ? AND executor_id = ? AND execution_epoch = ?
  AND lease_until > CURRENT_TIMESTAMP(3) AND expires_at > CURRENT_TIMESTAMP(3)`
const fence = `${lease} AND status IN ('running', 'verifying')`

async function touch(connection: Connection, claim: TransferClaim) {
  const [result] = await connection.execute<ResultSetHeader>(`UPDATE content_transfer_sessions SET revision = revision + 1 WHERE ${fence}`, claim_values(claim))
  if (result.affectedRows !== 1)
    throw conflict()
}

async function active_attempt(connection: Connection, claim: TransferClaim, attempt_id: string) {
  // Locks session before attempt/parts. Recheck DB time at the end with touch.
  const [sessions] = await connection.execute<SessionRow[]>(`SELECT * FROM content_transfer_sessions WHERE ${fence} FOR UPDATE`, claim_values(claim))
  const session = sessions[0]
  if (! session || session.active_attempt_id !== id.parse(attempt_id))
    throw conflict()
  const [attempts] = await connection.execute<RowDataPacket[]>('SELECT * FROM content_transfer_attempts WHERE id = ? AND session_id = ? AND execution_epoch = ? FOR UPDATE', [attempt_id, claim.id, claim.epoch])
  if (! attempts[0] || attempts[0].cleanup_required)
    throw conflict()
  return { session, attempt: attempts[0] }
}

/** Stable, strict intent fingerprint; retries never accept a different body. */
export async function accept_transfer(connection: Connection, actor_id: number, request_id: string, input: Intent, lifetime_seconds: number) {
  integer.positive().parse(actor_id)
  z.uuid().parse(request_id)
  z.number().int().min(1).max(604_800).parse(lifetime_seconds)
  const intent = upload_intent_schema.parse(input)
  const encoded = JSON.stringify(intent)
  const fingerprint = createHash('sha256').update(encoded).digest('hex')
  const session_id = randomUUID().replaceAll('-', '')
  try {
    await connection.execute(`INSERT INTO content_transfer_sessions
      (id, actor_id, request_id, fingerprint, scope_id, operation, intent, target_path, target_location, expected_size, status, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, CAST(? AS JSON), ?, ?, ?, ?, TIMESTAMPADD(SECOND, ?, CURRENT_TIMESTAMP(3)))`,
    [session_id, actor_id, request_id, fingerprint, intent.scope_id, intent.operation, encoded, intent.target_path, intent.target_location, intent.expected_size, 'queued', lifetime_seconds])
  }
  catch (error) {
    if ((error as { code?: string }).code !== 'ER_DUP_ENTRY')
      throw error
    // Either a receipt collision or a live target reservation. Never adopt the
    // other request just because its destination name happens to be the same.
  }
  const [rows] = await connection.execute<SessionRow[]>('SELECT *, expires_at <= CURRENT_TIMESTAMP(3) AS expired FROM content_transfer_sessions WHERE actor_id = ? AND request_id = ? FOR UPDATE', [actor_id, request_id])
  const row = rows[0]
  if (! row)
    throw new ApiError(409, '目标名称已被其他传输预约')
  if (row.fingerprint !== fingerprint)
    throw new ApiError(409, '同一请求标识不能用于不同的传输内容')
  if (row.expired)
    throw new ApiError(409, '传输请求已过期，请重新确认状态')
  return row
}

/** Conditional claim uses DB time; competing scanners cannot both win. */
export async function claim_transfer(connection: Connection, session_id: string, executor_id: string, lease_seconds: number, max_claims: number) {
  id.parse(session_id)
  id.parse(executor_id)
  z.number().int().min(1).max(600).parse(lease_seconds)
  z.number().int().min(1).max(1000).parse(max_claims)
  const [result] = await connection.execute<ResultSetHeader>(`UPDATE content_transfer_sessions
    SET executor_id = ?, execution_epoch = execution_epoch + 1, claim_count = claim_count + 1,
      lease_until = LEAST(expires_at, TIMESTAMPADD(SECOND, ?, CURRENT_TIMESTAMP(3))), status = 'running', revision = revision + 1
    WHERE id = ? AND status IN ('queued', 'running', 'verifying') AND expires_at > CURRENT_TIMESTAMP(3)
      AND next_run_at <= CURRENT_TIMESTAMP(3) AND (lease_until IS NULL OR lease_until <= CURRENT_TIMESTAMP(3)) AND claim_count < ?`,
  [executor_id, lease_seconds, session_id, max_claims])
  if (result.affectedRows !== 1)
    return null
  const [rows] = await connection.execute<SessionRow[]>('SELECT execution_epoch FROM content_transfer_sessions WHERE id = ?', [session_id])
  return { id: session_id, executor_id, epoch: Number(rows[0]!.execution_epoch) }
}

export async function heartbeat_transfer(connection: Connection, claim: TransferClaim, lease_seconds: number) {
  z.number().int().min(1).max(600).parse(lease_seconds)
  const [result] = await connection.execute<ResultSetHeader>(`UPDATE content_transfer_sessions
    SET lease_until = LEAST(expires_at, TIMESTAMPADD(SECOND, ?, CURRENT_TIMESTAMP(3))), revision = revision + 1 WHERE ${fence}`,
  [lease_seconds, ... claim_values(claim)])
  if (result.affectedRows !== 1)
    throw conflict()
}

/** Let an interrupted initializer or sealer retry without waiting for lease expiry. */
export async function release_interrupted_transfer(connection: Connection, claim: TransferClaim, attempt_id: string) {
  const [result] = await connection.execute<ResultSetHeader>(`UPDATE content_transfer_sessions
    SET executor_id = NULL, lease_until = NULL, revision = revision + 1
    WHERE ${lease} AND status = 'running' AND active_attempt_id = ?`, [... claim_values(claim), id.parse(attempt_id)])
  return result.affectedRows === 1
}

/** Each new executor attempt gets a different key, isolating late OSS writes. */
export async function create_transfer_attempt(connection: Connection, claim: TransferClaim, part_size: number) {
  z.number().int().min(100 * 1024).max(5 * 1024 ** 3).parse(part_size)
  await touch(connection, claim)
  const [sessions] = await connection.execute<SessionRow[]>('SELECT expected_size FROM content_transfer_sessions WHERE id = ? AND operation = \'upload\'', [claim.id])
  if (! sessions[0])
    throw conflict()
  if (Math.ceil(Number(sessions[0].expected_size) / part_size) > 10_000)
    throw new ApiError(409, '分片计划超过存储服务上限')
  const attempt_id = randomUUID().replaceAll('-', '')
  const key = `content/att/staging/${claim.id}/${attempt_id}`
  await connection.execute('UPDATE content_transfer_attempts SET cleanup_required = 1 WHERE session_id = ? AND status <> \'adopted\'', [claim.id])
  await connection.execute('INSERT INTO content_transfer_attempts (id, session_id, execution_epoch, target_key, part_size) VALUES (?, ?, ?, ?, ?)', [attempt_id, claim.id, claim.epoch, key, part_size])
  const [result] = await connection.execute<ResultSetHeader>(`UPDATE content_transfer_sessions SET active_attempt_id = ?, revision = revision + 1 WHERE ${fence}`, [attempt_id, ... claim_values(claim)])
  if (result.affectedRows !== 1)
    throw conflict()
  return { id: attempt_id, key }
}

export async function attach_transfer_upload(connection: Connection, claim: TransferClaim, attempt_id: string, upload_id: string) {
  z.string().min(1).max(4096).parse(upload_id)
  const { attempt } = await active_attempt(connection, claim, attempt_id)
  if (attempt.upload_id && attempt.upload_id !== upload_id)
    throw conflict()
  if (attempt.status === 'verified' || attempt.status === 'adopted')
    throw conflict()
  await connection.execute('UPDATE content_transfer_attempts SET upload_id = ?, status = \'uploading\' WHERE id = ?', [upload_id, attempt_id])
  await touch(connection, claim)
}

/** A successful Complete binds later HEAD retries, but does not make the object adoptable. */
export async function record_multipart_receipt(connection: Connection, claim: TransferClaim, receipt: MultipartReceipt) {
  const { session, attempt } = await active_attempt(connection, claim, receipt.attempt_id)
  if (session.status !== 'running' || session.result || attempt.status !== 'uploading')
    throw conflict()
  const [result] = await connection.execute<ResultSetHeader>(`UPDATE content_transfer_sessions SET result = CAST(? AS JSON),
    revision = revision + 1 WHERE ${fence}`, [JSON.stringify({ multipart: receipt }), ... claim_values(claim)])
  if (result.affectedRows !== 1)
    throw conflict()
}

/** A stale executor cannot abandon an attempt adopted or reclaimed during the OSS request. */
export async function fail_transfer_attempt(connection: Connection, claim: TransferClaim, attempt_id: string) {
  const { session, attempt } = await active_attempt(connection, claim, attempt_id)
  if (session.status !== 'running' || attempt.status !== 'uploading')
    throw conflict()
  const [result] = await connection.execute<ResultSetHeader>(`UPDATE content_transfer_sessions SET status = 'failed',
    execution_epoch = execution_epoch + 1, executor_id = NULL, lease_until = NULL, result = NULL,
    revision = revision + 1 WHERE ${fence}`, claim_values(claim))
  if (result.affectedRows !== 1)
    throw conflict()
  await connection.execute('UPDATE content_transfer_attempts SET cleanup_required = 1 WHERE id = ?', [attempt_id])
}

export async function verify_transfer_attempt(connection: Connection, claim: TransferClaim, attempt_id: string, size: number) {
  integer.parse(size)
  const { session, attempt } = await active_attempt(connection, claim, attempt_id)
  if (Number(session.expected_size) !== size)
    throw new ApiError(409, '完整对象与固定传输计划不符')
  if (! attempt.upload_id)
    throw conflict()
  const [parts] = await connection.execute<RowDataPacket[]>('SELECT COUNT(*) AS count, COALESCE(SUM(byte_length), 0) AS bytes FROM content_transfer_parts WHERE attempt_id = ?', [attempt_id])
  if (Number(parts[0]!.count) !== Math.ceil(size / Number(attempt.part_size)) || Number(parts[0]!.bytes) !== size)
    throw new ApiError(409, '传输分片检查点不完整')
  await connection.execute('UPDATE content_transfer_attempts SET status = \'verified\' WHERE id = ?', [attempt_id])
  const [result] = await connection.execute<ResultSetHeader>(`UPDATE content_transfer_sessions SET status = 'verifying', revision = revision + 1 WHERE ${fence}`, claim_values(claim))
  if (result.affectedRows !== 1)
    throw conflict()
}

/** Terminal cancellation invalidates the executor; cleanup is a separate fact. */
export async function cancel_transfer(connection: Connection, session_id: string, actor_id: number) {
  id.parse(session_id)
  integer.positive().parse(actor_id)
  const [rows] = await connection.execute<SessionRow[]>('SELECT * FROM content_transfer_sessions WHERE id = ? AND actor_id = ? FOR UPDATE', [session_id, actor_id])
  const row = rows[0]
  if (! row)
    throw new ApiError(404, '传输会话不存在')
  if (terminal.has(row.status))
    return row
  await connection.execute(`UPDATE content_transfer_sessions SET status = 'cancelled', execution_epoch = execution_epoch + 1,
    executor_id = NULL, lease_until = NULL, revision = revision + 1 WHERE id = ?`, [session_id])
  await connection.execute('UPDATE content_transfer_attempts SET cleanup_required = 1 WHERE session_id = ? AND status <> \'adopted\'', [session_id])
  const [updated] = await connection.execute<SessionRow[]>('SELECT * FROM content_transfer_sessions WHERE id = ?', [session_id])
  return updated[0]!
}

/** Expiry keeps the receipt tombstone and durable cleanup targets. */
export async function expire_transfer(connection: Connection, session_id: string) {
  id.parse(session_id)
  const [result] = await connection.execute<ResultSetHeader>(`UPDATE content_transfer_sessions SET status = 'expired', execution_epoch = execution_epoch + 1,
    executor_id = NULL, lease_until = NULL, revision = revision + 1
    WHERE id = ? AND expires_at <= CURRENT_TIMESTAMP(3) AND status IN ('uploading', 'queued', 'running', 'verifying')`, [session_id])
  if (result.affectedRows)
    await connection.execute('UPDATE content_transfer_attempts SET cleanup_required = 1 WHERE session_id = ? AND status <> \'adopted\'', [session_id])
  return result.affectedRows === 1
}
