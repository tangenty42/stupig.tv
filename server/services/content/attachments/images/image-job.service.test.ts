import type { create_aliyun_oss } from '@server/lib/aliyun-oss'
import type { copy_oss_image_original, create_oss_image_processor } from '@server/lib/oss-image-processing'
import type { Pool } from 'mysql2/promise'
import type { ImageJobIntent } from './image-job.service'
import { createHash } from 'node:crypto'
import { ApiError } from '@server/errors/ApiError'
import { AnimatedImageSourceError } from '@server/lib/oss-image-processing'
import sharp from 'sharp'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@server/lib/db', () => ({ db: {} }))
vi.mock('@config/loader', () => ({ runtime_config: () => ({ aliyun: {
  oss: { bucket: 'dev', endpoint: 'https://oss.example.test' }, esa: { baseUrl: 'https://edge.example.test' }, esaPurge: { siteId: '123' },
}, app: { contentPreload: { enabled: true, maxObjectBytes: 20971520 } } }) }))
const { create_image_jobs, image_job_intent_schema } = await import('./image-job.service')
const { image_original_key } = await import('./image-original-object')
const base = {
  scope_id: 1, actor_id: 1, mode: 'upload', is_private: false, source: null,
  input: { key: 'content/att/staging/abc/def', etag: 'etag', version_id: 'version', size: 20 },
  original_name: 'image.png', original_mime: 'image/png', profile_version: 3, processor: 'oss' as const,
  profile: { maxInputBytes: 100, maxPixels: 100, webpQuality: 60, webpEffort: 0, jpegQuality: 85, jpegBackground: '#ffffff', lqipMaxDimension: 24, lqipQuality: 30, timeoutSeconds: 10 },
}
describe('durable image intent', () => {
  it('keeps overwrite privacy fixed and requires the redaction flag for private-to-public copies', () => {
    expect(image_job_intent_schema.safeParse(base).success).toBe(true)
    expect(image_job_intent_schema.safeParse({ ... base, mode: 'redacted' }).success).toBe(false)
    const source = { id: 2, revision: 1, node_revision: 3, key: 'content/att/images/a.webp', is_private: true }
    expect(image_job_intent_schema.safeParse({ ... base, mode: 'redacted', source }).success).toBe(false)
    expect(image_job_intent_schema.safeParse({ ... base, mode: 'overwrite', source, is_private: true, redacted_policy: 'keep' }).success).toBe(false)
    expect(image_job_intent_schema.safeParse({ ... base, mode: 'copy', source }).success).toBe(false)
    expect(image_job_intent_schema.safeParse({ ... base, mode: 'copy', source, redaction: true }).success).toBe(true)
    expect(image_job_intent_schema.safeParse({ ... base, mode: 'copy', source, is_private: true }).success).toBe(true)
    expect(image_job_intent_schema.safeParse({ ... base, mode: 'overwrite', source }).success).toBe(false)
    expect(image_job_intent_schema.safeParse({ ... base, mode: 'overwrite', source, is_private: true }).success).toBe(true)
  })
  it('does not accept arbitrary external input URLs or invalid encoding profiles', () => {
    expect(image_job_intent_schema.safeParse({ ... base, input: { ... base.input, key: 'https://other/secret' } }).success).toBe(false)
    expect(image_job_intent_schema.safeParse({ ... base, profile: { ... base.profile, webpEffort: 99 } }).success).toBe(false)
  })
  it.each([undefined, 'local', 'sharp'])('rejects the retired processor %s rather than interpreting it as an OSS task', (processor) => {
    expect(image_job_intent_schema.safeParse({ ... base, processor }).success).toBe(false)
  })
})

