import type { AuthUser } from '@server/types/auth'
import type { H3Event } from 'h3'
import { ApiError } from '@server/errors/ApiError'
import { INTERNAL_ERROR_MESSAGE } from '@server/errors/public-message'
import { public_procedure, router } from '@server/trpc/init'
import { draft_upgrade_message } from '@shared/content-draft'
import { workspace_issue } from '@shared/content-workspace'
import { getTRPCErrorShape, TRPCError } from '@trpc/server'
import { fetchRequestHandler } from '@trpc/server/adapters/fetch'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const auth_mocks = vi.hoisted(() => ({
  require_auth_user: vi.fn(),
  resolve_operate_target: vi.fn(),
}))

vi.mock('@server/services/auth-guards.service', () => auth_mocks)
vi.mock('@server/services/content/kinds/story/story.service', async import_original => ({
  ... await import_original<typeof import('@server/services/content/kinds/story/story.service')>(),
  list_story_cards: vi.fn(async () => []),
}))
vi.mock('@server/services/profile.service', async import_original => ({
  ... await import_original<typeof import('@server/services/profile.service')>(),
  get_profile: vi.fn(async (viewer: AuthUser) => ({ id: viewer.id, username: viewer.username, is_admin: viewer.is_admin })),
}))
const upload_mocks = vi.hoisted(() => ({ begin_upload_session: vi.fn(), operate_upload_session: vi.fn(), sign_upload_session_part: vi.fn(), list_upload_sessions: vi.fn(), adopt_upload_session: vi.fn() }))
vi.mock('@server/services/content/attachments/uploads/upload-api.service', () => upload_mocks)
const workspace_mocks = vi.hoisted(() => ({ execute_workspace_command: vi.fn(), get_attachment_workspace: vi.fn() }))
const delete_impact_mocks = vi.hoisted(() => ({ get_delete_impact: vi.fn() }))
vi.mock('@server/services/content/references/delete-impact.service', () => delete_impact_mocks)
vi.mock('@server/services/content/attachments/workspace-command.service', () => workspace_mocks)
vi.mock('@server/services/content/attachments/attachment-workspace.service', () => workspace_mocks)
const background_mocks = vi.hoisted(() => ({ get_background_status: vi.fn() }))
vi.mock('@server/services/background/status.service', () => background_mocks)
const draft_sync_mocks = vi.hoisted(() => ({ draft_sync_credentials: vi.fn(), authenticate_draft_sync: vi.fn() }))
vi.mock('@server/services/content/drafts/draft-sync.service', () => draft_sync_mocks)
const audit_mocks = vi.hoisted(() => ({ get_storage_audit_findings: vi.fn() }))
vi.mock('@server/services/storage-audit/service', () => audit_mocks)
// Router contracts supply their own deployment fixture, never local credentials.
vi.mock('../../config/lib/environment.mjs', () => ({ load_environment: () => ({ ... process.env }) }))

for (const [key, value] of Object.entries({
  NODE_ENV: 'production',
  NUXT_OTP_DEBUG: 'false',
  NUXT_CAPTCHA_DEBUG: 'false',
  MYSQL_HOST: '127.0.0.1',
  MYSQL_PORT: '3306',
  MYSQL_USER: 'stupig_tv',
  MYSQL_DATABASE: 'stupig_tv',
  MYSQL_PASSWORD: 'placeholder',
  MQTT_HOST: '127.0.0.1',
  MQTT_TCP_PORT: '1883',
  MQTT_WEB_URL: 'ws://localhost:8083/mqtt',
  OSS_PUBLIC_ACCESS_KEY_ID: 'public-id',
  OSS_PUBLIC_ACCESS_KEY_SECRET: 'public-secret',
  OSS_PRIVATE_ACCESS_KEY_ID: 'private-id',
  OSS_PRIVATE_ACCESS_KEY_SECRET: 'private-secret',
  ALIYUN_DYPNS_ACCESS_KEY_ID: 'placeholder',
  ALIYUN_DYPNS_ACCESS_KEY_SECRET: 'placeholder',
  TURNSTILE_SITE_KEY: 'test-site',
  TURNSTILE_SECRET_KEY: 'placeholder',
  ALIYUN_OSS_ACCESS_KEY_ID: 'placeholder',
  ALIYUN_OSS_ACCESS_KEY_SECRET: 'placeholder',
  JWT_SECRET: 'x'.repeat(40),
  ACTION_SUBJECT_SECRET: 'k'.repeat(40), IDENTITY_SECRET: 'i'.repeat(40),
})) {
  vi.stubEnv(key, value)
}

