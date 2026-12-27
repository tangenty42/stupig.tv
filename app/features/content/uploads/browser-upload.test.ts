import type { ContentUploadSession } from '@shared/types/content-upload'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { expect, it, vi } from 'vitest'
import { TrpcApiError } from '~/composables/useTrpcClient'
import { create_browser_upload, verify_upload_file } from './browser-upload'

// Node's ali-oss entry reads paths. Use the same File-based implementation as the app.
vi.mock('ali-oss', () => ({ default: createRequire(import.meta.url)('ali-oss/dist/aliyun-oss-sdk.js') }))

const digest = (bytes: string) => createHash('md5').update(bytes).digest('hex')
const part = (number: number, bytes: string) => ({ part_number: number, size: bytes.length, etag: digest(bytes) })

it('does not read any file bytes before a first upload', async () => {
  const file = new File([new Uint8Array(9 * 1024 ** 2)], 'large.bin')
  const read = vi.spyOn(file, 'slice')
  const progress = vi.fn()
  await verify_upload_file(file, { size: file.size, part_size: 8 * 1024 ** 2, parts: [] }, undefined, progress)
  expect(read).not.toHaveBeenCalled()
  expect(progress).not.toHaveBeenCalled()
})

it('checks only confirmed noncontiguous parts and reports their actual byte total', async () => {
  const file = new File(['abcdefghij'], 'file.bin')
  const read = vi.spyOn(file, 'slice')
  const progress = vi.fn()
  await verify_upload_file(file, { size: 10, part_size: 4, parts: [part(1, 'abcd'), part(3, 'ij')] }, undefined, progress)
  expect(read.mock.calls).toEqual([[0, 4], [8, 10]])
  expect(progress.mock.calls.map(([value]) => value)).toEqual([
    { phase: 'checking', loaded: 0, total: 6 }, { phase: 'checking', loaded: 4, total: 6 }, { phase: 'checking', loaded: 6, total: 6 },
  ])
})

it('rejects a different-size file without reading it', async () => {
  const file = new Blob(['abc'])
  const read = vi.spyOn(file, 'slice')
  await expect(verify_upload_file(file, { size: 4, part_size: 4, parts: [] })).rejects.toThrow('内容一致')
  expect(read).not.toHaveBeenCalled()
})

it('rejects a reselected same-size file that disagrees with an uploaded part before any new OSS work', async () => {
  const state = { id: 'a'.repeat(32), size: 3, status: 'uploading', part_size: 3, parts: [part(1, 'abc')] } as ContentUploadSession
  const api = { resume: vi.fn().mockResolvedValue(state), initialize: vi.fn(), sign: vi.fn(), seal: vi.fn(), cancel: vi.fn() }
  await expect(create_browser_upload(api).run(new File(['xyz'], 'same.bin'))).rejects.toThrow('内容一致')
  expect(api.sign).not.toHaveBeenCalled()
  expect(api.seal).not.toHaveBeenCalled()
})

it('reports lost read permission while checking a confirmed part without sending any more bytes', async () => {
  const file = new File(['abc'], 'file.bin')
  vi.spyOn(file, 'slice').mockReturnValue({ arrayBuffer: vi.fn().mockRejectedValue(new DOMException('Access revoked', 'NotAllowedError')) } as unknown as Blob)
  const state = { size: 3, status: 'uploading', part_size: 3, parts: [part(1, 'abc')] } as ContentUploadSession
  const api = { resume: vi.fn().mockResolvedValue(state), initialize: vi.fn(), sign: vi.fn(), seal: vi.fn(), cancel: vi.fn() }
  await expect(create_browser_upload(api).run(file)).rejects.toMatchObject({ code: 'UPLOAD_FILE_UNREADABLE', message: expect.stringContaining('重新选择') })
  expect(api.sign).not.toHaveBeenCalled()
  expect(api.seal).not.toHaveBeenCalled()
})