async function pipeline() {
  const bytes = await sharp({ create: { width: 4, height: 3, channels: 3, background: '#449988' } }).png().toBuffer()
  const input = { ... base.input, size: bytes.length }
  const objects = new Map([[input.key, { bytes, etag: input.etag, version_id: input.version_id }]])
  let copy_fault: 'none' | 'lost' | 'invalid-receipt' = 'none'
  let state = {
    job: { id: 'c'.repeat(32), scope_id: 1, status: 'queued', execution_epoch: 0, executor_id: null as string | null, active_attempt_id: null as string | null,
      intent: { ... base, input, profile: { ... base.profile, maxInputBytes: 1000 } } as ImageJobIntent,
      result: null as Record<string, unknown> | null, attachment_id: null as number | null },
    attempts: [] as { id: string, job_id: string, display_key: string, fallback_key: string, cleanup_required: number, adopted: number }[],
    attachment: { id: 2, story_id: 1, object_key: input.key, node_revision: 1, is_private: 0, original_key: null } as Record<string, unknown>,
    retired: [] as string[],
    preloads: [] as string[],
    events: [] as { resource: string }[],
  }
  let snapshot = structuredClone(state)
  const execute = vi.fn(async (sql: string, values: unknown[] = []): Promise<unknown[]> => {
    if (sql.includes('FROM content_upload_images'))
      return [[{ session_id: 'a'.repeat(32) }]]
    if (sql.startsWith('INSERT INTO content_sync_outbox')) {
      state.events.push(JSON.parse(String(values[2])))
      return [{ affectedRows: 1 }]
    }
    if (sql.startsWith('INSERT IGNORE INTO content_preload_sites'))
      return [{ affectedRows: 1 }]
    if (sql.startsWith('INSERT IGNORE INTO content_preload_jobs')) {
      if (! state.preloads.includes(String(values[3])))
        state.preloads.push(String(values[3]))
      return [{ affectedRows: 1 }]
    }
    if (sql.includes('FROM content_object_retirements'))
      return [state.retired.includes(String(values[0])) ? [{ object_key: values[0] }] : []]
    if (sql.includes('FROM content_stories'))
      return [[{ id: 1 }]]
    if (sql.includes('FROM users'))
      return [[{ id: 1, is_admin: 1, is_banned: 0 }]]
    if (sql.includes('FROM content_image_jobs'))
      return [[structuredClone(state.job)]]
    if (sql.includes('FROM content_image_attempts a'))
      return [state.attempts.filter(a => ! a.adopted && a.cleanup_required && (a.id !== state.job.active_attempt_id || ['failed', 'cancelled'].includes(state.job.status))).map(a => ({ ... a, scope_id: 1 }))]
    if (sql.startsWith('SELECT * FROM content_image_attempts'))
      return [state.attempts.filter(a => a.id === values[0] && a.job_id === values[1])]
    if (sql.includes('FROM content_attachments')) {
      const live = ['object_key', 'original_key', 'display_key', 'fallback_key'].some(key => state.attachment[key] === values[0])
      return [sql.includes('WHERE object_key') ? live ? [state.attachment] : [] : [structuredClone(state.attachment)]]
    }
    if (sql.startsWith('INSERT INTO content_image_attempts')) {
      state.attempts.push({ id: String(values[0]), job_id: String(values[1]), display_key: String(values[2]), fallback_key: String(values[3]), cleanup_required: 1, adopted: 0 })
    }
    else if (sql.startsWith('UPDATE content_image_attempts SET cleanup_required')) {
      state.attempts.filter(a => ! a.adopted).forEach(a => a.cleanup_required = 1)
    }
    else if (sql.startsWith('UPDATE content_image_attempts SET adopted')) {
      Object.assign(state.attempts.find(a => a.id === values[0])!, { adopted: 1, cleanup_required: 0 })
    }
    else if (sql.includes('SET status = \'processing\', execution_epoch')) {
      Object.assign(state.job, { status: 'processing', execution_epoch: values[0], executor_id: values[1], active_attempt_id: values[2], result: null })
    }
    else if (sql.includes('WHERE id = ? AND execution_epoch = ?')) {
      if (state.job.status !== 'processing' || state.job.execution_epoch !== values.at(- 2) || state.job.executor_id !== values.at(- 1))
        return [{ affectedRows: 0 }]
      if (sql.includes('SET status = \'ready\'') || sql.includes('SET status = \'failed\''))
        Object.assign(state.job, { status: sql.includes('SET status = \'ready\'') ? 'ready' : 'failed', result: JSON.parse(String(values[0])), executor_id: null })
      if (sql.includes('SET status = \'cancelled\''))
        Object.assign(state.job, { status: 'cancelled', result: null, executor_id: null })
    }
    else if (sql.includes('SET j.status = \'cancelled\'')) {
      Object.assign(state.job, { status: 'cancelled', execution_epoch: state.job.execution_epoch + 1, executor_id: null })
    }
    else if (sql.includes('SET status = \'queued\'')) {
      if (sql.includes('execution_epoch = execution_epoch + 1'))
        state.job.execution_epoch ++
      Object.assign(state.job, { status: 'queued', result: null, intent: JSON.parse(String(values[0])) })
    }
    else if (sql.includes('SET status = \'completed\'')) {
      Object.assign(state.job, { status: 'completed', attachment_id: values[0] })
    }
    else if (sql.startsWith('UPDATE content_attachments SET original_key')) {
      const [original_key, display_key, fallback_key, metadata, lqip, object_key, version, oss_version_id, file_size, attachment_id] = values
      expect(attachment_id).toBe(state.attachment.id)
      Object.assign(state.attachment, { original_key, display_key, fallback_key, image_metadata: JSON.parse(String(metadata)), lqip, object_key, version, oss_version_id, file_size,
        node_revision: Number(state.attachment.node_revision) + 1, image_revision: Number(state.attachment.image_revision ?? 0) + 1 })
    }
    else if (sql.startsWith('INSERT IGNORE INTO content_object_retirements')) {
      if (! state.retired.includes(String(values[0])))
        state.retired.push(String(values[0]))
    }
    else if (sql.startsWith('UPDATE content_object_retirements')) { /* Shared re-arm is covered by the retirement integration contract. */ }
    else {
      throw new Error(`Unhandled SQL: ${sql}`)
    }
    return [{ affectedRows: 1 }]
  })
  const connection = {
    execute,
    beginTransaction: async () => { snapshot = structuredClone(state) },
    commit: vi.fn(),
    rollback: async () => { state = snapshot },
    release: vi.fn(),
  }
  const storage = {
    head_object: vi.fn(async (key: string) => {
      const object = objects.get(key)
      if (! object)
        throw Object.assign(new Error('missing'), { status: 404 })
      return { etag: object.etag, version_id: object.version_id, size: object.bytes.length }
    }),
    get_object_access: vi.fn().mockResolvedValue('private'),
    get_object_stream: vi.fn(async () => { throw new Error('Unexpected application image read') }),
    put_object: vi.fn(async (key: string, body: Uint8Array) => {
      const etag = createHash('md5').update(body).digest('hex')
      objects.set(key, { bytes: Buffer.from(body), etag, version_id: key })
      return { etag, version_id: key }
    }),
    copy_object: vi.fn(async (source: string, target: string, _access?: string) => {
      await storage.put_object(target, objects.get(source)!.bytes)
      if (copy_fault === 'lost')
        throw new Error('copy acknowledgement lost')
      return { etag: objects.get(target)!.etag, version_id: copy_fault === 'invalid-receipt' ? 'wrong-version' : target }
    }),
    soft_delete_object: vi.fn(async (key: string) => { objects.delete(key) }),
  }
  // Provider boundary: a native copy completes without application body reads.
  const native_copy: typeof copy_oss_image_original = async (_storage, source, target, signal) => {
    signal.throwIfAborted()
    const receipt = await storage.copy_object(source.key, target, 'private')
    signal.throwIfAborted()
    const head = await storage.head_object(target)
    if (receipt.etag !== head.etag || receipt.version_id !== head.version_id || head.size !== source.size)
      throw new ApiError(409, '原图归档回执不符')
    return { key: target, ... head }
  }
  const encode = vi.fn<ReturnType<typeof create_oss_image_processor>>(async (request) => {
    expect(state.attempts.at(- 1)).toMatchObject({ display_key: `${request.prefix}.webp`, fallback_key: `${request.prefix}.jpg`, adopted: 0 })
    const webp_bytes = await sharp(objects.get(request.input.key)!.bytes).webp({ effort: 0 }).toBuffer()
    const jpeg_bytes = await sharp(webp_bytes).jpeg().toBuffer()
    const put = async (key: string, bytes: Buffer, mime: string) => ({ key, ... await request.storage.put_object(key, bytes, mime, 'private'), size: bytes.length })
    const display = await put(`${request.prefix}.webp`, webp_bytes, 'image/webp')
    const fallback = await put(`${request.prefix}.jpg`, jpeg_bytes, 'image/jpeg')
    await request.checkpoint()
    return { display: { ... display, version_id: display.version_id! }, fallback: { ... fallback, version_id: fallback.version_id! }, width: 4, height: 3, lqip: jpeg_bytes }
  })
  const jobs = create_image_jobs({ execute, getConnection: async () => connection } as unknown as Pool, storage as unknown as ReturnType<typeof create_aliyun_oss>, 60, 10, () => encode, native_copy)
  async function adopt(node_revision = 1) {
    await connection.beginTransaction()
    try {
      await jobs.adopt(connection as unknown as Awaited<ReturnType<Pool['getConnection']>>, state.job.id, 1, 1, 2, node_revision)
      await connection.commit()
    }
    catch (error) {
      await connection.rollback()
      throw error
    }
  }
  return {
    jobs, adopt, input, bytes, objects, storage, connection, encode,
    get state() { return state },
    fault: (fault: typeof copy_fault) => copy_fault = fault,
  }
}

