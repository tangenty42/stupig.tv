import type { H3Event } from 'h3'
import { draft_source_format } from '@shared/content-draft'
import { beforeEach, expect, it, vi } from 'vitest'

const mock = vi.hoisted(() => ({ user: vi.fn(), execute: vi.fn(), connection: vi.fn(), audit: vi.fn() }))
vi.mock('@config/loader', () => ({ runtime_config: () => ({ app: { auth: { jwt: { secret: 'draft-test-secret' } } } }) }))
vi.mock('@server/services/auth-guards.service', () => ({ require_auth_user: mock.user }))
vi.mock('@server/lib/db', () => ({ db: { execute: mock.execute, getConnection: mock.connection } }))
vi.mock('@server/lib/sync', () => ({ publish_refresh: vi.fn(), sync_resource: vi.fn() }))
vi.mock('@server/services/actions.service', () => ({ execute_action: mock.audit }))
const { manage_policy_router, policy_router } = await import('./policies')
const ctx = { event: {} as H3Event }
const admin = manage_policy_router.createCaller(ctx)
const account = policy_router.createCaller(ctx)
const key = 'terms'
const submission_id = '00000000-0000-4000-8000-000000000001'
const source = '---\ntitle: 协议\n---\n<p>测试</p>'
const identity = { page_id: 'a'.repeat(32), token: 'b'.repeat(64) }
const editor = { source_format: draft_source_format, lease: { ... identity, epoch: 1 } } as const
const draft = { ... editor, key, revision: 0, base_id: null, source }
beforeEach(() => {
  vi.resetAllMocks()
  mock.user.mockResolvedValue({ id: 7, is_admin: false, permissions: [{ field: 'admin_access', level: 'readonly' }] })
})

it('denies every publishing operation to console readers before access or audit', async () => {
  const attempts = [
    admin.list({ page: 1 }),
    admin.item({ key }),
    admin.versions({ key }),
    admin.overview({ key }),
    admin.authoredSource({ key, id: '1' }),
    admin.getVersion({ key, version: 1 }),
    admin.stats({ key }),
    admin.editLease({ key, ... identity, source_format: draft_source_format }),
    admin.saveDraft(draft),
    admin.discardDraft({ ... editor, key, revision: 1, draft_id: '1', base_id: null }),
    admin.preview(draft),
    admin.publish({ ... editor, key, revision: 1, base_id: null, publication_hash: 'a'.repeat(64), submission_id, mode: 'renew', effective_at: null, reason: '更新' }),
    admin.cancelSchedule({ key, id: '1' }),
  ]
  await Promise.all(attempts.map(result => expect(result).rejects.toMatchObject({ code: 'FORBIDDEN' })))
  expect(mock.execute).not.toHaveBeenCalled()
  expect(mock.connection).not.toHaveBeenCalled()
  expect(mock.audit).not.toHaveBeenCalled()
})

it('grants the directory to a policy manager without console or story access', async () => {
  mock.user.mockResolvedValue({ id: 7, is_admin: false, permissions: [{ field: 'policy_access', level: 'full' }] })
  mock.execute.mockResolvedValueOnce([[{ total: 0 }]])
  await expect(admin.list({ page: 1 })).resolves.toEqual({
    pagination: { page: 1, page_size: 20, total: 0 }, items: [], channel: expect.stringMatching(/^content_drafts:legal\/v1\.[\w-]{22}$/),
  })
})

it('counts and pages the same filtered directory and clamps a stale page to the last page', async () => {
  mock.user.mockResolvedValue({ id: 7, is_admin: true, permissions: [] })
  mock.execute.mockResolvedValueOnce([[{ total: '41' }]]).mockResolvedValueOnce([[{ policy_key: 'last', kind: 'notice' }]])
  const result = await admin.list({ page: 4, keyword: 'last', kind: 'notice', status: 'draft' })
  expect(result.channel).toMatch(/^content_drafts:legal\/v1\.[\w-]{22}$/)
  expect(result.pagination).toEqual({ page: 3, page_size: 20, total: 41 })
  expect(result.items.map(item => item.key)).toEqual(['last'])
  expect(mock.execute.mock.calls.map(([, params]) => params)).toEqual([['notice', 'last'], ['notice', 'last', '20', '40']])
  for (const [sql] of mock.execute.mock.calls)
    expect(sql).toContain('d.id IS NOT NULL')
})

it('returns only effective version metadata in the public index', async () => {
  const visible = { title: '用户协议', description: '简介', version: 2, effective_at: '2026-12-01T00:00:00Z' }
  const entry = { ... visible, key, kind: 'agreement' }
  const row = { ... entry, summary: '询问摘要', source: 'secret', confirmation_epoch: 4, restored_id: '3' }
  mock.execute.mockResolvedValue([[row]])
  await expect(account.listPublic()).resolves.toEqual([entry])
  await expect(account.versions({ key })).resolves.toEqual([visible])
  for (const [sql] of mock.execute.mock.calls) {
    expect(sql).toContain('cancelled_at IS NULL')
    expect(sql).not.toMatch(/policy_version_settings|\.source\b|\.summary\b/)
  }
  expect(mock.user).not.toHaveBeenCalled()
})

