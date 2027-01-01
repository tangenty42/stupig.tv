import type { Connection } from 'mysql2/promise'
import { beforeEach, expect, it, vi } from 'vitest'
import { accept_transfer, cancel_transfer, claim_transfer, create_transfer_attempt, fail_transfer_attempt, heartbeat_transfer, record_multipart_receipt, release_interrupted_transfer, verify_transfer_attempt } from './transfer-session.repository'

const execute = vi.fn()
const connection = { execute } as unknown as Connection
const claim = { id: 'a'.repeat(32), executor_id: 'b'.repeat(32), epoch: 1 }
const attempt = 'c'.repeat(32)
const intent = {
  scope_id: 1, operation: 'upload' as const, target_path: 'file.bin', target_location: 'aliyun' as const,
  target_access: 'private' as const, expected_size: 262_161, purpose: 'create' as const,
}
beforeEach(() => execute.mockReset())

it('rejects invalid source intents and request identities before any SQL', async () => {
  await expect(accept_transfer(connection, 1, 'bad-request', intent, 60)).rejects.toThrow()
  await expect(accept_transfer(connection, 1, crypto.randomUUID(), { ... intent, source: null } as unknown as typeof intent, 60)).rejects.toThrow()
  expect(execute).not.toHaveBeenCalled()
})

it.each(['copy', 'restore'])('rejects legacy %s intents before reserving a target', async (operation) => {
  const legacy = {
    scope_id: 1, operation, target_path: 'file.bin', target_location: 'aliyun', target_access: 'private', expected_size: 262_161,
    source: { attachment_id: 1, revision: '1', location: 'legacy_private', key: 'source', etag: 'fixed', oss_version_id: null },
  }
  await expect(accept_transfer(connection, 1, crypto.randomUUID(), legacy as unknown as typeof intent, 60)).rejects.toThrow()
  expect(execute).not.toHaveBeenCalled()
})

it('persists an upload intent and stages each attempt under its session', async () => {
  let receipt: { id: string, fingerprint: string }
  execute.mockImplementationOnce(async (_sql, values) => {
    receipt = { id: values[0], fingerprint: values[3] }
    expect(JSON.parse(values[6])).toEqual(intent)
  }).mockImplementationOnce(async () => [[receipt]])
  const session = await accept_transfer(connection, 1, crypto.randomUUID(), intent, 60)
  execute.mockResolvedValueOnce([{ affectedRows: 1 }])
    .mockResolvedValueOnce([[{ expected_size: intent.expected_size }]])
    .mockResolvedValue([{ affectedRows: 1 }])
  const staged = await create_transfer_attempt(connection, { ... claim, id: session.id }, 262_144)
  expect(staged.key).toBe(`content/att/staging/${session.id}/${staged.id}`)
  expect(execute).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO content_transfer_attempts'), [staged.id, session.id, claim.epoch, staged.key, 262_144])
})

it.each(['fingerprint', 'expiry'])('rejects conflicting or expired durable receipts: %s', async (guard) => {
  let actual_fingerprint = ''
  execute.mockImplementationOnce(async (_sql, values) => {
    actual_fingerprint = values[3]
    throw Object.assign(new Error('Duplicate'), { code: 'ER_DUP_ENTRY' })
  }).mockImplementationOnce(async () => [[{ fingerprint: guard === 'expiry' ? actual_fingerprint : 'different', expired: guard === 'expiry' ? 1 : 0 }]])
  await expect(accept_transfer(connection, 1, crypto.randomUUID(), intent, 60)).rejects.toThrow(guard === 'expiry' ? '请求已过期' : '不同的传输内容')
})

it('does not adopt another request that reserved the same target', async () => {
  execute.mockRejectedValueOnce({ code: 'ER_DUP_ENTRY' }).mockResolvedValueOnce([[]])
  await expect(accept_transfer(connection, 1, crypto.randomUUID(), intent, 60)).rejects.toMatchObject({ statusCode: 409 })
})

it('does not grant a competing claim or heartbeat after its conditional update loses', async () => {
  execute.mockResolvedValue([{ affectedRows: 0 }])
  expect(await claim_transfer(connection, claim.id, claim.executor_id, 30, 5)).toBeNull()
  await expect(heartbeat_transfer(connection, claim, 30)).rejects.toMatchObject({ statusCode: 409 })
})