it('uses the job budgets from the locked row when a retry races discovery', async () => {
  const f = await pipeline()
  const execute = f.connection.execute.getMockImplementation()!
  f.connection.execute.mockImplementation(async (sql, values) => {
    if (sql.includes('FROM content_image_jobs') && ! sql.includes('FOR UPDATE')) {
      const stale = structuredClone(f.state.job)
      stale.intent.profile.maxInputBytes = 1
      return [[stale]]
    }
    return execute(sql, values)
  })
  await f.jobs.run(f.state.job.id, 1)
  expect(f.encode).toHaveBeenCalledOnce()
  expect(f.state.job.status).toBe('ready')
})

it('isolates an explicit retry from the previous scanner and reports only the claimed generation', async () => {
  const f = await pipeline()
  const job = f.state.job
  Object.assign(job, { status: 'failed', execution_epoch: 4 })
  await f.jobs.retry(job.id, 1)
  await expect(f.jobs.run(job.id, 1, 4)).resolves.toBeUndefined()
  expect(f.state.attempts).toHaveLength(0)
  await expect(f.jobs.run(job.id, 1, job.execution_epoch)).resolves.toEqual({ epoch: 6, status: 'ready' })
  expect(f.state.attempts).toHaveLength(1)
})

it('reports the exact animated fallback generation and leaves its staging object for adoption', async () => {
  const f = await pipeline()
  f.encode.mockRejectedValueOnce(new AnimatedImageSourceError())
  await expect(f.jobs.run(f.state.job.id, 1, 0)).resolves.toEqual({ epoch: 1, status: 'cancelled' })
  expect(f.state.job.status).toBe('cancelled')
  expect(f.connection.execute.mock.calls.some(([sql]) => sql.includes('error_code = \'image_animated_plain\''))).toBe(true)
  await f.jobs.cleanup()
  expect(f.state.retired).not.toContain(f.input.key)
  expect(f.objects.has(f.input.key)).toBe(true)
})

