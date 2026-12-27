import type { Connection, Pool } from 'mysql2/promise'
import type { UploadRow } from './upload-session.repository'
import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { beforeEach, expect, it, vi } from 'vitest'
import { create_upload_sessions } from './upload-session.service'

const id = 'a'.repeat(32)
const attempt_id = 'b'.repeat(32)
let row: UploadRow
const list = vi.fn()
const authorize = vi.fn()
// Exercise the real service and repositories; only SQL and OSS are boundaries.
const execute = vi.fn(async (sql: string): Promise<unknown[]> => {
  if (sql.startsWith('SELECT scope_id'))
    return [[{ scope_id: row.scope_id }]]
  if (sql.includes('FROM content_transfer_sessions'))
    return [[structuredClone(row)]]
  if (sql.includes('FROM content_transfer_attempts'))
    return [[{ id: attempt_id, upload_id: 'upload', target_key: 'stage', part_size: 262144, cleanup_required: 0 }]]
  if (sql.startsWith('SELECT'))
    return [[]]
  if (sql.startsWith('INSERT INTO content_sync_outbox'))
    return [{ affectedRows: 1 }]
  throw new Error(`Unexpected write: ${sql}`)
})
const connection = { execute, beginTransaction: vi.fn(), commit: vi.fn(), rollback: vi.fn(), release: vi.fn() } as unknown as Connection
const dependencies: Parameters<typeof create_upload_sessions>[0] = {
  pool: { execute, getConnection: async () => connection } as unknown as Pool,
  storage: { list_multipart_parts: list } as unknown as Parameters<typeof create_upload_sessions>[0]['storage'],
  target: { bucket: 'test', region: 'test', endpoint: 'https://test' }, authorize,
  limits: { part_size: 262144, lease_seconds: 60, heartbeat_seconds: 10, url_ttl_seconds: 60 },
}
const service = create_upload_sessions(dependencies)

function release_fixture_lease(session: UploadRow, args: unknown[]) {
  if (! session.busy || session.status !== 'running' || session.id !== args[0] || session.executor_id !== args[1]
    || session.execution_epoch !== args[2] || session.active_attempt_id !== args[3]) {
    return [{ affectedRows: 0 }]
  }
  session.busy = 0
  session.executor_id = null
  return [{ affectedRows: 1 }]
}