it('reports a revoked file when the browser SDK first reads bytes for a part', async () => {
  vi.stubGlobal('window', globalThis)
  vi.stubGlobal('self', globalThis)
  vi.stubGlobal('location', new URL('https://localhost'))
  try {
    const file = new File(['abc'], 'file.bin')
    vi.spyOn(file, 'slice').mockReturnValue({ arrayBuffer: vi.fn().mockRejectedValue(new DOMException('Access revoked', 'NotReadableError')) } as unknown as Blob)
    const state: ContentUploadSession = { id: 'a'.repeat(32), path: file.name, key: 'test', upload_id: 'id', size: file.size, status: 'uploading', part_size: 262144, parts: [],
      target: { bucket: 'test', endpoint: 'https://example.com', region: 'oss-cn-hangzhou' }, object_etag: null }
    const api = { resume: vi.fn().mockResolvedValue(state), initialize: vi.fn(), sign: vi.fn(), seal: vi.fn(), cancel: vi.fn() }
    await expect(create_browser_upload(api).run(file)).rejects.toMatchObject({ code: 'UPLOAD_FILE_UNREADABLE' })
    expect(api.sign).not.toHaveBeenCalled()
    expect(api.seal).not.toHaveBeenCalled()
  }
  finally {
    vi.unstubAllGlobals()
  }
})

it('allows new suffix bytes when the reselected file agrees with every already uploaded part', async () => {
  await expect(verify_upload_file(new Blob(['abcXYZ']), { size: 6, part_size: 3, parts: [part(1, 'abc')] })).resolves.toBeUndefined()
})

it.each([1, 2])('asks for the original file when signed part %i never reached OSS and its retry differs', async (number) => {
  vi.stubGlobal('window', globalThis)
  vi.stubGlobal('self', globalThis)
  vi.stubGlobal('location', new URL('https://localhost'))
  const xhr = vi.fn()
  vi.stubGlobal('XMLHttpRequest', xhr)
  try {
    const part_size = 262144
    const prefix = number === 1 ? '' : 'a'.repeat(part_size)
    const file = new File([prefix, 'xyz'], 'file.bin')
    const state: ContentUploadSession = { id: 'a'.repeat(32), path: file.name, key: 'test', upload_id: 'id', size: file.size, status: 'uploading',
      part_size, parts: prefix ? [part(1, prefix)] : [], target: { bucket: 'test', endpoint: 'https://example.com', region: 'oss-cn-hangzhou' }, object_etag: null }
    const api = { resume: vi.fn().mockResolvedValue(state), initialize: vi.fn(), sign: vi.fn(), seal: vi.fn(), cancel: vi.fn() }
    const driver = create_browser_upload(api)
    api.sign.mockRejectedValueOnce(new TrpcApiError('internal details', 409, { code: 'UPLOAD_FILE_MISMATCH' }))
    await expect(driver.run(file)).rejects.toMatchObject({ code: 'UPLOAD_FILE_MISMATCH', message: '请选择内容一致的原文件' })
    expect(api.sign).toHaveBeenCalledExactlyOnceWith(number, createHash('md5').update('xyz').digest('base64'))
    api.sign.mockRejectedValueOnce(new TrpcApiError('请选择内容一致的原文件', 409))
    await expect(driver.run(file)).rejects.toThrow('上传未完成')
    expect(xhr).not.toHaveBeenCalled()
    expect(api.seal).not.toHaveBeenCalled()
    expect(api.cancel).not.toHaveBeenCalled()
  }
  finally { vi.unstubAllGlobals() }
})