it('keeps an animated edit failed and never permits raw publication', async () => {
  const { f } = await copy_pipeline()
  f.encode.mockRejectedValueOnce(new AnimatedImageSourceError())
  await expect(f.jobs.run(f.state.job.id, 1, 0)).rejects.toBeInstanceOf(AnimatedImageSourceError)
  expect(f.state.job.status).toBe('failed')
  await expect(f.adopt()).rejects.toMatchObject({ statusCode: 409 })
})

it('publishes OSS roles without application readback', async () => {
  const f = await pipeline()
  await f.jobs.run(f.state.job.id, 1)
  expect(f.state.events.map(event => event.resource).sort()).toEqual([
    `content_upload_session:${'a'.repeat(32)}`, `content_upload_session:${'a'.repeat(32)}`,
    'content_uploads:1', 'content_uploads:1',
  ])
  const key = image_original_key(f.state.job.id, f.state.job.active_attempt_id!)
  expect(f.state.job.result?.original).toMatchObject({ key, size: f.input.size })
  expect(f.storage.get_object_stream).not.toHaveBeenCalled()
  expect(f.objects.get(key)!.bytes).toEqual(f.bytes)
  expect(f.state.retired).toEqual([])
  await f.adopt()
  expect(f.state.attachment.original_key).toBe(key)
  expect(f.state.attachment.image_metadata).toMatchObject({ original: { key, name: 'image.png', mime: 'image/png' } })
  expect(f.state.retired).toEqual([f.input.key])
  expect(f.connection.execute.mock.calls.find(([sql]) => sql.startsWith('INSERT IGNORE INTO content_object_retirements'))?.[1])
    .toEqual([f.input.key, 1, 'image-input', 'dev', 'https://oss.example.test', '123', 'https://edge.example.test'])
  expect(f.state.job.status).toBe('completed')
  expect(f.state.preloads).toEqual([f.state.attachment.display_key, f.state.attachment.fallback_key])
  expect(f.state.preloads).not.toContain(f.state.attachment.original_key)
  await f.adopt()
  expect(f.state.preloads).toHaveLength(2)
  expect(f.storage.copy_object).toHaveBeenCalledOnce()
  expect(f.state.retired).toEqual([f.input.key])
  await f.jobs.cleanup()
  expect(f.storage.soft_delete_object).not.toHaveBeenCalled()
})

async function cloud_pipeline() {
  const f = await pipeline()
  return { f, encode: f.encode }
}

function gate() {
  let release!: () => void
  const promise = new Promise<void>(resolve => release = resolve)
  return { promise, release }
}

it('owns cloud targets before execution and adopts cloud receipts through the existing publisher', async () => {
  const { f, encode } = await cloud_pipeline()
  await f.jobs.run(f.state.job.id, 1)
  expect(encode).toHaveBeenCalledOnce()
  expect(f.storage.get_object_stream).not.toHaveBeenCalled()
  expect(f.state.job.status).toBe('ready')
  await f.adopt()
  expect(f.state.job.status).toBe('completed')
  expect(f.state.attachment.display_key).toBe(f.state.attempts[0]!.display_key)
  expect(f.state.attachment.original_key).toBe(image_original_key(f.state.job.id, f.state.job.active_attempt_id!))
})