function seal_fixture(bytes = Buffer.from('abc'), plan?: { number: number, bytes: Buffer }[]) {
  const session: UploadRow = { ... structuredClone(row), expected_size: bytes.length,
    intent: { ... row.intent, expected_size: bytes.length } }
  const attempt = { id: attempt_id, session_id: id, upload_id: 'upload', target_key: 'stage', part_size: 262144,
    cleanup_required: 0, status: 'uploading', execution_epoch: 1 }
  const checksum = createHash('md5').update(bytes)
  const md5 = checksum.copy().digest('base64')
  const etag = checksum.digest('hex')
  const confirmed = { part_number: 1, byte_length: bytes.length, size: bytes.length, etag }
  const digest = (chunk: Buffer) => {
    const checksum = createHash('md5').update(chunk)
    return { base64: checksum.copy().digest('base64'), hex: checksum.digest('hex') }
  }
  const planned = plan ?? [{ number: 1, bytes }]
  const grants = plan
    ? planned.map(part => ({ part_number: part.number, byte_length: part.bytes.length, content_md5: digest(part.bytes).base64 }))
    : [{ part_number: 1, byte_length: bytes.length, content_md5: md5 }]
  const confirmed_rows = plan
    ? planned.map(part => ({ part_number: part.number, byte_length: part.bytes.length, size: part.bytes.length, etag: digest(part.bytes).hex }))
    : [confirmed]
  const metadata = { size: bytes.length, etag: 'assembled-etag', version_id: 'version' }
  const head = vi.fn().mockRejectedValueOnce({ status: 404 }).mockResolvedValue(metadata)
  const complete = vi.fn().mockResolvedValue(metadata)
  const stream = vi.fn(async (_key: string, _etag: string, _signal?: AbortSignal, range?: { start: number, end: number }) => {
    if (! range)
      throw new Error('Unexpected whole-object read during upload completion')
    const header = bytes.subarray(range.start, range.end + 1)
    return { stream: Readable.from(header), size: header.length }
  })
  const remote_parts = plan
    ? planned.map(part => ({ part_number: part.number, size: part.bytes.length, etag: digest(part.bytes).hex }))
    : [{ part_number: 1, size: bytes.length, etag }]
  const access = vi.fn().mockResolvedValue('private')
  const on_sealed = vi.fn()
  const abort = vi.fn().mockResolvedValue(undefined)
  const commit = vi.fn()
  const rollback = vi.fn()
  const sql = vi.fn(async (query: string, args: unknown[] = []): Promise<unknown[]> => {
    if (query.startsWith('SELECT scope_id'))
      return [[{ scope_id: session.scope_id }]]
    if (query.startsWith('SELECT * FROM content_transfer_sessions WHERE id = ? AND executor_id = ?') && (session.executor_id !== args[1] || session.execution_epoch !== args[2]))
      return [[]]
    if (query.includes('FROM content_transfer_sessions'))
      return [[structuredClone(session)]]
    if (query.includes('FROM content_transfer_attempts')) {
      if (args[0] !== attempt.id || (args.length > 2 && args[2] !== attempt.execution_epoch))
        return [[]]
      return [[structuredClone(attempt)]]
    }
    if (query.includes('FROM content_upload_part_grants'))
      return [grants]
    if (query.startsWith('SELECT COUNT(*)'))
      return [[{ count: 1, bytes: bytes.length }]]
    if (query.includes('FROM content_transfer_parts')) {
      if (query.includes('ORDER BY part_number'))
        return [confirmed_rows]
      return [confirmed_rows.filter(part => Number(part.part_number) === Number(args[1]))]
    }
    if (query.includes('SET status = \'running\', executor_id')) {
      session.status = 'running'
      session.executor_id = args[0]
      session.execution_epoch = Number(args[1])
      session.busy = 1
    }
    if (query.includes('SET executor_id = NULL, lease_until = NULL'))
      return release_fixture_lease(session, args)
    if (query.startsWith('UPDATE content_transfer_attempts SET execution_epoch'))
      attempt.execution_epoch = Number(args[0])
    if (query.includes('SET status = \'failed\'')) {
      session.status = 'failed'
      session.result = null
      session.execution_epoch ++
      session.executor_id = null
    }
    if (query.includes('SET status = \'cancelled\'')) {
      session.status = 'cancelled'
      session.execution_epoch ++
      session.executor_id = null
    }
    if (query.includes('SET cleanup_required = 1'))
      attempt.cleanup_required = 1
    if (query.includes('SET status = \'verified\''))
      attempt.status = 'verified'
    if (query.includes('SET lease_until = LEAST('))
      return [{ affectedRows: session.execution_epoch === args[3] ? 1 : 0 }]
    if (query.includes('SET result = CAST'))
      session.result = JSON.parse(String(args[0]))
    if (query.includes('SET status = ?, executor_id = NULL')) {
      session.status = String(args[0])
      session.busy = 0
      session.executor_id = null
    }
    return [{ affectedRows: 1 }]
  })
  const uploads = create_upload_sessions({ ... dependencies,
    pool: { execute: sql, getConnection: async () => ({ execute: sql, beginTransaction: vi.fn(), commit, rollback, release: vi.fn() }) } as unknown as Pool,
    storage: { ... dependencies.storage, list_multipart_parts: vi.fn(async () => ({ parts: remote_parts, next_marker: null })),
      head_object: head, complete_multipart_upload: complete, get_object_access: access, get_object_stream: stream, abort_multipart_upload: abort },
    on_sealed,
  })
  const pending = { multipart: { attempt_id, etag: metadata.etag, version_id: metadata.version_id } }
  return { uploads, session, attempt, head, complete, stream, sql, metadata, remote_parts, confirmed, access, on_sealed, pending, abort, commit, rollback }
}

it('completes ordinary uploads using committed parts and object metadata without downloading their bytes', async () => {
  const f = seal_fixture()
  expect(await f.uploads.seal(id, 1)).toMatchObject({ status: 'ready', size: 3, object_etag: f.metadata.etag })
  expect(f.complete).toHaveBeenCalledExactlyOnceWith('stage', 'upload', [{ part_number: 1, etag: createHash('md5').update('abc').digest('hex') }])
  expect(f.stream).not.toHaveBeenCalled()
  expect(f.session.result).toEqual({ key: 'stage', size: 3, etag: f.metadata.etag, oss_version_id: 'version' })
})

it.each(['etag', 'version_id'] as const)('rejects an oversized OSS %s before recording the verified upload', async (field) => {
  const f = seal_fixture()
  f.metadata[field] = 'x'.repeat(256)
  await expect(f.uploads.seal(id, 1)).rejects.toMatchObject({ statusCode: 409 })
  expect(f.session.result).toBeNull()
  expect(f.on_sealed).not.toHaveBeenCalled()
})