it('checks an already-aborted signal before touching a file', async () => {
  const controller = new AbortController()
  controller.abort()
  const file = new Blob(['abc'])
  const read = vi.spyOn(file, 'slice')
  await expect(verify_upload_file(file, { size: 3, part_size: 3, parts: [part(1, 'abc')] }, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  expect(read).not.toHaveBeenCalled()
})

it('stops after a pending part read when cancellation wins', async () => {
  const file = new Blob(['abcdef'])
  let resolve!: (bytes: ArrayBuffer) => void
  const read = vi.spyOn(file, 'slice').mockReturnValueOnce({ arrayBuffer: () => new Promise(done => resolve = done) } as Blob)
  const controller = new AbortController()
  const progress = vi.fn()
  const pending = verify_upload_file(file, { size: 6, part_size: 3, parts: [part(1, 'abc'), part(2, 'def')] }, controller.signal, progress)
  controller.abort()
  resolve(new TextEncoder().encode('abc').buffer)
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  expect(read).toHaveBeenCalledOnce()
  expect(progress).toHaveBeenCalledOnce()
})

it.each([
  [part(0, 'abc')], [part(2, 'abc')], [part(1, 'abc'), part(1, 'abc')], [{ ... part(1, 'abc'), size: 2 }], [{ ... part(1, 'abc'), etag: 'not-a-part-md5' }],
].map(parts => ({ parts })))('rejects malformed or duplicate confirmed parts before reading bytes: %j', async ({ parts }) => {
  const file = new Blob(['abc'])
  const read = vi.spyOn(file, 'slice')
  await expect(verify_upload_file(file, { size: 3, part_size: 3, parts })).rejects.toThrow('分片计划无效')
  expect(read).not.toHaveBeenCalled()
})

it('skips the local file when resume discovers that another client already merged the parts', async () => {
  const pending = { id: 'a'.repeat(32), size: 3, status: 'running', seal_pending: true, parts: [] }
  const ready = { id: pending.id, status: 'ready' }
  const api = { resume: vi.fn().mockResolvedValue(pending), initialize: vi.fn(), sign: vi.fn(), seal: vi.fn().mockResolvedValue(ready), cancel: vi.fn() }
  const file = new File(['other bytes'], 'file.bin')
  const read = vi.spyOn(file, 'slice')
  const progress = vi.fn()
  expect(await create_browser_upload(api, progress).run(file)).toBe(ready)
  expect(read).not.toHaveBeenCalled()
  expect(api.initialize).not.toHaveBeenCalled()
  expect(api.sign).not.toHaveBeenCalled()
  expect(api.seal).toHaveBeenCalledOnce()
  expect(progress).toHaveBeenCalledExactlyOnceWith({ phase: 'verifying', loaded: pending.size, total: pending.size })
})

it('replays a ready receipt without reading, uploading or completing again', async () => {
  const state = { id: 'a'.repeat(32), size: 3, status: 'ready', parts: [] } as unknown as ContentUploadSession
  const api = { resume: vi.fn().mockResolvedValue(state), initialize: vi.fn(), sign: vi.fn(), seal: vi.fn(), cancel: vi.fn() }
  const file = new File(['abc'], 'file.bin')
  const read = vi.spyOn(file, 'slice')
  expect(await create_browser_upload(api).run(file)).toBe(state)
  expect(read).not.toHaveBeenCalled()
  expect(api.sign).not.toHaveBeenCalled()
  expect(api.seal).not.toHaveBeenCalled()
})

it('does not initialize a session when pause wins a pending resume request', async () => {
  let resolve!: (value: ContentUploadSession) => void
  const api = {
    resume: vi.fn(() => new Promise<ContentUploadSession>((done) => {
      resolve = done
    })),
    initialize: vi.fn(), sign: vi.fn(), seal: vi.fn(), cancel: vi.fn(),
  }
  const driver = create_browser_upload(api)
  const run = driver.run(new File(['abc'], 'file.bin'))
  driver.pause()
  resolve({ status: 'queued' } as ContentUploadSession)
  await expect(run).rejects.toMatchObject({ name: 'AbortError' })
  expect(api.initialize).not.toHaveBeenCalled()
  expect(api.sign).not.toHaveBeenCalled()
})