it('overlaps cloud variants with its own upload archive and waits for both before readiness', async () => {
  const { f, encode } = await cloud_pipeline()
  const encoding = gate()
  const archiving = gate()
  const release_encoding = gate()
  const release_archive = gate()
  const produce = encode.getMockImplementation()!
  const copy = f.storage.copy_object.getMockImplementation()!
  encode.mockImplementation(async (request) => {
    encoding.release()
    await release_encoding.promise
    return produce(request)
  })
  f.storage.copy_object.mockImplementation(async (... args) => {
    archiving.release()
    await release_archive.promise
    return copy(... args)
  })
  const running = f.jobs.run(f.state.job.id, 1)
  await Promise.all([encoding.promise, archiving.promise])
  expect(f.state.job.status).toBe('processing')
  release_archive.release()
  const key = image_original_key(f.state.job.id, f.state.job.active_attempt_id!)
  await vi.waitFor(() => expect(f.objects.has(key)).toBe(true))
  expect(f.state.job.status).toBe('processing')
  release_encoding.release()
  await running
  expect(f.state.job.status).toBe('ready')
  expect(f.state.job.result?.original).toMatchObject({ key })
})

it.each(['variants', 'archive'] as const)('aborts the sibling and drains its in-flight write after %s fails', async (failure) => {
  const { f, encode } = await cloud_pipeline()
  const encoding = gate()
  const archiving = gate()
  const release_survivor = gate()
  const produce = encode.getMockImplementation()!
  const copy = f.storage.copy_object.getMockImplementation()!
  const error = new ApiError(502, 'controlled branch failure')
  encode.mockImplementation(async (request) => {
    encoding.release()
    await archiving.promise
    if (failure === 'variants')
      throw error
    await release_survivor.promise
    return produce(request)
  })
  f.storage.copy_object.mockImplementation(async (... args) => {
    archiving.release()
    await encoding.promise
    if (failure === 'archive')
      throw error
    await release_survivor.promise
    return copy(... args)
  })
  let settled = false
  const running = f.jobs.run(f.state.job.id, 1).then(() => null, error => error).finally(() => {
    settled = true
  })
  await vi.waitFor(() => expect(encode.mock.calls[0]?.[0].signal.aborted).toBe(true))
  expect(settled).toBe(false)
  expect(f.state.job.status).toBe('processing')
  release_survivor.release()
  expect(await running).toBe(error)
  expect(f.state.job.status).toBe('failed')
  expect(f.state.attachment.original_key).toBeNull()
  await f.jobs.cleanup()
  const key = failure === 'variants' ? image_original_key(f.state.job.id, f.state.job.active_attempt_id!) : f.state.attempts[0]!.display_key
  expect(f.objects.has(key)).toBe(true)
  expect(f.state.retired).toContain(key)
})

it('fences cancellation while both cloud branches are in flight and retains cleanup ownership', async () => {
  const { f, encode } = await cloud_pipeline()
  const encoding = gate()
  const archiving = gate()
  const release = gate()
  const produce = encode.getMockImplementation()!
  const copy = f.storage.copy_object.getMockImplementation()!
  encode.mockImplementation(async (request) => {
    encoding.release()
    await release.promise
    return produce(request)
  })
  f.storage.copy_object.mockImplementation(async (... args) => {
    archiving.release()
    await release.promise
    return copy(... args)
  })
  const running = f.jobs.run(f.state.job.id, 1).then(() => null, error => error)
  await Promise.all([encoding.promise, archiving.promise])
  await f.jobs.cancel_upload(f.connection as unknown as Awaited<ReturnType<Pool['getConnection']>>, { id: 'a'.repeat(32), actor_id: 1 })
  release.release()
  expect(await running).toMatchObject({ statusCode: 409 })
  expect(f.state.job.status).toBe('cancelled')
  expect(f.state.attachment.original_key).toBeNull()
  await f.jobs.cleanup()
  const key = image_original_key(f.state.job.id, f.state.job.active_attempt_id!)
  expect(f.state.retired).toContain(key)
  await expect(f.adopt()).rejects.toMatchObject({ statusCode: 409 })
})