it.each([
  { field: 'size', part: { size: 1 } },
  { field: 'ETag', part: { etag: '0'.repeat(32) } },
])('does not complete when the OSS part $field disagrees with its grant', async ({ part }) => {
  const f = seal_fixture()
  Object.assign(f.remote_parts[0]!, part)
  await expect(f.uploads.seal(id, 1)).rejects.toMatchObject({ statusCode: 409 })
  expect(f.complete).not.toHaveBeenCalled()
  expect(f.session.result).toBeNull()
})

it('does not replace a previously confirmed part when OSS returns different bytes', async () => {
  const f = seal_fixture()
  f.confirmed.etag = '0'.repeat(32)
  await expect(f.uploads.seal(id, 1)).rejects.toMatchObject({ statusCode: 409 })
  expect(f.sql.mock.calls.some(([sql]) => /^(?:INSERT INTO|UPDATE) content_transfer_parts/.test(sql))).toBe(false)
  expect(f.complete).not.toHaveBeenCalled()
  expect(f.session.result).toBeNull()
})

it('does not seal an object if another executor takes over during OSS completion', async () => {
  const f = seal_fixture()
  f.complete.mockImplementationOnce(async () => {
    f.session.execution_epoch ++
    return f.metadata
  })
  await expect(f.uploads.seal(id, 1)).rejects.toMatchObject({ statusCode: 409 })
  expect(f.sql.mock.calls.some(([sql]) => sql.includes('SET status = \'verified\''))).toBe(false)
  expect(f.session.result).toBeNull()
  expect(f.on_sealed).not.toHaveBeenCalled()
})

it.each(['etag', 'version_id'])('rejects a completed object whose %s disagrees with the completion receipt', async (field) => {
  const f = seal_fixture()
  f.complete.mockResolvedValue({ ... f.metadata, [field]: 'changed' })
  await expect(f.uploads.seal(id, 1)).rejects.toMatchObject({ statusCode: 409 })
  expect(f.session.result).toBeNull()
  expect(f.rollback).not.toHaveBeenCalled()
  expect(f.commit.mock.invocationCallOrder.at(- 1)).toBeGreaterThan(f.sql.mock.invocationCallOrder.at(- 1)!)
  await expect(f.uploads.seal(id, 1)).rejects.toMatchObject({ statusCode: 409 })
  expect(f.session.status).toBe('failed')
  expect(f.attempt.cleanup_required).toBe(1)
  expect(f.on_sealed).not.toHaveBeenCalled()
  expect(f.head).toHaveBeenCalledTimes(2)
  expect(f.complete).toHaveBeenCalledOnce()
  const publish = vi.fn()
  await expect(f.uploads.adopt(id, 1, publish)).rejects.toMatchObject({ statusCode: 409 })
  expect(publish).not.toHaveBeenCalled()
})

it.each(['same', 'changed'])('checks the saved completion after a temporary HEAD failure with %s identity', async (identity) => {
  const f = seal_fixture()
  const outage = new Error('temporary HEAD failure')
  f.head.mockRejectedValueOnce(outage)
  await expect(f.uploads.seal(id, 1)).rejects.toBe(outage)
  expect(f.session.result).toEqual(f.pending)
  expect(f.session.busy).toBe(0)
  const states = [await f.uploads.get(id, 1), await f.uploads.resume(id, 1), await f.uploads.initialize(id, 1), ... await f.uploads.list(10, 1)]
  expect(states).toHaveLength(4)
  for (const state of states) {
    expect(state).toMatchObject({ status: 'running', seal_pending: true, object_etag: null, key: null, upload_id: null })
    expect(state).not.toHaveProperty('multipart')
    expect(state).not.toHaveProperty('result')
  }
  const publish = vi.fn()
  await expect(f.uploads.adopt(id, 1, publish)).rejects.toMatchObject({ statusCode: 409 })
  expect(publish).not.toHaveBeenCalled()
  expect(f.attempt.cleanup_required).toBe(0)
  if (identity === 'changed') {
    f.head.mockResolvedValue({ ... f.metadata, etag: 'other' })
    await expect(f.uploads.seal(id, 1)).rejects.toMatchObject({ statusCode: 409 })
    expect(f.session.status).toBe('failed')
    expect(f.attempt.cleanup_required).toBe(1)
    expect(f.on_sealed).not.toHaveBeenCalled()
  }
  else {
    await expect(f.uploads.seal(id, 1)).resolves.toMatchObject({ status: 'ready', object_etag: f.metadata.etag })
    expect(f.on_sealed).toHaveBeenCalledOnce()
  }
  expect(await f.uploads.get(id, 1)).not.toHaveProperty('seal_pending')
  expect(f.complete).toHaveBeenCalledOnce()
})

