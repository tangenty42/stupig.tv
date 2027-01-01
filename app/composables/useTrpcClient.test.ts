import { draft_source_format, new_draft_identity } from '@shared/content-draft'
import { workspace_issue } from '@shared/content-workspace'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, effectScope, readonly, ref, watch } from 'vue'
import { error_message } from '~/utils/error'
import { useApi } from './useApi'
import { useAuth } from './useAuth'
import { useDataSync } from './useDataSync'
import { TrpcApiError, useTrpcClient } from './useTrpcClient'

const mocks = { logout: vi.fn(), response: {} as unknown }

class FakeXHR {
  status = 400
  responseText = ''
  upload = { addEventListener: vi.fn() }
  withCredentials = false
  listeners = new Map<string, () => void>()
  open() {}
  setRequestHeader() {}
  addEventListener(name: string, listener: () => void) { this.listeners.set(name, listener) }
  send() {
    this.responseText = JSON.stringify(mocks.response)
    this.listeners.get('load')?.()
  }

  abort() { this.listeners.get('abort')?.() }
}

const user = ref<{ id: number } | null>(null)
let login_generation: number
let active_app: object
let active_logout: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.clearAllMocks()
  user.value = { id: 7 }
  login_generation = 0
  active_app = {}
  active_logout = mocks.logout
  vi.stubGlobal('useNuxtApp', () => active_app)
  vi.stubGlobal('useAuth', () => ({
    handle_session_expired: active_logout,
    user,
    current_login: () => user.value ? `${user.value.id}:${login_generation}` : null,
  }))
  vi.stubGlobal('effectScope', effectScope)
  vi.stubGlobal('watch', watch)
  vi.stubGlobal('useReactiveDateNow', () => ref(0))
  vi.stubGlobal('XMLHttpRequest', FakeXHR)
})
afterEach(() => vi.unstubAllGlobals())

