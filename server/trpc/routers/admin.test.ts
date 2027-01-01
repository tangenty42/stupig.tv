import type { AuthUser } from '@server/types/auth'
import type { H3Event } from 'h3'
import { DatabaseSync } from 'node:sqlite'
import { ADMIN_COMMANDS, ADMIN_FILTER_KEYWORDS } from '@shared/admin-command'
import { ADMIN_FILTER_FIELDS } from '@shared/types/user'
import { beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  execute: vi.fn(),
  mutation: vi.fn(),
  user: vi.fn(),
  audit: vi.fn((_action: string, _actor: number, _target: number, run: () => Promise<void>) => run()),
}))
vi.mock('@server/services/actions.service', () => ({ execute_admin_action: state.audit }))
vi.mock('@server/lib/db', () => ({ db: {
  execute: state.execute,
  getConnection: async () => ({ execute: state.mutation, beginTransaction: vi.fn(), commit: vi.fn(), rollback: vi.fn(), release: vi.fn() }),
} }))
vi.mock('@config/loader', () => ({
  runtime_config: () => ({ app: { actionRetention: { accessAuditHours: 168, subjectHours: { thirdsword_identity: 24 } }, online: { timeoutSeconds: 16 } } }),
}))
vi.mock('@server/services/auth-guards.service', () => ({ require_auth_user: state.user }))
vi.mock('@server/lib/static-storage', () => ({ put_avatar: vi.fn(), delete_avatar_best_effort: vi.fn() }))
vi.mock('@server/lib/captcha', () => ({ verify_captcha: vi.fn() }))
vi.mock('@server/lib/sms', () => ({ check_otp_sms: vi.fn() }))
vi.mock('@server/lib/sync', () => ({ publish_refresh: vi.fn(), sync_resource: vi.fn() }))
vi.mock('@server/services/session.service', () => ({ logout_session: vi.fn(), logout_all_user_sessions: vi.fn() }))
vi.mock('@server/services/background/status.service', () => ({ get_background_status: vi.fn() }))
vi.mock('@server/services/storage-audit/service', () => ({ get_storage_audit_findings: vi.fn() }))

const { admin_router } = await import('./admin')
const viewer: AuthUser = {
  id: 7, session_id: 11, token_generation_id: 31, username: 'reader', phone: '13800138000',
  avatar_file: null, is_verified: false, is_admin: false,
  permissions: [{ field: 'admin_access', level: 'readonly' }],
}
const caller = () => admin_router.createCaller({ event: { context: {} } as H3Event })

beforeEach(() => {
  vi.resetAllMocks()
  state.user.mockResolvedValue(viewer)
  state.mutation.mockImplementation(async (sql: string, params) => {
    if (sql.includes('FROM users WHERE id IN'))
      return [[{ id: viewer.id, is_admin: 1, is_banned: 0 }, { id: 2, is_admin: 0, is_banned: 0 }]]
    if (sql.includes('FROM user_login_sessions'))
      return [[{ user_id: viewer.id, is_logged_out: false, expires_ms: 2000 }]]
    if (sql.includes('FROM user_login_session_tokens'))
      return [[{ session_id: viewer.session_id, expires_ms: 2000 }]]
    if (sql.includes(' AS now_ms'))
      return [[{ now_ms: 1000 }]]
    return state.execute(sql, params)
  })
  state.execute.mockImplementation(async (sql: string) => sql.includes('COUNT(*)')
    ? [[{ total: 1 }]]
    : [[{ id: 2, username: 'alice', phone: '13800138001', avatar_file: null, avatar_version: null,
        is_verified: 0, is_admin: 0, is_banned: 0, is_online: 1, last_login_at: '2026-12-12', last_seen_at: '2026-12-13', permissions: null, verified_note: null }]])
})