it('keeps item creation, deletion and retired draft operations out of the console', () => {
  for (const name of ['create', 'delete', 'diff', 'restoreDraft'])
    expect(manage_policy_router._def.procedures).not.toHaveProperty(name)
})

it('rejects UUID editor credentials even with a current source format marker', async () => {
  mock.user.mockResolvedValue({ id: 7, is_admin: true, permissions: [] })
  const legacy = { page_id: crypto.randomUUID(), token: crypto.randomUUID() }
  await expect(admin.editLease({ key, source_format: draft_source_format, ... legacy })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(admin.saveDraft({ ... draft, lease: { ... legacy, epoch: 1 } })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  expect(mock.connection).not.toHaveBeenCalled()
})

it('rejects a legacy restore id on the current draft endpoint', async () => {
  mock.user.mockResolvedValue({ id: 7, is_admin: true, permissions: [] })
  const legacy = { ... draft, id: '2' }
  await expect(admin.saveDraft(legacy)).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  expect(mock.connection).not.toHaveBeenCalled()
})

it('logs only the authenticated actor for answer and withdrawal attempts and rejects impersonation', async () => {
  mock.audit.mockImplementation((_context, run) => run())
  mock.user.mockResolvedValue({ id: 7, is_admin: true, permissions: [] })
  await expect(account.decide({ key, user_id: 8, previous: null, version_id: '1', content_hash: 'a'.repeat(64), submission_id, source: 'settings', decision: 'accepted' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(account.withdraw({ key: 'presence', user_id: 8, submission_id, version_id: '1', content_hash: 'a'.repeat(64), previous: '3' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(mock.execute).not.toHaveBeenCalled()
  expect(mock.connection).not.toHaveBeenCalled()
  const audit = { action: 'legal.respond', actor_user_id: 7, identification: 'not_required' }
  expect(mock.audit.mock.calls.map(([context]) => context)).toEqual([audit, audit])
})

it('returns the decision id without querying the account again after a successful write', async () => {
  const input = { key: 'presence', user_id: 7, submission_id, version_id: '1', content_hash: 'a'.repeat(64), previous: '3' }
  mock.audit.mockResolvedValueOnce({ id: '4' }).mockResolvedValueOnce({ id: '5' })
  await expect(account.decide({ ... input, source: 'settings', decision: 'accepted' })).resolves.toEqual({ id: '4' })
  await expect(account.withdraw({ ... input, submission_id: '00000000-0000-4000-8000-000000000002', previous: '4' })).resolves.toEqual({ id: '5' })
  expect(mock.connection).not.toHaveBeenCalled()
  expect(mock.execute).not.toHaveBeenCalled()
})

it('keeps confirmation epochs internal while showing paused sharing and the actual historical answer', async () => {
  expect(policy_router._def.procedures).not.toHaveProperty('history')
  const row = { key: 'presence', kind: 'sharing', id: '5', policy_id: '1', version: 2, title: '共享', description: '简介',
    confirmation_epoch: 2, answered_epoch: 1, answered_version: 1, last_id: '3', answer: 'accepted', content_hash: 'a'.repeat(64) }
  const execute = vi.fn().mockResolvedValueOnce([[row]]).mockResolvedValueOnce([[{ pid: '1', version: 2, change_summary: '范围变更' }]])
  mock.connection.mockResolvedValueOnce({ beginTransaction: vi.fn(), commit: vi.fn(), release: vi.fn(), execute,
    query: vi.fn().mockResolvedValueOnce([[{ login_session: 'session', due: null }]]) })
  const { items } = await account.mine()
  expect(items[0]).toMatchObject({ id: '5', description: '简介', previous: '3', answer: 'accepted', content_hash: row.content_hash,
    valid: false, pending: true, paused: true, changes: ['范围变更'] })
  expect(items[0]).not.toHaveProperty('confirmation_epoch')
  expect(items[0]).not.toHaveProperty('off')
  mock.execute.mockResolvedValueOnce([[{ version: 1, decision: 'accepted', decided_at: new Date() }]])
  await expect(account.versionDecisions({ key: 'presence' })).resolves.toEqual([{ version: 1, decision: 'accepted' }])
})

it('does not reserve action logs for publishing operations', async () => {
  mock.user.mockResolvedValue({ id: 7, is_admin: true, permissions: [] })
  mock.connection.mockRejectedValue(new Error('unavailable'))
  await expect(admin.saveDraft({ ... draft, restored_from: '2' })).rejects.toThrow('unavailable')
  await expect(admin.cancelSchedule({ key, id: '2' })).rejects.toThrow()
  await expect(admin.publish({ ... editor, key, revision: 1, base_id: null, publication_hash: 'a'.repeat(64), submission_id, mode: 'renew', effective_at: null, reason: '更新' })).rejects.toThrow('unavailable')
  expect(mock.audit).not.toHaveBeenCalled()
})
