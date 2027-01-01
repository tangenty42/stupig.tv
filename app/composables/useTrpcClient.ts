import type { AppRouter } from '@server/trpc/router'
import type { ApplicationError } from '@shared/content/references/reference-error'
import type { inferRouterOutputs } from '@trpc/server'
import { parse_application_error } from '@shared/content/references/reference-error'
import { settings } from '@shared/settings'
import { createTRPCClient, httpBatchLink, httpLink, splitLink, TRPCClientError } from '@trpc/client'
import { http_error_status } from '~/utils/error'

type RouterOutputs = inferRouterOutputs<AppRouter>
interface UploadOutputByPath {
  'profile.uploadAvatar': RouterOutputs['profile']['uploadAvatar']
}

interface TrpcErrorShape {
  message?: string
  data?: {
    httpStatus?: number
    applicationError?: ApplicationError
  }
}

interface TrpcResponse<T> {
  result?: {
    data?: T
  }
  error?: TrpcErrorShape
}

const DEFAULT_API_ERROR_MESSAGE = '《我们仍未知道那天所发生の网络错误の名字》'

const unauthorized_tasks = new WeakMap<object, { login: string, task: Promise<void> }>()
let last_request_at = 0
let presence_started = false
let ping_pending = false

export class TrpcApiError extends Error {
  status?: number
  code?: ApplicationError['code']
  details?: ApplicationError['details']

  constructor(message: string, status?: number, application_error?: ApplicationError, options?: ErrorOptions) {
    super(message, options)
    this.name = 'ApiError'
    this.status = status
    const safe = parse_application_error(application_error)
    this.code = safe?.code
    this.details = safe?.details
  }
}

function stamp_request_activity() {
  if (import.meta.client) {
    last_request_at = Date.now()
  }
}

