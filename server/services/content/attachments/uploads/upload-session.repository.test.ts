import type { Connection } from 'mysql2/promise'
import type { UploadAttempt, UploadRow } from './upload-session.repository'
import { beforeEach, expect, it, vi } from 'vitest'
import { adopt_upload_in_transaction, claim_upload_completion, confirm_upload_parts, get_upload, reserve_upload_part } from './upload-session.repository'

const execute = vi.fn()
const connection = { execute } as unknown as Connection
const session = { id: 'a'.repeat(32), status: 'uploading', expected_size: 262161, execution_epoch: 1, active_attempt_id: 'b'.repeat(32) } as UploadRow
const attempt = { id: 'b'.repeat(32), part_size: 262144, upload_id: 'upload', target_key: 'stage' } as UploadAttempt
beforeEach(() => execute.mockReset())

it('refuses unknown owners and expired sessions', async () => {
  execute.mockResolvedValueOnce([[]]).mockResolvedValueOnce([[{ remaining_seconds: 0 }]])
  await expect(get_upload(connection, session.id, 2)).rejects.toMatchObject({ statusCode: 404 })
  await expect(get_upload(connection, session.id, 1)).rejects.toMatchObject({ statusCode: 409, public_data: { code: 'UPLOAD_SESSION_EXPIRED' } })
})

it('refuses another checksum for an already signed part', async () => {
  execute.mockResolvedValue([[{ byte_length: 262144, content_md5: 'different' }]])
  await expect(reserve_upload_part(connection, session, attempt, 1, '1B2M2Y8AsgTpgAmY7PhCfg==')).rejects.toMatchObject({
    statusCode: 409, public_data: { code: 'UPLOAD_FILE_MISMATCH' }, message: '请选择内容一致的原文件',
  })
  expect(execute).toHaveBeenCalledOnce()
})

it('allows the original bytes to request a new signature after an interrupted PUT', async () => {
  const md5 = '1B2M2Y8AsgTpgAmY7PhCfg=='
  execute.mockResolvedValue([[{ byte_length: 17, content_md5: md5 }]])
  await expect(reserve_upload_part(connection, session, attempt, 2, md5)).resolves.toBe(17)
  expect(execute).toHaveBeenCalledOnce()
})

it('refuses out-of-plan and terminal part grants before any SQL', async () => {
  await expect(reserve_upload_part(connection, session, attempt, 3, '1B2M2Y8AsgTpgAmY7PhCfg==')).rejects.toMatchObject({ statusCode: 400 })
  await expect(reserve_upload_part(connection, { ... session, status: 'cancelled' } as UploadRow, attempt, 1, '1B2M2Y8AsgTpgAmY7PhCfg==')).rejects.toMatchObject({ statusCode: 409 })
  expect(execute).not.toHaveBeenCalled()
})

it('refuses a foreign or changed OSS part rather than trusting client checkpoints', async () => {
  execute.mockResolvedValue([[{ part_number: 1, byte_length: 262144, content_md5: '1B2M2Y8AsgTpgAmY7PhCfg==' }]])
  await expect(confirm_upload_parts(connection, session, attempt, [{ part_number: 1, size: 262144, etag: 'wrong' }])).rejects.toMatchObject({ statusCode: 409 })
  expect(execute).toHaveBeenCalledOnce()
})

it('records a confirmed final part using its number, length and ETag', async () => {
  const checksum = Buffer.alloc(16, 1)
  const part = { part_number: 2, size: 17, etag: checksum.toString('hex') }
  execute.mockResolvedValueOnce([[{ part_number: 2, byte_length: part.size, content_md5: checksum.toString('base64') }]])
    .mockResolvedValueOnce([[]])
  await confirm_upload_parts(connection, session, attempt, [part])
  expect(execute).toHaveBeenCalledWith('INSERT INTO content_transfer_parts (attempt_id, part_number, byte_length, etag) VALUES (?, ?, ?, ?)', [attempt.id, 2, 17, part.etag])
})

it('does not steal a live completion lease or complete a cancelled upload', async () => {
  await expect(claim_upload_completion(connection, { ... session, busy: 1 } as UploadRow, 'executor', 60)).rejects.toMatchObject({ statusCode: 409 })
  await expect(claim_upload_completion(connection, { ... session, status: 'cancelled' } as UploadRow, 'executor', 60)).rejects.toMatchObject({ statusCode: 409 })
  expect(execute).not.toHaveBeenCalled()
})

it('does not transfer an unverified Complete receipt to a different attempt or adopt it as a verified object', async () => {
  const result = { multipart: { attempt_id: 'c'.repeat(32), etag: 'part', version_id: 'v1' } }
  await expect(claim_upload_completion(connection, { ... session, status: 'running', result } as UploadRow, 'executor', 60)).rejects.toMatchObject({ statusCode: 409 })
  expect(execute).not.toHaveBeenCalled()
  execute.mockResolvedValueOnce([[attempt]])
  await expect(adopt_upload_in_transaction(connection, { ... session, status: 'verifying', result } as UploadRow, { attachment_id: 1, object_key: 'stage', version: 'part', refresh: {} })).rejects.toMatchObject({ statusCode: 409 })
  expect(execute).toHaveBeenCalledOnce()
})

