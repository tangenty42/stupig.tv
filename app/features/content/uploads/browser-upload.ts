import type { ContentUploadPartGrant, ContentUploadSession } from '@shared/types/content-upload'
import { md5 } from '@noble/hashes/legacy.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { settings } from '@shared/settings'
import { upload_file_read_error } from './picks'

export interface UploadSessionApi {
  resume: () => Promise<ContentUploadSession>
  initialize: () => Promise<ContentUploadSession>
  sign: (part: number, md5: string) => Promise<ContentUploadPartGrant>
  seal: () => Promise<ContentUploadSession>
  cancel: () => Promise<ContentUploadSession>
}
export interface UploadProgress { phase: 'checking' | 'uploading' | 'verifying' | 'ready', loaded: number, total: number, confirmed?: number }

function file_mismatch() {
  return Object.assign(new Error('请选择内容一致的原文件'), { code: 'UPLOAD_FILE_MISMATCH' })
}

/** Only previously uploaded parts need comparison when continuing a selection. */
export async function verify_upload_file(file: Blob, state: Pick<ContentUploadSession, 'size' | 'part_size' | 'parts'>, signal?: AbortSignal, progress?: (value: UploadProgress) => void) {
  signal?.throwIfAborted()
  if (file.size !== state.size)
    throw file_mismatch()
  if (! state.parts.length)
    return
  const part_size = state.part_size
  if (! part_size || ! Number.isSafeInteger(part_size) || part_size <= 0)
    throw new Error('上传分片计划无效')
  const seen = new Set<number>()
  for (const part of state.parts) {
    const expected = Math.min(part_size, file.size - (part.part_number - 1) * part_size)
    if (! Number.isInteger(part.part_number) || part.part_number < 1 || part.part_number > 10_000 || seen.has(part.part_number)
      || expected <= 0 || part.size !== expected || ! /^[a-f0-9]{32}$/i.test(part.etag)) {
      throw new Error('上传分片计划无效')
    }
    seen.add(part.part_number)
  }
  const total = state.parts.reduce((sum, part) => sum + part.size, 0)
  let loaded = 0
  progress?.({ phase: 'checking', loaded, total })
  for (const part of state.parts) {
    signal?.throwIfAborted()
    const start = (part.part_number - 1) * part_size
    const bytes = await file.slice(start, start + part.size).arrayBuffer().catch((error: unknown) => {
      throw upload_file_read_error(error) ?? error
    })
    signal?.throwIfAborted()
    if (bytesToHex(md5(new Uint8Array(bytes))) !== part.etag.toLowerCase())
      throw file_mismatch()
    loaded += part.size
    progress?.({ phase: 'checking', loaded, total })
  }
}

/**
 * Official SDK schedules parts/checkpoints. Its supported urllib boundary
 * replaces locally generated placeholder signatures with server capabilities.
 * No placeholder credential, SDK Authorization or STS header reaches the wire.
 */