it('refuses to process or replay a retired same-row redaction', async () => {
  const f = await pipeline()
  Object.assign(f.state.attachment, { display_key: 'private.webp', fallback_key: 'private.jpg', object_key: 'private.webp', original_key: 'raw', is_private: 1,
    image_revision: 1, link_version_seed: 1 })
  Object.assign(f.state.job.intent, { mode: 'redacted', source: { id: 2, revision: 1, node_revision: 1, key: 'private.webp', is_private: true } })
  await expect(f.jobs.run(f.state.job.id, 1)).rejects.toMatchObject({ statusCode: 409 })
  Object.assign(f.state.job, { status: 'completed', attachment_id: 2 })
  await expect(f.adopt()).rejects.toMatchObject({ statusCode: 409 })
  expect(f.state.attachment).toMatchObject({ object_key: 'private.webp', original_key: 'raw', image_revision: 1, link_version_seed: 1 })
  expect(f.state.retired).toEqual([])
  expect(f.state.preloads).toEqual([])
})

it.each(['display', 'original'] as const)('retains the original and historical link seed when overwriting from %s pixels', async (basis) => {
  const f = await pipeline()
  Object.assign(f.state.attachment, { file_name: 'normal.webp', display_key: 'normal.webp', fallback_key: 'normal.jpg', object_key: 'normal.webp', original_key: 'raw', image_revision: 1,
    link_version_seed: 1 })
  Object.assign(f.state.job.intent, { mode: 'overwrite', ... (basis === 'original' ? { input_basis: basis } : {}), source: { id: 2, revision: 1, node_revision: 1, key: 'normal.webp', is_private: false } })
  await f.jobs.run(f.state.job.id, 1)
  await f.adopt()
  expect(f.state.attachment.original_key).toBe('raw')
  expect(f.state.attachment.link_version_seed).toBe(1)
  expect(f.state.job.intent.source).toMatchObject({ id: 2, revision: 1 })
  expect(f.state.job.intent.input_basis ?? 'display').toBe(basis)
  for (const field of ['source_id', 'source_revision', 'input_basis', 'profile_version'])
    expect(f.state.attachment.image_metadata).not.toHaveProperty(field)
  expect(f.state.retired).toEqual(['normal.webp', 'normal.jpg', f.input.key])
})

async function copy_pipeline(is_private = false) {
  const f = await pipeline()
  const source = { id: 77, story_id: 1, is_private: 0,
    object_key: 'source.webp', display_key: 'source.webp', image_revision: 1, node_revision: 1, original_key: 'source-original' }
  f.state.job.intent.mode = 'copy'
  f.state.job.intent.is_private = is_private
  f.state.attachment.is_private = Number(is_private)
  f.state.attachment.file_name = is_private ? 'vault.good/副本.webp' : 'docs/副本.webp'
  f.state.job.intent.source = { id: 77, revision: 1, node_revision: 1, key: source.display_key, is_private: false }
  const execute = f.connection.execute.getMockImplementation()!
  f.connection.execute.mockImplementation(async (sql, values = []) => {
    if (sql.includes('FROM content_attachments') && Number(values[0]) === source.id)
      return [[structuredClone(source)]]
    return execute(sql, values)
  })
  return { f, source }
}

it('checks original pixels against the locked legal workspace for a policy-only editor', async () => {
  const { f, source } = await copy_pipeline()
  Object.assign(source, { file_name: 'current/source.webp' })
  f.state.job.intent.input_basis = 'original'
  const execute = f.connection.execute.getMockImplementation()!
  f.connection.execute.mockImplementation(async (sql, values = []) => {
    if (sql.includes('FROM content_stories'))
      return [[]]
    if (sql.includes('JOIN content_legal_workspaces'))
      return [[{ namespace_revision: 1 }]]
    if (sql.includes('FROM users'))
      return [[{ id: 1, is_admin: 0, is_banned: 0, permissions: [{ field: 'policy_access', level: 'full' }] }]]
    return execute(sql, values)
  })
  await f.jobs.run(f.state.job.id, 1)
  expect(f.state.job.status).toBe('ready')
})

it.each([false, true])('publishes an independent edited copy (private: %s) with its own initial WebP archive and no source pointers', async (is_private) => {
  const { f, source } = await copy_pipeline(is_private)
  await f.jobs.run(f.state.job.id, 1)
  const key = image_original_key(f.state.job.id, f.state.job.active_attempt_id!)
  const display = f.state.job.result!.display as { key: string, size: number }
  expect(f.state.job.result?.original).toMatchObject({ key, size: display.size })
  expect(key).not.toBe(display.key)
  expect(f.objects.get(key)?.bytes).toEqual(f.objects.get(display.key)?.bytes)
  expect(f.storage.copy_object).toHaveBeenCalledExactlyOnceWith(display.key, key, 'private')
  await f.adopt()
  expect(f.state.attachment).toMatchObject({ is_private: Number(is_private), original_key: key, display_key: display.key, fallback_key: expect.stringMatching(/\.jpg$/),
    image_metadata: { original: { key, name: '副本.webp', mime: 'image/webp' } } })
  expect(f.state.attachment.image_metadata).not.toHaveProperty('source_id')
  expect(f.state.attachment.image_metadata).not.toHaveProperty('source_revision')
  expect(f.state.attachment.image_metadata).not.toHaveProperty('redaction_source_id')
  expect(f.state.attachment.image_metadata).not.toHaveProperty('archive_source_id')
  expect(f.state.attachment.image_metadata).not.toHaveProperty('archive_source_key')
  source.original_key = 'replaced-source-original'
  source.is_private = 1
  await f.adopt() // Committed replay must not recheck the detached source.
  expect(f.state.attachment.original_key).toBe(key)
  expect(f.storage.copy_object).toHaveBeenCalledOnce()
})