it.each([
  '1 = (SELECT LENGTH(password_hash) > 0 FROM users LIMIT 1)',
  'EXISTS (SELECT 1 FROM user_login_session_tokens WHERE token_hash IS NOT NULL)',
  'id = 1 OR (SELECT phone FROM users WHERE id = 2) LIKE \'138%\'',
  'password_hash LIKE \'a%\'',
  'user_login_session_tokens.token_hash IS NOT NULL',
  'id = 1 UNION SELECT id FROM users',
  'id = 1; UPDATE users SET is_admin = 1',
  'id = 1 FOR UPDATE',
  'id = 1 INTO OUTFILE \'/tmp/admin-filter-probe\'',
  'SLEEP(1) = 0',
])('rejects unsafe read-only filtering before any database call: %s', async (filter) => {
  await expect(caller().listUsers({ page: 1, page_size: 10, filter }))
    .rejects.toMatchObject({ code: 'BAD_REQUEST' })
  expect(state.execute).not.toHaveBeenCalled()
})

it('uses bound values in both queries and shows only masked phones to a console reader', async () => {
  const result = await caller().listUsers({ page: 2, page_size: 10, filter: 'is_verified = 1 AND username LIKE \'ali%\' ORDER BY username ASC' })
  expect(result).toMatchObject({ total: 1, users: [{ id: 2, phone: '138****8001', is_online: null, last_online_at: null }] })
  expect(result.users[0]).not.toHaveProperty('last_login_at')
  const [count, rows] = state.execute.mock.calls
  expect(count![0]).toContain('FROM users u WHERE')
  expect(count![0]).not.toContain('ORDER BY')
  expect(count![0]).not.toContain('ali%')
  expect(count![1]).toEqual([1, 'ali%'])
  expect(rows![0]).toContain('ORDER BY u.username ASC')
  expect(rows![1]).toEqual([16, viewer.id, 1, 'ali%', '10', '10'])
})

it('applies mutual consent to admin cards and never includes the last login', async () => {
  state.user.mockResolvedValue({ ... viewer, is_admin: true })
  const target = { id: 2, is_online: 1, last_seen_at: '2026-12-13', last_login_at: '2026-12-10' }
  state.execute.mockResolvedValueOnce([[{ total: 3 }]]).mockResolvedValueOnce([[
    target,
    { ... target, id: 3, shared_since: new Date('2026-12-14') },
    { ... target, id: 4, shared_since: new Date('2026-12-12') },
  ]])
  const { users } = await caller().listUsers({})
  expect(users).toMatchObject([
    { is_online: null, last_online_at: null },
    { is_online: null, last_online_at: null },
    { is_online: true, last_online_at: target.last_seen_at },
  ])
  for (const user of users)
    expect(user).not.toHaveProperty('last_login_at')
})

it('denies a console reader phone filters as well as secrets and subqueries', async () => {
  await expect(caller().listUsers({ page: 1, page_size: 10, filter: 'phone = \'13800138001\'' }))
    .rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(caller().listUsers({ page: 1, page_size: 10, filter: 'password_hash LIKE \'%\'' }))
    .rejects.toMatchObject({ code: 'BAD_REQUEST' })
  expect(state.execute).not.toHaveBeenCalled()
})