export function useTrpcClient() {
  const nuxt_app = useNuxtApp()
  const { handle_session_expired, current_login, user } = useAuth()
  const trpc_path = `${settings.app.api.base.replace(/\/$/, '')}/trpc`
  const trpc_url = import.meta.server
    ? new URL(trpc_path, useRequestURL()).toString()
    : trpc_path
  const ssr_cookie = import.meta.server
    ? useRequestEvent()?.node.req.headers.cookie
    : undefined

  function get_headers() {
    if (import.meta.client) {
      return {}
    }

    return {
      'X-Nuxt-SSR': '1',
      ... (ssr_cookie ? { Cookie: ssr_cookie } : {}),
    }
  }

  const transport_options = {
    url: trpc_url,
    headers: get_headers,
    fetch: async (input, init) => {
      stamp_request_activity()
      let release = false
      const policy_lease = String(input).endsWith('/admin.policies.editLease')
      if ((policy_lease || String(input).includes('content.commandDraft')) && typeof init?.body === 'string' && new TextEncoder().encode(init.body).byteLength < 64 * 1024) {
        try {
          const body = JSON.parse(init.body)
          release = policy_lease ? body.release === true : body.kind === 'release'
        }
        catch {}
      }
      return globalThis.fetch(input, {
        ... init,
        credentials: 'include',
        ... (release ? { keepalive: true } : {}),
      })
    },
  } satisfies Parameters<typeof httpBatchLink<AppRouter>>[0]
  const client = createTRPCClient<AppRouter>({
    links: [splitLink({
      // A release must start immediately during pagehide, before timers freeze.
      // Large final snapshots still rely on normal requests and lease expiry.
      // The editor already batches references to the server's per-request limits.
      condition: operation => operation.path === 'admin.policies.editLease' || /^content\.(?:createDraft|listDrafts|getDraft|acquireDraft|commandDraft|draftSyncCredentials|referenceTargets)$/.test(operation.path),
      true: httpLink(transport_options),
      false: httpBatchLink(transport_options),
    })],
  })

  function handle_unauthorized(login: string) {
    const active = unauthorized_tasks.get(nuxt_app)
    if (active?.login === login) {
      return active.task
    }

    const task = Promise.resolve()
      .then(() => login === current_login() ? handle_session_expired() : undefined)
      .finally(() => {
        if (unauthorized_tasks.get(nuxt_app)?.login === login)
          unauthorized_tasks.delete(nuxt_app)
      })
    unauthorized_tasks.set(nuxt_app, { login, task })
    return task
  }

  async function normalize_error(error: unknown, login: string | null): Promise<never> {
    const status = http_error_status(error)
    const missing_server_error = error instanceof TRPCClientError && ! error.shape
    const cause = missing_server_error ? error.cause : error
    if (status === undefined && cause instanceof Error && cause.name === 'AbortError') {
      const cancelled = new Error('用户打断了施法', { cause: error })
      cancelled.name = 'AbortError'
      throw cancelled
    }

    if (status === 401 && login && login === current_login()) {
      await handle_unauthorized(login)
    }

    const transport_failed = status === undefined && (missing_server_error || error instanceof TypeError)
    const message = ! transport_failed && error instanceof Error && error.message ? error.message : DEFAULT_API_ERROR_MESSAGE
    const data = error as { data?: { applicationError?: unknown }, code?: unknown, details?: unknown }
    const application_error = parse_application_error(data?.data?.applicationError ?? { code: data?.code, details: data?.details })
    throw new TrpcApiError(message, status, application_error, { cause: error })
  }

  async function call<T>(request: Promise<T>) {
    const login = current_login()
    try {
      return await request
    }
    catch (error) {
      return normalize_error(error, login)
    }
  }

  async function upload<Path extends keyof UploadOutputByPath>(
    path: Path,
    form: FormData,
    on_progress?: (progress: number, loaded: number, total: number) => void,
    signal?: AbortSignal,
  ) {
    type Output = UploadOutputByPath[Path]

    if (import.meta.server) {
      throw new TrpcApiError('上传仅支持在浏览器中进行')
    }

    stamp_request_activity()
    const login = current_login()

    try {
      return await new Promise<Output>((resolve, reject) => {
        const xhr = new XMLHttpRequest()
        const abort = () => xhr.abort()
        const cleanup = () => signal?.removeEventListener('abort', abort)
        let total = 0

        xhr.open('POST', `${trpc_url}/${path}`)
        xhr.withCredentials = true
        xhr.setRequestHeader('Accept', 'application/json')
        xhr.upload.addEventListener('progress', (event) => {
          if (event.lengthComputable) {
            total = event.total
            on_progress?.(Math.max(1, Math.round(event.loaded / event.total * 95)), event.loaded, event.total)
          }
        })
        xhr.addEventListener('load', () => {
          cleanup()

          let response: TrpcResponse<Output> | null = null
          try {
            response = JSON.parse(xhr.responseText) as TrpcResponse<Output>
          }
          catch {
            reject(new TrpcApiError(DEFAULT_API_ERROR_MESSAGE, xhr.status || undefined))
            return
          }

          if (response.error) {
            reject(new TrpcApiError(
              response.error.message || DEFAULT_API_ERROR_MESSAGE,
              response.error.data?.httpStatus ?? (xhr.status || undefined),
              response.error.data?.applicationError,
            ))
            return
          }

          if (! response.result) {
            reject(new TrpcApiError(DEFAULT_API_ERROR_MESSAGE, xhr.status || undefined))
            return
          }

          on_progress?.(100, total, total)
          resolve(response.result.data as Output)
        })
        xhr.addEventListener('error', () => {
          cleanup()
          reject(new TrpcApiError(DEFAULT_API_ERROR_MESSAGE))
        })
        xhr.addEventListener('abort', () => {
          cleanup()
          reject(new DOMException('上传已取消', 'AbortError'))
        })

        if (signal?.aborted) {
          reject(new DOMException('上传已取消', 'AbortError'))
          return
        }

        signal?.addEventListener('abort', abort, { once: true })
        on_progress?.(0, 0, 0)
        xhr.send(form)
      })
    }
    catch (error) {
      return normalize_error(error, login)
    }
  }

  if (import.meta.client && ! presence_started) {
    presence_started = true
    const scope = effectScope()
    scope.run(() => {
      watch(useReactiveDateNow(), async () => {
        if (ping_pending || document.visibilityState !== 'visible') {
          return
        }
        if (Date.now() - last_request_at < settings.app.online.pingIdleIntervalSeconds * 1000) {
          return
        }

        if (! user.value) {
          return
        }

        ping_pending = true
        last_request_at = Date.now()
        try {
          await client.presence.ping.query()
        }
        catch {
        }
        finally {
          ping_pending = false
        }
      })
    })
  }

  return {
    client,
    call,
    upload,
  }
}