it('does not adopt an unverified object', async () => {
  execute.mockResolvedValue([[attempt]])
  await expect(adopt_upload_in_transaction(connection, session, { attachment_id: 1, object_key: 'stage', version: 'etag', refresh: {} })).rejects.toMatchObject({ statusCode: 409 })
  expect(execute).toHaveBeenCalledOnce()
})

it.each([
  { object_key: 'other-key', version: 'verified-etag' },
  { object_key: 'stage', version: 'other-etag' },
])('rejects a publication receipt that differs from the verified key or ETag: %j', async (identity) => {
  const ready = { ... session, status: 'verifying', intent: {}, result: { key: 'stage', etag: 'verified-etag', oss_version_id: 'object-version', size: 262161 } } as UploadRow
  execute.mockResolvedValueOnce([[attempt]])

  await expect(adopt_upload_in_transaction(connection, ready, { attachment_id: 1, ... identity, refresh: {} })).rejects.toMatchObject({ statusCode: 409 })
  expect(execute).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^SELECT /), [attempt.id, session.id])
})

it('requires the completed linked image receipt before adopting WebP instead of the uploaded PNG', async () => {
  const image_session = { ... session, actor_id: 7, status: 'verifying', intent: { image: {} }, result: { key: 'png', etag: 'png-etag' } } as UploadRow
  const receipt = { attachment_id: 2, object_key: 'a.webp', version: 'webp-etag', refresh: {} }
  execute.mockResolvedValueOnce([[attempt]]).mockResolvedValueOnce([[]])
  await expect(adopt_upload_in_transaction(connection, image_session, receipt)).rejects.toMatchObject({ statusCode: 409 })
  execute.mockResolvedValueOnce([[attempt]]).mockResolvedValueOnce([[{ status: 'completed', attachment_id: 2, result: { display: { key: 'a.webp', etag: 'webp-etag' } } }]]).mockResolvedValue([{ affectedRows: 1 }])
  await adopt_upload_in_transaction(connection, image_session, receipt)
  expect(execute.mock.calls.at(- 2)![1]).toEqual([JSON.stringify(receipt), session.id])
})

it.each([
  { reason: 'user cancellation', job: { error_code: null } },
  { reason: 'failed job', job: { status: 'failed' } },
  { reason: 'edited session', image: { mode: 'copy' } },
  { reason: 'edited job', intent: { mode: 'overwrite' } },
  { reason: 'redaction', intent: { redaction: true } },
  { reason: 'another scope', intent: { scope_id: 9 } },
  { reason: 'another actor', intent: { actor_id: 2 } },
  { reason: 'another key', input: { key: 'different' } },
  { reason: 'another ETag', input: { etag: 'changed' } },
  { reason: 'another OSS version', input: { version_id: 'older' } },
  { reason: 'another size', input: { size: 1 } },
  { reason: 'another active attempt', target_key: 'unrelated' },
  { reason: 'wrong receipt key', receipt: { object_key: 'unrelated' } },
  { reason: 'wrong receipt ETag', receipt: { version: 'unrelated' } },
])('rejects an animated original with $reason before committing adoption', async (change) => {
  const image = { mode: 'upload', source: null, original_name: 'a.webp', original_mime: 'image/webp' }
  const object = { key: attempt.target_key, etag: 'verified', oss_version_id: 'v1', size: session.expected_size }
  const ready = { ... session, actor_id: 7, scope_id: 1, status: 'verifying', result: object,
    intent: { image: { ... image, ... change.image }, target_access: 'public' } } as UploadRow
  const intent = { ... image, actor_id: 7, scope_id: 1, is_private: false, ... change.intent,
    input: { key: object.key, etag: object.etag, version_id: object.oss_version_id, size: object.size, ... change.input } }
  const job = { status: 'cancelled', error_code: 'image_animated_plain', intent: JSON.stringify(intent), ... change.job }
  const receipt = { attachment_id: 3, object_key: object.key, version: object.etag, refresh: {}, ... change.receipt }
  execute.mockResolvedValueOnce([[{ ... attempt, target_key: change.target_key ?? object.key }]]).mockResolvedValueOnce([[job]])
  await expect(adopt_upload_in_transaction(connection, ready, receipt)).rejects.toMatchObject({ statusCode: 409 })
  expect(execute).toHaveBeenCalledWith(expect.stringContaining('u.session_id = ? AND j.actor_id = ? AND j.scope_id = ? FOR UPDATE'), [ready.id, 7, 1])
  expect(execute.mock.calls.some(([sql]) => sql.startsWith('UPDATE'))).toBe(false)
})