it('does not issue Complete again on a missing HEAD after a receipt and honours cancellation while waiting', async () => {
  const f = seal_fixture()
  f.head.mockRejectedValue({ status: 404 })
  await expect(f.uploads.seal(id, 1)).rejects.toMatchObject({ status: 404 })
  await expect(f.uploads.seal(id, 1)).rejects.toMatchObject({ status: 404 })
  expect(f.session.result).toEqual(f.pending)
  const cancelled = await f.uploads.cancel(id, 1)
  expect(cancelled).toMatchObject({ status: 'cancelled', key: null, object_etag: null })
  expect(cancelled).not.toHaveProperty('seal_pending')
  expect(f.attempt.cleanup_required).toBe(1)
  expect(f.abort).toHaveBeenCalledExactlyOnceWith('stage', 'upload')
  await expect(f.uploads.seal(id, 1)).rejects.toMatchObject({ statusCode: 409 })
  expect(f.complete).toHaveBeenCalledOnce()
  expect(f.on_sealed).not.toHaveBeenCalled()
})

it('allows immediate retry after a transient ACL failure without losing the receipt', async () => {
  const f = seal_fixture()
  const outage = new Error('temporary ACL failure')
  f.access.mockRejectedValueOnce(outage)
  await expect(f.uploads.seal(id, 1)).rejects.toBe(outage)
  expect(f.session).toMatchObject({ busy: 0, result: f.pending, status: 'running' })
  await expect(f.uploads.seal(id, 1)).resolves.toMatchObject({ status: 'ready' })
  expect(f.complete).toHaveBeenCalledOnce()
})

it('keeps the original error when the interruption cannot be recorded', async () => {
  const f = seal_fixture()
  const outage = new Error('temporary HEAD failure')
  f.head.mockImplementationOnce(async () => {
    f.sql.mockRejectedValueOnce(new Error('database unavailable'))
    throw outage
  })
  await expect(f.uploads.seal(id, 1)).rejects.toBe(outage)
  expect(f.session.busy).toBe(1)
  expect(f.session.result).toEqual(f.pending)
})

it('reconciles an object after the Complete response itself was lost', async () => {
  const f = seal_fixture()
  const outage = new Error('lost Complete response')
  f.complete.mockRejectedValueOnce(outage)
  await expect(f.uploads.seal(id, 1)).rejects.toBe(outage)
  expect(f.session.result).toBeNull()
  expect(await f.uploads.get(id, 1)).not.toHaveProperty('seal_pending')
  await expect(f.uploads.seal(id, 1)).resolves.toMatchObject({ status: 'ready', object_etag: f.metadata.etag })
  expect(f.complete).toHaveBeenCalledOnce()
  expect(f.attempt.cleanup_required).toBe(0)
})

it.each(['epoch', 'attempt', 'adopted'])('does not retire a newer %s when an old HEAD returns conflicting metadata', async (change) => {
  const f = seal_fixture()
  f.head.mockImplementationOnce(async () => {
    if (change === 'epoch')
      f.session.execution_epoch ++
    else if (change === 'attempt')
      f.session.active_attempt_id = 'c'.repeat(32)
    else
      f.attempt.status = 'adopted'
    return { ... f.metadata, etag: 'other' }
  })
  await expect(f.uploads.seal(id, 1)).rejects.toMatchObject({ statusCode: 409 })
  expect(f.session.status).toBe('running')
  if (change !== 'adopted')
    expect(f.session.busy).toBe(1)
  expect(f.attempt.cleanup_required).toBe(0)
  expect(f.on_sealed).not.toHaveBeenCalled()
})

it('refuses changed object identity after metadata validation', async () => {
  const f = seal_fixture()
  f.head.mockReset().mockRejectedValueOnce({ status: 404 }).mockResolvedValueOnce(f.metadata).mockResolvedValue({ ... f.metadata, version_id: 'changed' })
  await expect(f.uploads.seal(id, 1)).rejects.toMatchObject({ statusCode: 409 })
  expect(f.session.result).toBeNull()
  expect(f.session.status).toBe('failed')
  expect(f.attempt.cleanup_required).toBe(1)
})