export function create_browser_upload(api: UploadSessionApi, progress?: (value: UploadProgress) => void) {
  let active: AbortController | null = null
  let sdk_cancel: (() => void) | null = null
  async function run(file: File) {
    if (active)
      throw new Error('该上传正在进行')
    const controller = new AbortController()
    active = controller
    const signal = controller.signal
    let signed_part_mismatch = false
    try {
      let state = await api.resume()
      signal.throwIfAborted()
      if (state.status === 'queued' || (state.status === 'running' && ! state.seal_pending))
        state = await api.initialize()
      signal.throwIfAborted()
      if (state.status === 'ready' || state.status === 'completed')
        return state
      // Another client may have merged the parts since the last session list.
      if (! state.seal_pending)
        await verify_upload_file(file, state, signal, progress)
      if (state.status === 'running' || state.status === 'verifying') {
        progress?.({ phase: 'verifying', loaded: state.size, total: state.size })
        state = await api.seal()
      }
      signal.throwIfAborted()
      if (state.status === 'ready' || state.status === 'completed')
        return state
      if (state.status !== 'uploading' || ! state.key || ! state.upload_id || ! state.part_size)
        throw new Error('上传会话当前不可继续')
      const current = state
      const part_size = state.part_size
      const offsets = new Map(state.parts.map(part => [part.part_number, part.size]))
      const confirmed = new Map(offsets)
      const emit = () => progress?.({ phase: 'uploading', loaded: [... offsets.values()].reduce((sum, value) => sum + value, 0), total: file.size,
        confirmed: [... confirmed.values()].reduce((sum, value) => sum + value, 0) })
      const transport = async (raw_url: string, options: { method: string, content: Uint8Array }) => {
        signal.throwIfAborted()
        const url = new URL(raw_url)
        if (decodeURIComponent(url.pathname) !== `/${current.key}` || url.searchParams.get('uploadId') !== current.upload_id)
          throw new Error('SDK 请求与上传会话不符')
        if (options.method === 'POST' && [... url.searchParams.keys()].join() === 'uploadId') {
          progress?.({ phase: 'verifying', loaded: file.size, total: file.size })
          state = await api.seal()
          if (state.status !== 'ready' && state.status !== 'completed')
            throw new Error('上传尚未确认就绪')
          const etag = state.object_etag ?? ''
          return { status: 200, headers: { etag }, res: { status: 200, headers: { etag } },
            data: `<CompleteMultipartUploadResult><ETag>${etag}</ETag></CompleteMultipartUploadResult>` }
        }
        const number = Number(url.searchParams.get('partNumber'))
        const size = Math.min(part_size, file.size - (number - 1) * part_size)
        if (options.method !== 'PUT' || [... url.searchParams.keys()].sort().join() !== 'partNumber,uploadId'
          || ! Number.isInteger(number) || number < 1 || size <= 0 || options.content.byteLength !== size) {
          throw new Error('SDK 分片与固定计划不符')
        }
        const body = new Uint8Array(options.content)
        const checksum = btoa(String.fromCharCode(... md5(body)))
        // A signed part whose PUT was interrupted is absent from ListParts.
        // Keep the signer's decision across ali-oss's requestError wrapping.
        const grant = await api.sign(number, checksum).catch((error: unknown) => {
          if (error instanceof Error && 'code' in error && error.code === 'UPLOAD_FILE_MISMATCH')
            signed_part_mismatch = true
          throw error
        })
        const signed = new URL(grant.url)
        const endpoint = new URL(current.target.endpoint)
        if (signed.protocol !== 'https:' || signed.host !== `${current.target.bucket}.${endpoint.host}`
          || decodeURIComponent(signed.pathname) !== `/${current.key}` || signed.searchParams.get('uploadId') !== current.upload_id
          || signed.searchParams.get('partNumber') !== String(number) || grant.method !== 'PUT'
          || grant.headers['Content-Length'] !== String(size) || grant.headers['Content-MD5'] !== checksum
          || grant.headers['Content-Type'] !== 'application/octet-stream') {
          throw new Error('分片授权与上传会话不符')
        }
        signal.throwIfAborted()
        return new Promise((resolve, reject) => {
          const xhr = new XMLHttpRequest()
          const abort = () => xhr.abort()
          xhr.open('PUT', grant.url)
          xhr.timeout = settings.app.content.attachment.upload.requestTimeoutSeconds * 1000
          xhr.responseType = 'arraybuffer'
          // Content-Length is forbidden to browser JS. Blob supplies its actual
          // length automatically, which must still match the server signature.
          xhr.setRequestHeader('Content-Type', grant.headers['Content-Type'])
          xhr.setRequestHeader('Content-MD5', grant.headers['Content-MD5'])
          xhr.upload.onprogress = (event) => {
            offsets.set(number, Math.min(event.loaded, size))
            emit()
          }
          xhr.onload = () => {
            const headers: Record<string, string> = {}
            for (const line of xhr.getAllResponseHeaders().trim().split(/[\r\n]+/)) {
              const colon = line.indexOf(':')
              if (colon > 0)
                headers[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1).trim()
            }
            resolve({ status: xhr.status, headers, res: { status: xhr.status, headers }, data: new TextDecoder().decode(xhr.response) })
          }
          xhr.onerror = xhr.ontimeout = () => reject(new Error('分片传输中断'))
          xhr.onabort = () => reject(new DOMException('上传已暂停', 'AbortError'))
          xhr.onloadend = () => signal.removeEventListener('abort', abort)
          signal.addEventListener('abort', abort, { once: true })
          xhr.send(new Blob([body]))
          if (signal.aborted)
            xhr.abort()
        })
      }
      const { default: OSS } = await import('ali-oss')
      const sdk_options = { ... current.target, secure: true, authorizationV4: true,
        accessKeyId: 'server-signed-request', accessKeySecret: 'server-signed-request', stsToken: 'server-signed-request',
        refreshSTSTokenInterval: settings.app.content.attachment.upload.urlTtlSeconds * 1000,
        urllib: { request: transport } }
      const sdk = new OSS(sdk_options)
      sdk_cancel = () => sdk.cancel()
      emit()
      await sdk.multipartUpload(current.key!, file, {
        checkpoint: { file, name: current.key!, fileSize: file.size, partSize: part_size, uploadId: current.upload_id!,
          doneParts: current.parts.map(part => ({ number: part.part_number, etag: part.etag })) },
        partSize: part_size, parallel: 1,
        progress: async (_ratio, checkpoint) => {
          if (checkpoint) {
            for (const part of checkpoint.doneParts) {
              offsets.set(part.number, Math.min(part_size, file.size - (part.number - 1) * part_size))
              confirmed.set(part.number, Math.min(part_size, file.size - (part.number - 1) * part_size))
            }
          }
          emit()
        },
      })
      signal.throwIfAborted()
      progress?.({ phase: 'ready', loaded: file.size, total: file.size })
      return state
    }
    catch (error) {
      if (signal.aborted)
        throw new DOMException('上传已暂停，可重新选择原文件继续', 'AbortError')
      if (signed_part_mismatch)
        throw file_mismatch()
      // SDK errors can contain request URLs/checkpoints. Keep them out of UI logs.
      if (error instanceof Error) {
        if ('code' in error && (error.code === 'UPLOAD_FILE_MISMATCH' || error.code === 'UPLOAD_FILE_UNREADABLE'))
          throw error
        // ali-oss annotates a failed part read with its part number and DOM exception name.
        if ('partNum' in error) {
          const read_error = upload_file_read_error(error)
          if (read_error)
            throw read_error
        }
      }
      throw new Error('上传未完成')
    }
    finally {
      active = null
      sdk_cancel = null
    }
  }
  function pause() {
    active?.abort()
    sdk_cancel?.()
  }
  return { run, pause, cancel: async () => {
    pause()
    return api.cancel()
  } }
}