const { app_router } = await import('@server/trpc/router')
vi.unstubAllEnvs()

const auth_user: AuthUser = {
  id: 7,
  session_id: 11,
  username: 'tester',
  phone: '13800138000',
  avatar_file: null,
  is_verified: true,
  is_admin: true,
}

function create_event() {
  return {
    context: { device_id: 'test-device' },
  } as unknown as H3Event
}

describe('tRPC router contracts', () => {
  it('omits database details and the stack from non-development HTTP responses', async () => {
    auth_mocks.require_auth_user.mockRejectedValueOnce(new Error('Unknown column body_revision'))
    const response = await fetchRequestHandler({
      endpoint: '/api/trpc',
      req: new Request('http://localhost/api/trpc/content.draftSyncCredentials'),
      router: app_router,
      createContext: () => ({ event: create_event() }),
    })
    expect(response.status).toBe(500)
    const body = await response.text()
    const { error } = JSON.parse(body)
    expect(error.message).toBe(INTERNAL_ERROR_MESSAGE)
    expect(error.data).not.toHaveProperty('stack')
    expect(body).not.toContain('body_revision')
  })

  it.each([
    'content.commandDraft', 'admin.policies.editLease', 'admin.policies.saveDraft',
    'admin.policies.discardDraft', 'admin.policies.preview', 'admin.policies.publish',
  ])('prompts an outdated %s client to refresh without echoing the source', async (operation) => {
    auth_mocks.require_auth_user.mockResolvedValueOnce(auth_user)
    const response = await fetchRequestHandler({
      endpoint: '/api/trpc',
      req: new Request(`http://localhost/api/trpc/${operation}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(operation === 'content.commandDraft'
          ? {
              id: 'a'.repeat(32), lease: { page_id: 'b'.repeat(32), token: 'c'.repeat(64), epoch: 1 },
              seq: 1, kind: 'sync', source_format: 'stml-id', markdown: 'private draft text',
            }
          : {
              key: 'terms', source_format: operation === 'admin.policies.saveDraft' ? 'stml-id' : undefined,
              page_id: crypto.randomUUID(), token: crypto.randomUUID(), source: 'private draft text',
            }),
      }),
      router: app_router,
      createContext: () => ({ event: create_event() }),
    })
    expect(response.status).toBe(400)
    const body = await response.text()
    expect(JSON.parse(body).error.message).toBe(draft_upgrade_message)
    expect(body).not.toContain('private draft text')
  })

  it('returns an actual HTTP 503 response for service-unavailable API errors', async () => {
    const error_router = router({ fail: public_procedure.query(() => {
      throw new ApiError(503, 'temporarily unavailable')
    }) })
    const response = await fetchRequestHandler({ endpoint: '/api/trpc', req: new Request('http://localhost/api/trpc/fail'), router: error_router, createContext: () => ({ event: create_event() }) })
    expect(response.status).toBe(503)
    expect((await response.json()).error.data.httpStatus).toBe(503)
  })
  it('rejects the retired Bilibili metadata endpoint', async () => {
    const caller = app_router.createCaller({ event: create_event() })
    const content = caller.content as unknown as { getBilibiliVideoCards: (input: { hrefs: string[] }) => Promise<unknown> }
    await expect(content.getBilibiliVideoCards({ hrefs: ['https://www.bilibili.com/video/BV1Pvnd6JEVD'] })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('issues draft sync credentials only to an authenticated caller', async () => {
    const caller = app_router.createCaller({ event: create_event() })
    auth_mocks.require_auth_user.mockRejectedValueOnce(new ApiError(401, '请先登录'))
    await expect(caller.content.draftSyncCredentials()).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
    expect(draft_sync_mocks.draft_sync_credentials).not.toHaveBeenCalled()
    auth_mocks.require_auth_user.mockResolvedValueOnce(auth_user)
    draft_sync_mocks.draft_sync_credentials.mockResolvedValueOnce({ username: 'draft-v1', password: 'signed', expires_at: 1 })
    expect(await caller.content.draftSyncCredentials()).toEqual({ username: 'draft-v1', password: 'signed', expires_at: 1 })
    expect(draft_sync_mocks.draft_sync_credentials).toHaveBeenCalledWith(auth_user)
  })

  it('waits for commit and the current viewer workspace before acknowledging a command, including receipt replay', async () => {
    const caller = app_router.createCaller({ event: create_event() })
    const command = { request_id: crypto.randomUUID(), scope_id: 24, operation: 'rename' as const, target: { id: 3, version: 'v1' }, name: 'next.txt' }
    const report = { succeeded: ['next.txt'], skipped: [], renamed: [] }
    const snapshot = { nodes: [], attachments: [], folders: [], namespace_revision: 2, viewer_key: '7:true' }
    let commit!: (value: typeof report) => void
    let read!: (value: typeof snapshot) => void
    workspace_mocks.execute_workspace_command.mockImplementationOnce(() => new Promise((resolve) => {
      commit = resolve
    }))
      .mockResolvedValue(report)
    workspace_mocks.get_attachment_workspace.mockImplementationOnce(() => new Promise((resolve) => {
      read = resolve
    }))
      .mockResolvedValue({ ... snapshot, namespace_revision: 3 })
    let acknowledged = false
    const pending = caller.content.executeWorkspaceCommand(command).then((result) => {
      acknowledged = true
      return result
    })
    await vi.waitFor(() => expect(workspace_mocks.execute_workspace_command).toHaveBeenCalledOnce())
    expect(workspace_mocks.get_attachment_workspace).not.toHaveBeenCalled()
    commit(report)
    await vi.waitFor(() => expect(workspace_mocks.get_attachment_workspace).toHaveBeenCalledWith(24, auth_user))
    expect(acknowledged).toBe(false)
    read(snapshot)
    expect(await pending).toEqual({ ... report, workspace: snapshot })
    // Replaying the same receipt reads a fresh projection rather than replaying URLs.
    expect(await caller.content.executeWorkspaceCommand(command)).toEqual({ ... report, workspace: { ... snapshot, namespace_revision: 3 } })
    expect(workspace_mocks.execute_workspace_command.mock.calls[1]![0]).toBe(7)
    expect(workspace_mocks.execute_workspace_command.mock.calls[1]![1].request_id).toBe(command.request_id)
  })

  it('does not acknowledge success when the committed workspace cannot be read', async () => {
    const caller = app_router.createCaller({ event: create_event() })
    workspace_mocks.execute_workspace_command.mockResolvedValue({ succeeded: [], skipped: [], renamed: [] })
    workspace_mocks.get_attachment_workspace.mockRejectedValueOnce(new Error('read unavailable'))
    await expect(caller.content.executeWorkspaceCommand({ request_id: crypto.randomUUID(), scope_id: 24, operation: 'create_folder', parent_id: 1, name: 'docs' })).rejects.toThrow('read unavailable')
  })

  it('requires console read permission for paginated object-key findings', async () => {
    const caller = app_router.createCaller({ event: create_event() })
    auth_mocks.require_auth_user.mockRejectedValue(new ApiError(401, '未登录'))
    await expect(caller.admin.getStorageAuditFindings({})).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
    auth_mocks.require_auth_user.mockResolvedValue({ ... auth_user, is_admin: false, permissions: [] })
    await expect(caller.admin.getStorageAuditFindings({})).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(audit_mocks.get_storage_audit_findings).not.toHaveBeenCalled()
    const findings = { rows: [{ id: 3, object_key: 'uploads/test.png', kind: 'missing_object' }], total: 1, page: 1 }
    audit_mocks.get_storage_audit_findings.mockResolvedValue(findings)
    auth_mocks.require_auth_user.mockResolvedValue({ ... auth_user, is_admin: false, permissions: [{ field: 'admin_access', level: 'readonly' }] })
    const query = { page: 2, page_size: 154800, kinds: ['missing_object', 'size_mismatch'] }
    expect(await caller.admin.getStorageAuditFindings(query)).toEqual(findings)
    expect(audit_mocks.get_storage_audit_findings).toHaveBeenCalledWith(query)
    await expect(caller.admin.getStorageAuditFindings({ page_size: 154801 })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    await expect(caller.admin.getStorageAuditFindings({ page: 0 })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    await expect(caller.admin.getStorageAuditFindings({ kinds: [''] })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    auth_mocks.require_auth_user.mockResolvedValue(auth_user)
    expect(await caller.admin.getStorageAuditFindings({})).toEqual(findings)
    expect(audit_mocks.get_storage_audit_findings).toHaveBeenLastCalledWith({ page: 1, page_size: 10 })
  })
  it('allows background status only with admin read permission', async () => {
    const caller = app_router.createCaller({ event: create_event() })
    auth_mocks.require_auth_user.mockResolvedValue({ ... auth_user, is_admin: false })
    await expect(caller.admin.getBackgroundStatus()).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(background_mocks.get_background_status).not.toHaveBeenCalled()
    auth_mocks.require_auth_user.mockRejectedValue(new ApiError(401, '未登录'))
    await expect(caller.admin.getBackgroundStatus()).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
    auth_mocks.require_auth_user.mockResolvedValue(auth_user)
    background_mocks.get_background_status.mockResolvedValue({ mode: 'app', process: null, database: {} })
    expect(await caller.admin.getBackgroundStatus()).toEqual({ mode: 'app', process: null, database: {} })
  })
  beforeEach(() => {
    vi.clearAllMocks()
    auth_mocks.require_auth_user.mockResolvedValue(auth_user)
  })
  it('binds upload discovery and publication to the current authenticated actor', async () => {
    const caller = app_router.createCaller({ event: create_event() })
    await caller.content.listUploadSessions({ id: 24 })
    await caller.content.adoptUploadSession({ session_id: 'a'.repeat(32) })
    expect(upload_mocks.list_upload_sessions).toHaveBeenCalledWith(24, 7)
    expect(upload_mocks.adopt_upload_session).toHaveBeenCalledWith('a'.repeat(32), 7)
  })

  it('binds upload operations to the authenticated actor and rejects identity injection', async () => {
    const caller = app_router.createCaller({ event: create_event() })
    const session_id = 'a'.repeat(32)
    upload_mocks.operate_upload_session.mockResolvedValue({ id: session_id })
    await caller.content.resumeUploadSession({ session_id })
    expect(upload_mocks.operate_upload_session).toHaveBeenCalledWith('resume', session_id, 7)
    const forged = { session_id, actor_id: 99 }
    await expect(caller.content.resumeUploadSession(forged)).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    expect(upload_mocks.operate_upload_session).toHaveBeenCalledOnce()
  })
  it('exposes a read-only session query separately from resume mutations', async () => {
    const caller = app_router.createCaller({ event: create_event() })
    const session_id = 'a'.repeat(32)
    await caller.content.getUploadSession({ session_id })
    expect(upload_mocks.operate_upload_session).toHaveBeenCalledWith('get', session_id, 7)
  })

  it('rejects upload grants without content management permission', async () => {
    auth_mocks.require_auth_user.mockResolvedValue({ ... auth_user, is_admin: false, permissions: [] })
    const caller = app_router.createCaller({ event: create_event() })
    await expect(caller.content.signUploadSessionPart({ session_id: 'a'.repeat(32), part: 1, md5: '1B2M2Y8AsgTpgAmY7PhCfg==' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(upload_mocks.sign_upload_session_part).not.toHaveBeenCalled()
  })

  it('authorizes delete impact previews and derives private visibility from the actor', async () => {
    const caller = app_router.createCaller({ event: create_event() })
    auth_mocks.require_auth_user.mockResolvedValue({ ... auth_user, is_admin: false, permissions: [] })
    await expect(caller.content.getDeleteImpact({ kind: 'story', id: 3 })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(delete_impact_mocks.get_delete_impact).not.toHaveBeenCalled()
    auth_mocks.require_auth_user.mockResolvedValue({ ... auth_user, is_admin: false, permissions: [{ field: 'story_access', level: 'private_read' }] })
    await expect(caller.content.getDeleteImpact({ kind: 'story', id: 3 })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    auth_mocks.require_auth_user.mockResolvedValue({ ... auth_user, is_admin: false, permissions: [{ field: 'story_access', level: 'full' }] })
    delete_impact_mocks.get_delete_impact.mockResolvedValue({ targets: [], sources: [] })
    await caller.content.getDeleteImpact({ kind: 'story', id: 3 })
    expect(delete_impact_mocks.get_delete_impact).toHaveBeenCalledWith({ kind: 'story', id: 3 }, true, false, true)
    await expect(caller.content.getDeleteImpact({ kind: 'attachment', id: 3, targets: [] })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  })

  it('serves public procedures without authentication', async () => {
    const caller = app_router.createCaller({ event: create_event() })

    await expect(caller.content.listStories()).resolves.toEqual([])
    expect(auth_mocks.require_auth_user).not.toHaveBeenCalled()
  })

  it('passes the original H3 event through protected procedure context', async () => {
    const event = create_event()
    const caller = app_router.createCaller({ event })

    await expect(caller.profile.getMe()).resolves.toEqual({
      id: auth_user.id,
      username: auth_user.username,
      is_admin: true,
    })
    expect(auth_mocks.require_auth_user).toHaveBeenCalledWith(event)
  })

  it('maps existing API authorization errors to tRPC status codes', async () => {
    auth_mocks.require_auth_user.mockRejectedValue(new ApiError(401, '请先登录'))
    const caller = app_router.createCaller({ event: create_event() })

    await expect(caller.profile.getMe()).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      message: '请先登录',
    })
  })

  it('treats only an authentication failure as an anonymous viewer, and surfaces other auth errors', async () => {
    const caller = app_router.createCaller({ event: create_event() })
    const snapshot = { nodes: [], attachments: [], folders: [], namespace_revision: 1, viewer_key: 'anonymous' }
    workspace_mocks.get_attachment_workspace.mockResolvedValue(snapshot)
    auth_mocks.require_auth_user.mockRejectedValueOnce(new ApiError(401, '请先登录'))
    expect(await caller.content.getAttachmentWorkspace({ id: 24 })).toEqual(snapshot)
    expect(workspace_mocks.get_attachment_workspace).toHaveBeenLastCalledWith(24, null)
    auth_mocks.require_auth_user.mockResolvedValueOnce(auth_user)
    await caller.content.getAttachmentWorkspace({ id: 24 })
    expect(workspace_mocks.get_attachment_workspace).toHaveBeenLastCalledWith(24, auth_user)
    workspace_mocks.get_attachment_workspace.mockClear()
    auth_mocks.require_auth_user.mockRejectedValueOnce(new Error('session lookup failed'))
    await expect(caller.content.getAttachmentWorkspace({ id: 24 })).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' })
    expect(workspace_mocks.get_attachment_workspace).not.toHaveBeenCalled()
    auth_mocks.require_auth_user.mockRejectedValueOnce(new Error('session lookup failed'))
    await expect(caller.presence.ping()).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' })
    auth_mocks.require_auth_user.mockRejectedValueOnce(new ApiError(401, '请先登录'))
    expect(await caller.presence.ping()).toEqual({ online: false })
  })

  it('rejects invalid Zod inputs before invoking a service', async () => {
    const caller = app_router.createCaller({ event: create_event() })

    await expect(caller.content.getStoryBody({ id: 0 })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    })
  })

  it('serializes only validated application error metadata from ApiError', () => {
    const shape = (cause: Error) => getTRPCErrorShape({
      config: app_router._def._config,
      error: new TRPCError({ code: 'BAD_REQUEST', message: 'error', cause }),
      type: 'mutation', path: 'content.commandDraft', input: undefined, ctx: { event: create_event() },
    })
    const public_data = { code: 'BATCH_REJECTED' as const, details: { items: [workspace_issue('a.txt', 'name_conflict', 'NAME_CONFLICT', '同名文件已存在')], valid_count: 0 } }
    expect(shape(new ApiError(409, '整批未执行', public_data)).data.applicationError).toEqual(public_data)
    expect(shape(new ApiError(409, '上传会话已过期', { code: 'UPLOAD_SESSION_EXPIRED' })).data.applicationError).toEqual({ code: 'UPLOAD_SESSION_EXPIRED' })
    // A lookalike internal error cannot smuggle its SQL/metadata through the formatter.
    expect(shape(Object.assign(new Error('internal'), { public_data })).data.applicationError).toBeUndefined()
    const unsafe = Object.assign(new ApiError(400, 'expected'), { public_data: { ... public_data, details: { ... public_data.details, sql: 'private SQL' } } })
    expect(shape(unsafe).data.applicationError).toBeUndefined()
  })

  it('only returns a validated STML offset to the policy editor', () => {
    const diagnostic = { code: 'STML_DIAGNOSTIC' as const, details: { from: 17 } }
    const format = (path: string, cause: Error) => getTRPCErrorShape({
      config: app_router._def._config,
      error: new TRPCError({ code: 'BAD_REQUEST', message: 'error', cause }),
      type: 'mutation', path, input: undefined, ctx: { event: create_event() },
    })
    const rejected = new ApiError(400, '引用失效', diagnostic)
    for (const path of ['admin.policies.preview', 'admin.policies.publish']) {
      const output = format(path, rejected)
      expect(output.data.applicationError).toEqual(diagnostic)
      expect(output.data.stack).toBeUndefined()
      const unexpected = Object.assign(new ApiError(400, '无效'), { public_data: { ... diagnostic, details: { from: 1, sql: 'private SQL' } } })
      expect(format(path, unexpected).data.applicationError).toBeUndefined()
      expect(format(path, new ApiError(400, '无效', { code: 'ADMIN_TARGET_REJECTED' })).data.applicationError).toBeUndefined()
      expect(format(path, Object.assign(new Error('private SQL'), { public_data: diagnostic })).message).toBe(INTERNAL_ERROR_MESSAGE)
    }
    for (const path of ['policies.decide', 'admin.policies.list', 'admin.actions.detail'])
      expect(format(path, rejected).data.applicationError).toBeUndefined()
  })

  it.each([
    [400, 'BAD_REQUEST'],
    [401, 'UNAUTHORIZED'],
    [403, 'FORBIDDEN'],
    [404, 'NOT_FOUND'],
    [409, 'CONFLICT'],
    [413, 'PAYLOAD_TOO_LARGE'],
    [415, 'UNSUPPORTED_MEDIA_TYPE'],
    [429, 'TOO_MANY_REQUESTS'],
    [502, 'BAD_GATEWAY'],
    [503, 'SERVICE_UNAVAILABLE'],
  ] as const)('maps ApiError status %i to %s', async (status, code) => {
    const error_router = router({
      fail: public_procedure.query(() => {
        throw new ApiError(status, 'expected error')
      }),
    })

    await expect(error_router.createCaller({ event: create_event() }).fail()).rejects.toMatchObject({
      code,
      message: 'expected error',
    })
  })

  it.each([
    'content.getTitleReferenceVersion',
    'policies.history',
    'admin.policies.diff',
    'admin.policies.restoreDraft',
  ])('returns HTTP 404 for the retired route %s', async (path) => {
    const response = await fetchRequestHandler({
      endpoint: '/api/trpc',
      req: new Request(`http://localhost/api/trpc/${path}`),
      router: app_router,
      createContext: () => ({ event: create_event() }),
    })
    expect(response.status).toBe(404)
    expect((await response.json()).error.data.code).toBe('NOT_FOUND')
  })
})