it('refuses access changed to public before sealing without downloading the object', async () => {
  const f = seal_fixture()
  f.access.mockResolvedValueOnce('private').mockResolvedValue('public-read')
  await expect(f.uploads.seal(id, 1)).rejects.toMatchObject({ statusCode: 409 })
  expect(f.stream).not.toHaveBeenCalled()
  expect(f.session.result).toEqual(f.pending)
  await expect(f.uploads.get(id, 1)).resolves.toMatchObject({ status: 'running', object_etag: null })
  expect(f.on_sealed).not.toHaveBeenCalled()
  expect(f.sql.mock.calls.some(([sql]) => sql.includes('SET status = \'verified\''))).toBe(false)
})

it('reconciles an already-completed object on the exact owned attempt without another completion or full read', async () => {
  const f = seal_fixture()
  f.head.mockReset().mockResolvedValue(f.metadata)
  await expect(f.uploads.seal(id, 1)).resolves.toMatchObject({ status: 'ready' })
  expect(f.complete).not.toHaveBeenCalled()
  expect(f.stream).not.toHaveBeenCalled()
})

it('keeps image edit format validation bounded to the eight-byte PNG signature', async () => {
  const bytes = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0, 1])
  const f = seal_fixture(bytes)
  f.session.intent.image = { mode: 'copy', source: { id: 2, revision: 1, node_revision: 1, key: 'content/att/images/current', is_private: false }, original_name: 'edit.png', original_mime: 'image/png' }
  await expect(f.uploads.seal(id, 1)).resolves.toMatchObject({ status: 'ready' })
  expect(f.stream).toHaveBeenCalledExactlyOnceWith('stage', f.metadata.etag, undefined, { start: 0, end: 7 })
})

it('refuses to seal while OSS reports no confirmed part yet', async () => {
  const f = seal_fixture(Buffer.from('abc'), [])
  await expect(f.uploads.seal(id, 1)).rejects.toMatchObject({ statusCode: 409, message: '上传分片尚未完整确认' })
  expect(f.complete).not.toHaveBeenCalled()
  expect(f.on_sealed).not.toHaveBeenCalled()
  expect(f.session.result).toBeNull()
})

it('refuses to seal when the confirmed parts skip the first part of the plan', async () => {
  const first = Buffer.alloc(262144, 1)
  const second = Buffer.from('abc')
  const f = seal_fixture(Buffer.concat([first, second]), [{ number: 2, bytes: second }])
  await expect(f.uploads.seal(id, 1)).rejects.toMatchObject({ statusCode: 409, message: '上传分片尚未完整确认' })
  expect(f.complete).not.toHaveBeenCalled()
  expect(f.on_sealed).not.toHaveBeenCalled()
  expect(f.session.result).toBeNull()
})

it('rejects invalid image edit bytes before accepting a ready object', async () => {
  const f = seal_fixture()
  f.session.intent.image = { mode: 'copy', source: { id: 2, revision: 1, node_revision: 1, key: 'content/att/images/current', is_private: false }, original_name: 'edit.png', original_mime: 'image/png' }
  await expect(f.uploads.seal(id, 1)).rejects.toMatchObject({ statusCode: 400 })
  expect(f.session.result).toEqual(f.pending)
  await expect(f.uploads.get(id, 1)).resolves.toMatchObject({ status: 'running', object_etag: null })
  expect(f.on_sealed).not.toHaveBeenCalled()
})
beforeEach(() => {
  vi.clearAllMocks()
  list.mockReset()
  authorize.mockReset()
  row = {
    id, actor_id: 1, scope_id: 10, expected_size: 3, status: 'uploading', active_attempt_id: attempt_id,
    remaining_seconds: 100, busy: 0, execution_epoch: 1, revision: 1, result: null,
    intent: { scope_id: 10, operation: 'upload', target_path: 'file.bin', target_location: 'aliyun', target_access: 'public', expected_size: 3, purpose: 'create' },
  } as UploadRow
})

it.each([undefined, 'upload', 'copy', 'overwrite'] as const)('projects image editor markers from stored intent in reads and lists (mode=%s)', async (mode) => {
  row.intent.purpose = mode === 'copy' ? 'create' : 'replace'
  row.intent.source = { id: 2, version: 'v1' }
  if (mode) {
    row.intent.target_path = 'image.png'
    row.intent.image = { mode, source: mode === 'upload' ? null : { id: 2, revision: 1, node_revision: 1, key: 'content/att/images/current', is_private: false },
      original_name: 'image.png', original_mime: 'image/png' }
  }
  const states = [await service.get(id, 1), ... await service.list(10, 1)]
  expect(states).toHaveLength(2)
  for (const state of states) {
    expect(state).not.toHaveProperty('expires_at')
    if (mode === 'overwrite')
      expect(state).toHaveProperty('image_overwrite', true)
    else
      expect(state).not.toHaveProperty('image_overwrite')
    if (mode === 'copy')
      expect(state).toHaveProperty('image_save_as', true)
    else
      expect(state).not.toHaveProperty('image_save_as')
  }
})