it.each(['record', 'fail'])('refuses to %s a completion when the lease expires after locking the attempt', async (operation) => {
  execute.mockResolvedValueOnce([[{ status: 'running', active_attempt_id: attempt, result: null }]])
    .mockResolvedValueOnce([[{ status: 'uploading', cleanup_required: 0 }]])
    .mockResolvedValueOnce([{ affectedRows: 0 }])
  const action = operation === 'record'
    ? record_multipart_receipt(connection, claim, { attempt_id: attempt, etag: 'etag', version_id: 'version' })
    : fail_transfer_attempt(connection, claim, attempt)
  await expect(action).rejects.toMatchObject({ statusCode: 409 })
  expect(execute).toHaveBeenCalledTimes(3)
  const [sql, args] = execute.mock.calls[2]!
  expect(sql).toContain('lease_until > CURRENT_TIMESTAMP(3)')
  expect(sql).toContain('expires_at > CURRENT_TIMESTAMP(3)')
  expect(args.slice(- 3)).toEqual([claim.id, claim.executor_id, claim.epoch])
})

it.each([0, 1])('releases only the same active claim without erasing its receipt (%d matching rows)', async (affectedRows) => {
  execute.mockResolvedValueOnce([{ affectedRows }])
  expect(await release_interrupted_transfer(connection, claim, attempt)).toBe(affectedRows === 1)
  expect(execute).toHaveBeenCalledOnce()
  const [sql, args] = execute.mock.calls[0]!
  expect(sql).toContain('SET executor_id = NULL, lease_until = NULL')
  expect(sql).toContain('id = ? AND executor_id = ? AND execution_epoch = ?')
  expect(sql).toContain('lease_until > CURRENT_TIMESTAMP(3) AND expires_at > CURRENT_TIMESTAMP(3)')
  expect(sql).toContain('status = \'running\' AND active_attempt_id = ?')
  expect(sql).not.toContain('result =')
  expect(args).toEqual([claim.id, claim.executor_id, claim.epoch, attempt])
})

it('rejects uninitialized attempts before verifying any uploaded bytes', async () => {
  execute.mockResolvedValueOnce([[{ active_attempt_id: attempt, expected_size: intent.expected_size, intent }]])
    .mockResolvedValueOnce([[{ upload_id: null, status: 'created', part_size: 262_144 }]])
  await expect(verify_transfer_attempt(connection, claim, attempt, intent.expected_size)).rejects.toMatchObject({ statusCode: 409 })
  expect(execute).toHaveBeenCalledTimes(2)
})

it('does not verify an assembled object when durable part coverage is incomplete', async () => {
  execute.mockResolvedValueOnce([[{ active_attempt_id: attempt, expected_size: 262_161, intent }]])
    .mockResolvedValueOnce([[{ upload_id: 'upload', status: 'uploading', part_size: 262_144 }]])
    .mockResolvedValueOnce([[{ count: 1, bytes: 262_144 }]])
  await expect(verify_transfer_attempt(connection, claim, attempt, intent.expected_size)).rejects.toMatchObject({ statusCode: 409 })
  expect(execute).toHaveBeenCalledTimes(3)
})

it('marks the attempt verified only after full part coverage', async () => {
  execute.mockResolvedValueOnce([[{ active_attempt_id: attempt, expected_size: 262_161, intent }]])
    .mockResolvedValueOnce([[{ upload_id: 'upload', status: 'uploading', part_size: 262_144 }]])
    .mockResolvedValueOnce([[{ count: 2, bytes: 262_161 }]])
    .mockResolvedValue([{ affectedRows: 1 }])
  await expect(verify_transfer_attempt(connection, claim, attempt, intent.expected_size)).resolves.toBeUndefined()
  expect(execute).toHaveBeenCalledWith('UPDATE content_transfer_attempts SET status = \'verified\' WHERE id = ?', [attempt])
})

it('returns the original completed result on cancellation without deleting the adopted object', async () => {
  const result = { status: 'completed', result: { attachment_id: 42 } }
  execute.mockResolvedValueOnce([[result]])
  expect(await cancel_transfer(connection, claim.id, 1)).toEqual(result)
  expect(execute).toHaveBeenCalledOnce()
})