it('still fences a changed source before an independent copy has published', async () => {
  const { f, source } = await copy_pipeline()
  await f.jobs.run(f.state.job.id, 1)
  source.node_revision ++
  await expect(f.adopt()).rejects.toMatchObject({ statusCode: 409 })
  expect(f.state.attachment.original_key).toBeNull()
})

it.each([false, true])('keeps the initial copy archive through overwrite edits (private: %s) and retires only replaced roles', async (is_private) => {
  const { f } = await copy_pipeline(is_private)
  await f.jobs.run(f.state.job.id, 1)
  await f.adopt()
  Object.assign(f.state.attachment.image_metadata as object, { archive_source_id: 77, archive_source_key: 'obsolete' })
  const archive = String(f.state.attachment.original_key)
  const initial = Buffer.from(f.objects.get(archive)!.bytes)
  const display = String(f.state.attachment.display_key)
  const fallback = String(f.state.attachment.fallback_key)
  const input = { ... f.input, key: 'content/att/staging/overwrite/pixels' }
  const uploaded = await f.storage.put_object(input.key, f.bytes)
  Object.assign(input, uploaded)
  Object.assign(f.state.job, { id: 'd'.repeat(32), status: 'queued', result: null })
  Object.assign(f.state.job.intent, { mode: 'overwrite', input,
    source: { id: 2, revision: Number(f.state.attachment.image_revision), node_revision: Number(f.state.attachment.node_revision), key: display, is_private } })
  await f.jobs.run(f.state.job.id, 1)
  expect(f.state.job.result?.original).toBeNull()
  await f.adopt(Number(f.state.attachment.node_revision))
  expect(f.state.attachment).toMatchObject({ original_key: archive, is_private: Number(is_private) })
  expect(f.state.attachment.image_metadata).not.toHaveProperty('archive_source_id')
  expect(f.state.attachment.image_metadata).not.toHaveProperty('archive_source_key')
  expect(f.objects.get(archive)?.bytes).toEqual(initial)
  expect(f.state.retired).toEqual(expect.arrayContaining([display, fallback, input.key]))
  expect(f.state.retired).not.toContain(archive)
})

it.each(['missing', 'wrong-size'])('refuses a copy archive receipt that is %s', async (fault) => {
  const { f } = await copy_pipeline()
  await f.jobs.run(f.state.job.id, 1)
  if (fault === 'missing')
    f.state.job.result!.original = null
  else
    (f.state.job.result!.original as { size: number }).size ++
  await expect(f.adopt()).rejects.toMatchObject({ statusCode: 409 })
  expect(f.state.attachment.original_key).toBeNull()
})

it('rejects an upload archive receipt that contradicts the source size', async () => {
  const f = await pipeline()
  await f.jobs.run(f.state.job.id, 1)
  const original = f.state.job.result!.original as { size: number }
  original.size ++
  await expect(f.adopt()).rejects.toMatchObject({ statusCode: 409 })
  expect(f.state.attachment.original_key).toBeNull()
  expect(f.storage.get_object_stream).not.toHaveBeenCalled()
})

it('rejects an unmarked local task before claiming or reading any image bytes', async () => {
  const f = await pipeline()
  delete (f.state.job.intent as Partial<ImageJobIntent>).processor
  await expect(f.jobs.run(f.state.job.id, 1)).rejects.toMatchObject({ statusCode: 409, message: '图片任务格式已失效，请重新上传' })
  expect(f.state.attempts).toEqual([])
  expect(f.state.job.status).toBe('queued')
  expect(f.encode).not.toHaveBeenCalled()
  expect(f.storage.get_object_stream).not.toHaveBeenCalled()
  expect(f.storage.copy_object).not.toHaveBeenCalled()
})