it('sees the part another tab committed while waiting for the workspace lock', async () => {
  const checksum = Buffer.alloc(16, 1).toString('base64')
  const sign = vi.fn()
  let locked = false
  let stale_snapshot = false
  const sql = vi.fn(async (query: string) => {
    if (! locked && query.startsWith('SELECT') && ! query.includes('FOR UPDATE'))
      stale_snapshot = true
    if (query.includes('FROM content_upload_part_grants'))
      return [stale_snapshot ? [] : [{ byte_length: 3, content_md5: checksum }]]
    if (query.startsWith('INSERT INTO content_upload_part_grants'))
      return [{ affectedRows: 1 }]
    return execute(query)
  })
  const pool = { execute, getConnection: async () => ({ ... connection, execute: sql }) } as unknown as Pool
  const uploads = create_upload_sessions({ ... dependencies, pool, storage: { ... dependencies.storage, signed_part_upload: sign },
    authorize: async () => { locked = true } })
  await expect(uploads.sign(id, 1, 1, Buffer.alloc(16, 2).toString('base64'))).rejects.toMatchObject({ statusCode: 409 })
  expect(sql.mock.calls.some(([query]) => query.startsWith('INSERT'))).toBe(false)
  expect(sign).not.toHaveBeenCalled()
})

it.each(['session', 'intent'])('refuses to act on a different %s scope after discovery', async (changed) => {
  execute.mockResolvedValueOnce([[{ scope_id: row.scope_id }]])
  if (changed === 'session')
    row.scope_id ++
  else
    row.intent.scope_id ++
  await expect(service.get(id, 1)).rejects.toMatchObject({ statusCode: 409 })
  expect(authorize).toHaveBeenCalledExactlyOnceWith(connection, 1, { scope_id: 10 })
  expect(execute.mock.calls.some(([sql]) => sql.includes('FROM content_transfer_attempts'))).toBe(false)
})

it('authorizes a scope-wide reservation projection without disclosing upload credentials or actor identities', async () => {
  execute.mockResolvedValueOnce([[{ id: 'foreign', target_parent_id: 2, target_path: 'docs/new.txt', source_attachment_id: 3,
    actor_id: 99, intent: { key: 'private-staging-key' }, expected_size: 123 }]])
  expect(await service.reservations(10, 1)).toEqual([{ id: 'foreign', parent_id: 2, path: 'docs/new.txt', source_id: 3 }])
  expect(authorize).toHaveBeenCalledWith(connection, 1, { scope_id: 10 })
  const sql = execute.mock.calls[0]![0]
  expect(sql).toContain('status IN (\'queued\', \'running\', \'uploading\', \'verifying\')')
  expect(sql).toContain('expires_at > CURRENT_TIMESTAMP(3)')
  expect(sql).not.toContain('actor_id =')
})

it('does not disclose reservations after authorization is revoked', async () => {
  const error = new Error('permission revoked')
  authorize.mockRejectedValueOnce(error)
  await expect(service.reservations(10, 1)).rejects.toBe(error)
  expect(execute).not.toHaveBeenCalled()
})

function init_fixture(mime = 'image/gif') {
  Object.assign(row, { status: 'queued', active_attempt_id: null, operation: 'upload' })
  row.intent.mime_type = mime
  row.intent.target_path = 'retained-name.jpg'
  let attempt: Record<string, unknown> | null = null
  const sql = vi.fn(async (query: string, args: unknown[] = []): Promise<unknown[]> => {
    if (query.startsWith('SELECT scope_id'))
      return [[{ scope_id: row.scope_id }]]
    if (query.includes('FROM content_transfer_sessions'))
      return [[structuredClone(row)]]
    if (query.includes('FROM content_transfer_attempts'))
      return [attempt ? [structuredClone(attempt)] : []]
    if (query.startsWith('INSERT INTO content_transfer_attempts')) {
      attempt = { id: args[0], target_key: args[3], part_size: args[4], cleanup_required: 0, upload_id: null, status: 'created' }
    }
    if (query.includes('SET executor_id = ?')) {
      if (row.busy)
        return [{ affectedRows: 0 }]
      row.busy = 1
      row.executor_id = args[0]
      row.status = 'running'
      row.execution_epoch ++
    }
    if (query.includes('SET active_attempt_id = ?'))
      row.active_attempt_id = String(args[0])
    if (query.includes('SET upload_id = ?') && attempt)
      Object.assign(attempt, { upload_id: args[0], status: 'uploading' })
    if (query.includes('SET executor_id = NULL, lease_until = NULL'))
      return release_fixture_lease(row, args)
    if (query.includes('SET status = ?, executor_id = NULL')) {
      row.status = String(args[0])
      row.executor_id = null
      row.busy = 0
    }
    return [{ affectedRows: 1 }]
  })
  const create = vi.fn().mockResolvedValue('upload-id')
  const abort = vi.fn().mockResolvedValue(undefined)
  const commit = vi.fn()
  const uploads = create_upload_sessions({ ... dependencies,
    pool: { execute: sql, getConnection: async () => ({ execute: sql, beginTransaction: vi.fn(), commit, rollback: vi.fn(), release: vi.fn() }) } as unknown as Pool,
    storage: { ... dependencies.storage, create_multipart_upload: create, abort_multipart_upload: abort },
  })
  return { create, abort, commit, uploads }
}