describe('tRPC application error transport', () => {
  const unauthorized = () => Promise.reject(Object.assign(new Error('expired'), { status: 401 }))

  it.each([null, 7, 9])('ignores a late 401 from a previous identity (%s), including a new login to the same account', async (id) => {
    user.value = id === null ? null : { id }
    const client = useTrpcClient()
    const outcome = client.call(unauthorized())
    login_generation ++
    user.value = { id: 7 }
    await expect(outcome).rejects.toMatchObject({ status: 401 })
    expect(mocks.logout).not.toHaveBeenCalled()
  })

  it('ignores a late 401 after a second login even when the displayed account is unchanged', async () => {
    const client = useTrpcClient()
    const outcome = client.call(unauthorized())
    login_generation ++
    await expect(outcome).rejects.toMatchObject({ status: 401 })
    expect(mocks.logout).not.toHaveBeenCalled()
  })

  it('still expires the same login after a profile refresh', async () => {
    const outcome = useTrpcClient().call(unauthorized())
    user.value = { id: 7 }
    await expect(outcome).rejects.toMatchObject({ status: 401 })
    expect(mocks.logout).toHaveBeenCalledOnce()
  })

  it.each(['query', 'upload'])('ignores a late %s failure from an unmounted component after another component logs in', async (path) => {
    const account = { id: 7, username: 'reader', phone: '13800000000', avatar_file: null, avatar_version: null, is_verified: false, is_admin: false }
    const reload = vi.fn()
    active_app = { vueApp: { onUnmount: vi.fn() } }
    vi.stubGlobal('useAuth', useAuth)
    vi.stubGlobal('useDataSync', useDataSync)
    vi.stubGlobal('useRuntimeConfig', () => ({ public: { mqtt: { web: { wsUrl: 'ws://broker/' } } } }))
    vi.stubGlobal('useCookie', () => ref({ ... account }))
    vi.stubGlobal('useMyToast', () => ({ dead: vi.fn() }))
    vi.stubGlobal('reloadNuxtApp', reload)
    vi.stubGlobal('BroadcastChannel', undefined)
    vi.stubGlobal('ref', ref)
    vi.stubGlobal('computed', computed)
    vi.stubGlobal('readonly', readonly)
    mocks.response = { error: { message: 'expired', data: { httpStatus: 401 } } }
    const page = effectScope()
    const outcome = page.run(() => {
      const client = useTrpcClient()
      return path === 'upload' ? client.upload('profile.uploadAvatar', new FormData()) : client.call(unauthorized())
    })!
    page.stop()
    const current = useAuth()
    current.apply_auth({ user: account })
    await expect(outcome).rejects.toMatchObject({ status: 401 })
    expect(current.user.value?.id).toBe(7)
    expect(reload).not.toHaveBeenCalled()
  })

  it('isolates concurrent 401 handling between Nuxt application instances', async () => {
    let finish_first!: () => void
    const first_logout = vi.fn(() => new Promise<void>(resolve => finish_first = resolve))
    const second_logout = vi.fn(async () => {})

    active_app = {}
    active_logout = first_logout
    const first_client = useTrpcClient()
    active_app = {}
    active_logout = second_logout
    const second_client = useTrpcClient()

    const first = first_client.call(unauthorized()).catch(error => error)
    await Promise.resolve()
    const second = second_client.call(unauthorized()).catch(error => error)
    await Promise.resolve()
    await Promise.resolve()

    expect(first_logout).toHaveBeenCalledOnce()
    expect(second_logout).toHaveBeenCalledOnce()
    finish_first()
    await Promise.all([first, second])
  })

  it('coalesces concurrent 401 handling within one Nuxt application instance', async () => {
    let finish_logout!: () => void
    mocks.logout.mockImplementationOnce(() => new Promise<void>(resolve => finish_logout = resolve))
    const first_client = useTrpcClient()
    const second_client = useTrpcClient()
    const first = first_client.call(unauthorized()).catch(error => error)
    const second = second_client.call(unauthorized()).catch(error => error)
    await Promise.resolve()
    await Promise.resolve()
    expect(mocks.logout).toHaveBeenCalledOnce()
    finish_logout()
    await Promise.all([first, second])
  })

  it('handles another 401 after the previous application-scoped task completes', async () => {
    const client = useTrpcClient()
    await expect(client.call(unauthorized())).rejects.toMatchObject({ status: 401 })
    await expect(client.call(unauthorized())).rejects.toMatchObject({ status: 401 })
    expect(mocks.logout).toHaveBeenCalledTimes(2)
  })

  it('handles a new login independently while the previous expiration is finishing', async () => {
    let finish!: () => void
    mocks.logout.mockImplementationOnce(() => new Promise<void>(resolve => finish = resolve))
    const client = useTrpcClient()
    const first = client.call(unauthorized()).catch(error => error)
    await Promise.resolve()
    await Promise.resolve()
    login_generation ++
    const second = client.call(unauthorized()).catch(error => error)
    await Promise.resolve()
    await Promise.resolve()
    finish()
    await Promise.all([first, second])
    expect(mocks.logout).toHaveBeenCalledTimes(2)
  })

  it('starts a small pagehide release as keepalive, while ordinary mutations remain normal requests', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ result: { data: null } }))
    vi.stubGlobal('fetch', fetch)
    const { client, call } = useTrpcClient()
    const command = {
      id: 'a'.repeat(32),
      lease: { page_id: 'b'.repeat(32), token: 'c'.repeat(64), epoch: 1 },
      seq: 1,
      source_format: draft_source_format,
      source: '未保存正文',
    } as const
    await call(client.content.commandDraft.mutate({ ... command, kind: 'release' }))
    expect(fetch).toHaveBeenLastCalledWith('/api/trpc/content.commandDraft', expect.objectContaining({ keepalive: true, credentials: 'include' }))
    await call(client.content.commandDraft.mutate({ ... command, kind: 'sync' }))
    expect(fetch.mock.calls.at(- 1)?.[1]).not.toHaveProperty('keepalive')
    const policy = { key: 'terms', source_format: draft_source_format, ... new_draft_identity() } as const
    await call(client.admin.policies.editLease.mutate({ ... policy, release: true }))
    expect(fetch).toHaveBeenLastCalledWith('/api/trpc/admin.policies.editLease', expect.objectContaining({ keepalive: true, credentials: 'include' }))
    await call(client.admin.policies.editLease.mutate({ ... policy, release: false }))
    expect(fetch.mock.calls.at(- 1)?.[1]).not.toHaveProperty('keepalive')
  })

  it('shows the existing network fallback when a browser read fails before receiving a response', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>().mockRejectedValueOnce(new TypeError('Failed to fetch')))
    const { client, call } = useTrpcClient()
    const error = await call(client.content.listStories.query()).catch(error => error)
    expect(error).toBeInstanceOf(TrpcApiError)
    expect(error.status).toBeUndefined()
    expect(error_message(error)).toBe('《我们仍未知道那天所发生の网络错误の名字》')
  })

  it('sends each editor lookup in a separate POST body and keeps unrelated queries batched', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async (url) => {
      const result = { result: { data: { ids: [], names: [] } } }
      const paths = String(url).split('?')[0]!.split(',')
      return Response.json(String(url).includes('batch=1') ? paths.map(() => result) : result)
    })
    vi.stubGlobal('fetch', fetch)
    vi.stubGlobal('useTrpcClient', useTrpcClient)
    const { content } = useApi()
    const ids = Array.from({ length: 256 }, (_, i) => ({ scheme: 'story' as const, id: String(1000 + i) }))
    const names = Array.from({ length: 128 }, (_, i) => ({ scheme: 'att' as const, name: `目录/${'文'.repeat(75)}${i}.pdf` }))
    const request = { scope: '7', kind: 'story' as const, ids, names }
    await Promise.all([content.reference_targets(request), content.reference_targets({ ... request, names: [] }), content.list_stories()])
    expect(fetch).toHaveBeenCalledTimes(3)
    const lookups = fetch.mock.calls.filter(([url]) => url === '/api/trpc/content.referenceTargets')
    expect(lookups.map(([, init]) => init?.method)).toEqual(['POST', 'POST'])
    expect(lookups.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([request, { ... request, names: [] }])
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/content.listStories?batch=1'), expect.objectContaining({ method: 'GET' }))
  })

  it('keeps an intentionally aborted read out of the error toast', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>().mockRejectedValueOnce(new DOMException('The operation was aborted.', 'AbortError')))
    const { client, call } = useTrpcClient()
    const error = await call(client.content.listStories.query()).catch(error => error)
    expect(error_message(error)).toBe('')
  })

  it('preserves the server message and HTTP status for a rejected read', async () => {
    const message = '档案发生变化，请刷新'
    vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json([{
      error: { message, code: - 32009, data: { code: 'CONFLICT', httpStatus: 409 } },
    }], { status: 409 })))
    const { client, call } = useTrpcClient()
    const error = await call(client.content.listStories.query()).catch(error => error)
    expect(error).toMatchObject({ message, status: 409 })
    expect(error_message(error)).toBe(message)
  })

  const applicationError = { code: 'BATCH_REJECTED' as const, details: { items: [workspace_issue('a.txt', 'name_conflict', 'NAME_CONFLICT', '同名文件已存在')], valid_count: 0 } }
  it('keeps typed details through ordinary API error normalization', async () => {
    const error = Object.assign(new Error('整批未执行'), { data: { httpStatus: 400, applicationError } })
    await expect(useTrpcClient().call(Promise.reject(error))).rejects.toMatchObject({ status: 400, ... applicationError })
  })
  it.each(['REF_HISTORY_UNAVAILABLE'] as const)('preserves %s through API error normalization', async (code) => {
    const error = Object.assign(new Error('引用需要处理'), { data: { httpStatus: 409, applicationError: { code } } })
    await expect(useTrpcClient().call(Promise.reject(error))).rejects.toMatchObject({ status: 409, code })
  })
  it('preserves the reference review token through API error normalization', async () => {
    const details = { review_token: 'a'.repeat(64) }
    const error = Object.assign(new Error('引用需要处理'), { data: { httpStatus: 409, applicationError: { code: 'REF_HISTORY_UNAVAILABLE', details } } })
    await expect(useTrpcClient().call(Promise.reject(error))).rejects.toMatchObject({ status: 409, code: 'REF_HISTORY_UNAVAILABLE', details })
  })
  it('keeps the same typed details through the XHR path and its second normalization', async () => {
    mocks.response = { error: { message: '整批未执行', data: { httpStatus: 400, applicationError } } }
    await expect(useTrpcClient().upload('profile.uploadAvatar', new FormData())).rejects.toMatchObject({ status: 400, ... applicationError })
  })
  it('rejects unknown or unsafe error detail shapes', () => {
    const error = new TrpcApiError('expected', 400, Object.assign({}, applicationError, { details: { ... applicationError.details, sql: 'private' } }))
    expect(error.code).toBeUndefined()
    expect(error.details).toBeUndefined()
  })
})