it('rolls back both the original pointer and input retirement when publication fails', async () => {
  const f = await pipeline()
  await f.jobs.run(f.state.job.id, 1)
  f.connection.commit.mockRejectedValueOnce(new Error('commit failed'))
  await expect(f.adopt()).rejects.toThrow('commit failed')
  expect(f.state.attachment.original_key).toBeNull()
  expect(f.state.retired).toEqual([])
  expect(f.state.job.status).toBe('ready')
  expect(f.objects.has(f.input.key)).toBe(true)
})

it.each(['original', 'display', 'fallback'])('refuses publication of a retiring image %s role', async (role) => {
  const f = await pipeline()
  await f.jobs.run(f.state.job.id, 1)
  const result = f.state.job.result![role] as { key: string }
  f.state.retired.push(result.key)
  await expect(f.adopt()).rejects.toMatchObject({ statusCode: 409 })
  expect(f.state.attachment.object_key).toBe(f.input.key)
  expect(f.state.job.status).toBe('ready')
})

it.each([
  ['lost', 'upload'], ['invalid-receipt', 'upload'], ['lost', 'copy'], ['invalid-receipt', 'copy'],
] as const)('recovers a %s archive for %s through the attempt ledger and fresh retry keys', async (fault, mode) => {
  const f = mode === 'copy' ? (await copy_pipeline()).f : await pipeline()
  f.fault(fault)
  await expect(f.jobs.run(f.state.job.id, 1)).rejects.toThrow()
  const abandoned = image_original_key(f.state.job.id, f.state.job.active_attempt_id!)
  expect(f.objects.has(abandoned)).toBe(true)
  expect(f.state.job.status).toBe('failed')
  expect(f.state.events.map(event => event.resource).sort()).toEqual([
    `content_upload_session:${'a'.repeat(32)}`, `content_upload_session:${'a'.repeat(32)}`,
    'content_uploads:1', 'content_uploads:1',
  ]) // Processing and failure each commit their upload-only notification.
  await expect(f.adopt()).rejects.toMatchObject({ statusCode: 409 })
  await f.jobs.cleanup()
  expect(f.objects.has(abandoned)).toBe(true)
  expect(f.state.retired).toContain(abandoned)
  expect(f.storage.soft_delete_object).not.toHaveBeenCalled()
  expect(f.objects.has(f.input.key)).toBe(true)
  f.fault('none')
  await f.jobs.retry(f.state.job.id, 1)
  await f.jobs.run(f.state.job.id, 1)
  expect(image_original_key(f.state.job.id, f.state.job.active_attempt_id!)).not.toBe(abandoned)
  await f.adopt()
  expect(f.state.job.status).toBe('completed')
})

it('does not adopt a ready receipt whose original is missing or belongs to another attempt', async () => {
  const f = await pipeline()
  await f.jobs.run(f.state.job.id, 1)
  const original = f.state.job.result!.original as Record<string, unknown>
  f.state.job.result!.original = null
  await expect(f.adopt()).rejects.toMatchObject({ statusCode: 409 })
  f.state.job.result!.original = { ... original, key: f.input.key }
  await expect(f.adopt()).rejects.toMatchObject({ statusCode: 409 })
  expect(f.state.attachment.original_key).toBeNull()
  expect(f.state.retired).toEqual([])
})

it.each(['upload', 'copy'])('fences a %s archive write that finishes after cancellation and cleans it on the next pass', async (mode) => {
  const f = mode === 'copy' ? (await copy_pipeline()).f : await pipeline()
  let release!: () => void
  let reached!: () => void
  const gate = new Promise<void>(resolve => release = resolve)
  const started = new Promise<void>(resolve => reached = resolve)
  const copy = f.storage.copy_object.getMockImplementation()!
  f.storage.copy_object.mockImplementation(async (... args) => {
    reached()
    await gate
    return copy(... args)
  })
  const running = f.jobs.run(f.state.job.id, 1).then(() => null, error => error)
  await Promise.race([started, running.then((error) => {
    throw error ?? new Error('copy did not start')
  })])
  try {
    await f.jobs.cancel_upload(f.connection as unknown as Awaited<ReturnType<Pool['getConnection']>>, { id: 'a'.repeat(32), actor_id: 1 })
    await f.jobs.cleanup()
  }
  finally {
    release()
  }
  expect(await running).toMatchObject({ statusCode: 409 })
  const key = image_original_key(f.state.job.id, f.state.job.active_attempt_id!)
  expect(f.objects.has(key)).toBe(true)
  expect(f.state.job.status).toBe('cancelled')
  await f.jobs.cleanup()
  expect(f.objects.has(key)).toBe(true)
  expect(f.state.retired).toContain(key)
  expect(f.storage.soft_delete_object).not.toHaveBeenCalled()
  expect(f.objects.has(f.input.key)).toBe(true)
  await expect(f.adopt()).rejects.toMatchObject({ statusCode: 409 })
})