it('reuses the durable upload after losing acknowledgement of its attachment commit', async () => {
  const { create, abort, commit, uploads } = init_fixture()
  const lost = new Error('lost acknowledgement')
  commit.mockResolvedValueOnce(undefined).mockRejectedValueOnce(lost)
  await expect(uploads.initialize(id, 1)).rejects.toBe(lost)
  expect(abort).not.toHaveBeenCalled()
  await expect(uploads.initialize(id, 1)).resolves.toMatchObject({ status: 'uploading', upload_id: 'upload-id' })
  expect(create).toHaveBeenCalledOnce()
})

it('aborts an upload when authorization fails before the attachment can commit', async () => {
  const { create, abort, uploads } = init_fixture()
  const rejected = new Error('access revoked')
  authorize.mockResolvedValueOnce(undefined).mockRejectedValueOnce(rejected)
  await expect(uploads.initialize(id, 1)).rejects.toBe(rejected)
  expect(abort).toHaveBeenCalledExactlyOnceWith(create.mock.calls[0]![0], 'upload-id')
})

it('gives an interrupted initializer a fresh key on immediate retry', async () => {
  const { create, abort, uploads } = init_fixture()
  const lost = new Error('lost response')
  create.mockRejectedValueOnce(lost)
  await expect(uploads.initialize(id, 1)).rejects.toBe(lost)
  expect(row.busy).toBe(0)
  await expect(uploads.initialize(id, 1)).resolves.toMatchObject({ status: 'uploading', upload_id: 'upload-id' })
  expect(create).toHaveBeenCalledTimes(2)
  expect(create.mock.calls[0]![0]).not.toBe(create.mock.calls[1]![0])
  expect(abort).not.toHaveBeenCalled()
})