it('reserves raw numbers and phone filters for administrators even if a non-admin has a stored full grant', async () => {
  for (const permissions of [viewer.permissions, [{ field: 'admin_access', level: 'full' }]] satisfies AuthUser['permissions'][]) {
    state.user.mockResolvedValue({ ... viewer, permissions })
    await expect(caller().viewPhone({ id: 2 })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(caller().filterUsersByPhone({ filter: 'phone IS NOT NULL' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  }
  expect(state.execute).not.toHaveBeenCalled()
})

it('masks admin cards including self, and records each targeted read before returning a number', async () => {
  state.user.mockResolvedValue({ ... viewer, is_admin: true, id: 2 })
  const result = await caller().listUsers({})
  expect(result.users[0]?.phone).toBe('138****8001')
  expect(state.execute).toHaveBeenCalledTimes(2)
  expect(await caller().viewPhone({ id: 2 })).toEqual({ phone: '13800138001' })
  expect(state.execute).toHaveBeenLastCalledWith(expect.stringContaining('INSERT INTO action_access_audit'), [2, '2', 'phone_view', 168, null])
  state.execute.mockResolvedValueOnce([[]])
  await expect(caller().viewPhone({ id: 3 })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(state.execute).toHaveBeenLastCalledWith(expect.stringContaining('INSERT INTO action_access_audit'), [2, '3', 'phone_view', 168, null])
})

it('prevents unlogged list requests and records phone searches including zero matches without the input', async () => {
  state.user.mockResolvedValue({ ... viewer, is_admin: true })
  const filter = 'id > 0 ORDER BY users.`Phone`'
  await expect(caller().listUsers({ filter })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(caller().filterUsersByPhone({ filter: 'username = \'phone\'' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  expect(state.execute).not.toHaveBeenCalled()
  expect((await caller().filterUsersByPhone({ filter })).users[0]?.phone).toBe('138****8001')
  expect(state.execute).toHaveBeenLastCalledWith(expect.stringContaining('INSERT INTO action_access_audit'), [7, null, 'phone_filter', 168, 1])
  state.execute.mockResolvedValueOnce([[{ total: 0 }]]).mockResolvedValueOnce([[]])
  await expect(caller().filterUsersByPhone({ filter: 'phone = \'13800138001\'' })).resolves.toEqual({ total: 0, users: [] })
  expect(state.execute).toHaveBeenLastCalledWith(expect.stringContaining('INSERT INTO action_access_audit'), [7, null, 'phone_filter', 168, 0])
})

it('withholds raw numbers, results and counts on audit failure', async () => {
  state.user.mockResolvedValue({ ... viewer, is_admin: true })
  state.execute.mockResolvedValueOnce([[{ phone: '13800138001' }]]).mockRejectedValueOnce(new Error('audit unavailable'))
  await expect(caller().viewPhone({ id: 2 })).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' })
  state.execute.mockResolvedValueOnce([[{ total: 1 }]]).mockResolvedValueOnce([[{ id: 2 }]]).mockRejectedValueOnce(new Error('audit unavailable'))
  await expect(caller().filterUsersByPhone({ filter: 'phone IS NOT NULL' })).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' })
})

it('serves the shared command metadata to authorized console readers only', async () => {
  await expect(caller().getKeywords()).resolves.toEqual({
    fields: ADMIN_FILTER_FIELDS.filter(field => field !== 'phone'),
    keywords: ADMIN_FILTER_KEYWORDS,
    commands: ADMIN_COMMANDS,
  })
  state.user.mockResolvedValue({ ... viewer, permissions: [] })
  await expect(caller().getKeywords()).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(state.execute).not.toHaveBeenCalled()
})

it('reserves every user mutation for administrators, including a stored full console grant', async () => {
  for (const permissions of [viewer.permissions, [{ field: 'admin_access', level: 'full' }]] satisfies AuthUser['permissions'][]) {
    state.user.mockResolvedValue({ ... viewer, permissions })
    await expect(caller().setBanned({ id: 2, banned: true })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(caller().setVerification({ id: 2, is_verified: true, verified_note: '认证说明' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(caller().setRole({ id: 7, is_admin: true })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(caller().setPermissions({ id: 2, permissions: [] })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  }
  expect(state.audit).not.toHaveBeenCalled()
  expect(state.execute).not.toHaveBeenCalled()
  expect(state.mutation).not.toHaveBeenCalled()
})

it('audits each console command against the authenticated administrator and the requested account', async () => {
  state.user.mockResolvedValue({ ... viewer, is_admin: true })
  const admin = caller()
  await admin.setBanned({ id: 2, banned: true })
  await admin.setBanned({ id: 2, banned: false })
  await admin.forceLogout({ id: 2 })
  await admin.setRole({ id: 2, is_admin: true })
  await admin.setRole({ id: 2, is_admin: false })
  await admin.setPermissions({ id: 2, permissions: [] })
  expect(state.audit.mock.calls).toEqual([
    'admin.ban', 'admin.unban', 'admin.force_logout', 'admin.grant_admin', 'admin.revoke_admin', 'admin.set_permissions',
  ].map(action => [action, viewer.id, 2, expect.any(Function)]))
  expect(state.mutation).toHaveBeenCalledWith(expect.stringContaining('FROM users WHERE id IN'), [2, viewer.id])
  expect(state.mutation).toHaveBeenCalledWith(expect.stringContaining('FROM user_login_session_tokens'), [viewer.token_generation_id])
})

it('grants, edits and removes verification together with its note', async () => {
  using users = new DatabaseSync(':memory:')
  users.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, is_verified INTEGER, verified_note TEXT)')
  users.exec('INSERT INTO users VALUES (2, 0, NULL)')
  const read = users.prepare('SELECT is_verified, verified_note FROM users WHERE id = 2')
  state.execute.mockImplementation(async (sql, params) => [users.prepare(sql).run(... params)])
  state.user.mockResolvedValue({ ... viewer, is_admin: true })
  const admin = caller()

  await admin.setVerification({ id: 2, is_verified: true, verified_note: '  初次认证  ' })
  expect(read.get()).toEqual({ is_verified: 1, verified_note: '初次认证' })
  const revised = '改'.repeat(255)
  await admin.setVerification({ id: 2, is_verified: true, verified_note: ` ${revised} ` })
  expect(read.get()).toEqual({ is_verified: 1, verified_note: revised })
  await expect(admin.setVerification({ id: 2, is_verified: true, verified_note: `${revised}字` })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  expect(read.get()).toEqual({ is_verified: 1, verified_note: revised })
  await admin.setVerification({ id: 2, is_verified: false, verified_note: '旧客户端带回的说明' })
  expect(read.get()).toEqual({ is_verified: 0, verified_note: null })
  expect(state.audit.mock.calls).toEqual(['admin.set_verification', 'admin.set_verification', 'admin.remove_verification']
    .map(action => [action, viewer.id, 2, expect.any(Function)]))
})

it.each([undefined, null, '', ' \t　'])('requires a nonblank note to verify an account (%s)', async (verified_note) => {
  state.user.mockResolvedValue({ ... viewer, is_admin: true })
  await expect(caller().setVerification({ id: 2, is_verified: true, verified_note }))
    .rejects.toMatchObject({ code: 'BAD_REQUEST', message: '请填写认证说明' })
  expect(state.execute).not.toHaveBeenCalled()
})

it('refuses to grant the administrator-only console level and to let an administrator ban themselves', async () => {
  state.user.mockResolvedValue({ ... viewer, is_admin: true, permissions: [] })
  await expect(caller().setPermissions({ id: 2, permissions: [{ field: 'admin_access', level: 'full' }] }))
    .rejects.toMatchObject({ code: 'BAD_REQUEST', message: '权限项不合法' })
  await expect(caller().setBanned({ id: 7, banned: true })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: '不能封禁自己' })
  expect(state.audit).toHaveBeenCalledExactlyOnceWith('admin.ban', viewer.id, viewer.id, expect.any(Function))
  expect(state.execute).not.toHaveBeenCalled()
  await caller().setBanned({ id: 2, banned: true })
  expect(state.execute).toHaveBeenCalledWith('UPDATE users SET is_banned = 1 WHERE id = ?', [2])
})

it('retains the default sort and checks permission before executing a list query', async () => {
  await caller().listUsers({ page: 1, page_size: 10 })
  expect(state.execute.mock.calls[1]![0]).toContain('ORDER BY u.id DESC')
  state.execute.mockClear()
  state.user.mockResolvedValue({ ... viewer, permissions: [] })
  await expect(caller().listUsers({ page: 1, page_size: 10 })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(state.execute).not.toHaveBeenCalled()
})

it('requires both console read and a separate subject grant, and audits before disclosure', async () => {
  const uuid = 'af073b80-47ed-4b8a-97ad-497afd743bba'
  const inspect = { field: 'action_subjects', level: 'inspect' }
  await expect(caller().actions.inspect({ id: '5' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(caller().actions.search({ uuid, app: 'Site' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  state.user.mockResolvedValue({ ... viewer, permissions: [inspect] })
  await expect(caller().actions.inspect({ id: '5' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(state.execute).not.toHaveBeenCalled()
  state.user.mockResolvedValue({ ... viewer, permissions: [... viewer.permissions!, inspect] })
  const row = { uuid, app: 'Site', expires_at: new Date() }
  state.execute.mockResolvedValueOnce([[row]]).mockRejectedValueOnce(new Error('audit unavailable'))
  await expect(caller().actions.inspect({ id: '5' })).rejects.toThrow()
  state.execute.mockResolvedValueOnce([[row]])
  expect(await caller().actions.inspect({ id: '5' })).toMatchObject({ uuid, app: 'Site' })
  expect(state.execute).toHaveBeenLastCalledWith(expect.stringContaining('INSERT INTO action_access_audit'), [7, '5', 'inspect', 168, null])
})

it('keeps unexpected subject columns out of ordinary action details', async () => {
  state.execute.mockResolvedValueOnce([[{
    id: '5', created_at: new Date(), expires_at: new Date(), admitted: 1,
    actor_user_id: 'sensitive', target_user_id: 'sensitive', result_user_id: 'sensitive', thirdsword_identity_id: 'sensitive', subject_hash: 'sensitive', resource_id: 'sensitive', resource_type: 'sensitive', resource_version: 'sensitive', resource_relation: 'sensitive',
  }]])
  const result = await caller().actions.detail({ id: '5' })
  expect(result).toMatchObject({ id: '5', admitted: true })
  expect(JSON.stringify(result)).not.toContain('sensitive')
  expect(state.execute).toHaveBeenCalledTimes(1)
  expect(state.execute.mock.calls[0]?.[0]).toMatch(/^SELECT /)
})

const ref = { resource_relation: 'created', resource_type: 'policy_decision', resource_id: '18446744073709551615' }
it('only accepts an action id and audits before reading personal data', async () => {
  const injected = { id: '5', ... ref }
  await expect(caller().actions.resource(injected)).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  state.user.mockResolvedValueOnce({ ... viewer, permissions: [] })
  await expect(caller().actions.resource({ id: '5' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(state.execute).not.toHaveBeenCalled()
  state.user.mockResolvedValue({ ... viewer, is_admin: true })
  state.execute.mockResolvedValueOnce([[ref]]).mockRejectedValueOnce(new Error('audit unavailable'))
  await expect(caller().actions.resource({ id: '5' })).rejects.toThrow()
  expect(state.execute).toHaveBeenCalledTimes(2)
  expect(state.execute.mock.calls[1]?.[1]).toEqual([7, '5', 168, expect.any(String)])
})

function expect_outcome(outcome: string) {
  const read_id = state.execute.mock.calls[1]![1][3]
  expect(read_id).toEqual(expect.any(String))
  expect(state.execute).toHaveBeenLastCalledWith(expect.stringContaining('UPDATE action_access_audit'), [outcome, read_id])
}

it('denies decision and user lookup even with policy and identity grants', async () => {
  state.user.mockResolvedValue({ ... viewer, permissions: [... viewer.permissions!, { field: 'policy_access', level: 'full' }, { field: 'action_subjects', level: 'inspect' }] })
  await expect(caller().actions.list({ user_id: '9' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(caller().actions.list({ scope: 'audit' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(caller().actions.auditDetail({ id: '9' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(caller().actions.search({ scope: 'audit', uuid: 'af073b80-47ed-4b8a-97ad-497afd743bba', app: 'Site' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(caller().actions.list({ cursor: { created_at: new Date().toISOString(), id: '1', kind: 'audit' } })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(caller().actions.search({ user_id: '9', uuid: 'af073b80-47ed-4b8a-97ad-497afd743bba', app: 'Site' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(state.execute).not.toHaveBeenCalled()
  state.execute.mockResolvedValueOnce([[ref]]).mockResolvedValueOnce([]).mockResolvedValueOnce([{ affectedRows: 1 }])
  expect(await caller().actions.resource({ id: '5' })).toEqual({ type: 'forbidden' })
  expect_outcome('forbidden')
})

it('reads an unexpired audit by its own decimal ID without inspecting the linked operation', async () => {
  state.user.mockResolvedValue({ ... viewer, is_admin: true })
  const id = '18446744073709551615'
  const now = new Date()
  state.execute.mockResolvedValueOnce([[{ id, action: 'search', action_log_id: '42', search_query_id: '15', created_at: now, expires_at: now }]])
  await expect(caller().actions.auditDetail({ id })).resolves.toMatchObject({ id, kind: 'audit', action_log_id: '42', search_query_id: '15' })
  expect(state.execute).toHaveBeenCalledOnce()
  const [sql, params] = state.execute.mock.calls[0]!
  expect(sql).toContain('FROM action_access_audit')
  expect(sql).toContain('l.expires_at>UTC_TIMESTAMP(3)')
  expect(sql).not.toContain('l.created_at>=')
  expect(params[0]).toBe(id)
  state.execute.mockResolvedValueOnce([[]])
  await expect(caller().actions.auditDetail({ id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

it('accepts only exact decimal user IDs and withholds results on query audit failure', async () => {
  state.user.mockResolvedValue({ ... viewer, is_admin: true })
  for (const user_id of ['0', '01', '1.1', '18446744073709551616'])
    await expect(caller().actions.list({ user_id })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  expect(state.execute).not.toHaveBeenCalled()
  const user_id = '18446744073709551615'
  state.execute.mockResolvedValueOnce([[{ instant: new Date() }]]).mockResolvedValueOnce([[]]).mockResolvedValueOnce([[]]).mockRejectedValueOnce(new Error('no audit'))
  await expect(caller().actions.list({ user_id })).rejects.toThrow()
  expect(state.execute).toHaveBeenLastCalledWith(expect.stringContaining('target_user_id'), [viewer.id, user_id, 'user_query', 168, 0])
})

it('audits a missing decision without returning its relation', async () => {
  state.user.mockResolvedValue({ ... viewer, is_admin: true })
  state.execute.mockResolvedValueOnce([[ref]]).mockResolvedValueOnce([]).mockResolvedValueOnce([[]]).mockResolvedValueOnce([{ affectedRows: 1 }])
  expect(await caller().actions.resource({ id: '6' })).toEqual({ type: 'missing' })
  expect_outcome('missing')
})

it('audits resolver failures separately from missing and denied', async () => {
  state.user.mockResolvedValue({ ... viewer, is_admin: true })
  state.execute.mockResolvedValueOnce([[ref]]).mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('read failed')).mockResolvedValueOnce([{ affectedRows: 1 }])
  await expect(caller().actions.resource({ id: '5' })).rejects.toThrow()
  expect_outcome('failed')
})

it.each(['success', 'missing audit', 'write failure'])('releases a resolved answer only after final audit (%s)', async (scenario) => {
  state.user.mockResolvedValue({ ... viewer, is_admin: true })
  const data = { key: 'terms', version: 2, title: '协议', kind: 'agreement', source: 'settings', decision: 'accepted' }
  const decided_at = new Date()
  state.execute.mockResolvedValueOnce([[ref]]).mockResolvedValueOnce([]).mockResolvedValueOnce([[{ ... data, id: ref.resource_id, decided_at, user_id: 42, is_current: 1 }]])
  if (scenario === 'write failure')
    state.execute.mockRejectedValueOnce(new Error('audit unavailable'))
  else state.execute.mockResolvedValueOnce([{ affectedRows: scenario === 'success' ? 1 : 0 }])
  const result = caller().actions.resource({ id: '5' })
  if (scenario === 'success')
    expect(await result).toEqual({ type: 'policy_decision', data: { ... data, at: decided_at.toISOString(), id: ref.resource_id, is_current: true }, relation: 'created' })
  else await expect(result).rejects.toThrow()
  expect_outcome('resolved')
})

it('fails closed when an empty sensitive page cannot be audited', async () => {
  state.user.mockResolvedValue({ ... viewer, permissions: [... viewer.permissions!, { field: 'action_subjects', level: 'inspect' }] })
  state.execute.mockResolvedValueOnce([[{ instant: new Date() }]])
    .mockResolvedValueOnce([[{ admitted: 2, limited: 3 }]])
    .mockResolvedValueOnce([[]])
    .mockRejectedValueOnce(new Error('audit unavailable'))
  await expect(caller().actions.search({ uuid: 'af073b80-47ed-4b8a-97ad-497afd743bba', app: 'Site' })).rejects.toThrow()
  expect(state.execute).toHaveBeenLastCalledWith(expect.stringContaining('INSERT INTO action_access_audit'), [7, 168, 5, expect.any(Date), expect.any(Date)])
})