it.each(['image/gif', 'image/svg+xml'])('initializes original uploads with %s rather than generic binary content type', async (mime) => {
  const { create, uploads } = init_fixture(mime)
  await uploads.initialize(id, 1)
  expect(create).toHaveBeenCalledWith(expect.stringMatching(/^content\/att\/staging\//), mime)
})

it.each(['verifying', 'completed', 'cancelled'])('returns the current %s receipt if another client advanced during ListParts', async (status) => {
  list.mockImplementation(async () => {
    row.status = status
    row.revision = 2
    if (status === 'verifying')
      row.result = { key: 'stage', etag: 'etag', oss_version_id: 'v1', size: 3 }
    if (status === 'completed')
      row.result = { attachment_id: 9, object_key: 'published', version: 'published-version', refresh: {} }
    return { parts: [], next_marker: null }
  })
  await expect(service.resume(id, 1)).resolves.toMatchObject({ status: status === 'verifying' ? 'ready' : status, revision: 2 })
  expect(execute.mock.calls.some(([sql]) => sql.startsWith('INSERT'))).toBe(false)
})

it.each(['completed', 'cancelled'])('reconciles NoSuchUpload against a concurrent %s receipt', async (status) => {
  list.mockImplementation(async () => {
    row.status = status
    row.revision = 2
    if (status === 'completed')
      row.result = { attachment_id: 9, object_key: 'published', version: 'published-version', refresh: {} }
    throw Object.assign(new Error('multipart no longer exists'), { code: 'NoSuchUpload' })
  })
  await expect(service.resume(id, 1)).resolves.toMatchObject({ status, revision: 2 })
})

it('does not reinterpret missing multipart or temporary storage failure as success while still uploading', async () => {
  for (const code of ['NoSuchUpload', 'ServiceUnavailable']) {
    const error = Object.assign(new Error(code), { code })
    list.mockRejectedValueOnce(error)
    await expect(service.resume(id, 1)).rejects.toBe(error)
  }
})

it.each(['get', 'initialize', 'resume', 'seal', 'cancel'] as const)('returns the completed attachment identity on %s without obsolete credentials, writes or outbox events', async (operation) => {
  row.status = 'completed'
  row.result = { attachment_id: 9, object_key: 'published', version: 'published-version', refresh: {} }
  const state = await service[operation](id, 1)
  expect(state).toMatchObject({ status: 'completed', attachment_id: 9, key: null, upload_id: null, part_size: null, parts: [], object_etag: null })
  expect(state).not.toHaveProperty('seal_pending')
  expect(execute.mock.calls.every(([sql]) => sql.startsWith('SELECT'))).toBe(true)
  expect(execute.mock.calls.some(([sql]) => /FROM content_transfer_(?:attempts|parts)/.test(sql))).toBe(false)
})

it.each([
  { field: 'attachment_id', receipt: { attachment_id: 0, refresh: {} } },
  { field: 'refresh', receipt: { attachment_id: 9 } },
])('rejects an invalid $field on a completed publication receipt', async ({ field, receipt }) => {
  const result = { ... receipt, object_key: 'published', version: 'published-version' }
  execute.mockResolvedValueOnce([[{ scope_id: row.scope_id }]])
    .mockResolvedValueOnce([[{ ... row, status: 'completed', result }]])
  await expect(service.get(id, 1)).rejects.toMatchObject({ issues: [expect.objectContaining({ path: [field] })] })
  expect(execute.mock.calls.every(([sql]) => sql.startsWith('SELECT'))).toBe(true)
})

it('rechecks authorization before accepting a concurrent terminal receipt', async () => {
  const denied = Object.assign(new Error('permission revoked'), { statusCode: 403 })
  list.mockImplementation(async () => {
    row.status = 'cancelled'
    authorize.mockRejectedValueOnce(denied)
    throw Object.assign(new Error('multipart no longer exists'), { code: 'NoSuchUpload' })
  })
  await expect(service.resume(id, 1)).rejects.toBe(denied)
})

it('returns the current target path and revision after a concurrent directory move', async () => {
  list.mockImplementation(async () => {
    row.target_path = 'moved/file.bin'
    row.revision = 2
    return { parts: [], next_marker: null }
  })
  await expect(service.resume(id, 1)).resolves.toMatchObject({ path: 'moved/file.bin', revision: 2 })
})

it('commits cancellation and cleanup facts before best-effort OSS abort, and does not replay its hook', async () => {
  let cleanup = false
  const sql = vi.fn(async (query: string): Promise<unknown[]> => {
    if (query.startsWith('SELECT scope_id'))
      return [[{ scope_id: row.scope_id }]]
    if (query.startsWith('SELECT * FROM content_transfer_sessions') || query.includes('TIMESTAMPDIFF'))
      return [[structuredClone(row)]]
    if (query.startsWith('SELECT * FROM content_transfer_attempts'))
      return [[{ id: attempt_id, upload_id: 'upload', target_key: 'stage', part_size: 262144, cleanup_required: 0 }]]
    if (query.startsWith('UPDATE content_transfer_sessions'))
      row.status = 'cancelled'
    else if (query.startsWith('UPDATE content_transfer_attempts'))
      cleanup = true
    else if (query.startsWith('INSERT INTO content_sync_outbox'))
      return [{ affectedRows: 1 }]
    else
      throw new Error(`Unhandled SQL: ${query}`)
    return [{ affectedRows: 1 }]
  })
  const commit = vi.fn()
  const cancel = vi.fn(async () => {
    expect(row.status).toBe('cancelled')
    expect(cleanup).toBe(true)
  })
  const abort = vi.fn(async () => {
    expect(commit).toHaveBeenCalledOnce()
    throw new Error('temporary OSS outage')
  })
  const uploads = create_upload_sessions({ ... dependencies,
    pool: { execute: sql, getConnection: async () => ({ execute: sql, beginTransaction: vi.fn(), commit, rollback: vi.fn(), release: vi.fn() }) } as unknown as Pool,
    storage: { ... dependencies.storage, abort_multipart_upload: abort }, on_cancel: cancel,
  })
  await expect(uploads.cancel(id, 1)).resolves.toMatchObject({ status: 'cancelled' })
  await expect(uploads.cancel(id, 1)).resolves.toMatchObject({ status: 'cancelled' })
  expect(cancel).toHaveBeenCalledOnce()
  expect(abort).toHaveBeenCalledExactlyOnceWith('stage', 'upload')
})
