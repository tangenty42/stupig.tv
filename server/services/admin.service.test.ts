import type { AuthUser } from '@server/types/auth'
import type { SQLInputValue } from 'node:sqlite'
import { DatabaseSync } from 'node:sqlite'
import { ApiError } from '@server/errors/ApiError'
import { beforeEach, expect, it, vi } from 'vitest'
import { ban_user, force_logout_user, set_profile_verification, set_user_admin_role, set_user_permissions, unban_user } from './admin.service'

const mocks = vi.hoisted(() => ({
  execute: vi.fn(), getConnection: vi.fn(), pool_execute: vi.fn(), publish: vi.fn(),
  beginTransaction: vi.fn(), commit: vi.fn(), rollback: vi.fn(), release: vi.fn(), destroy: vi.fn(),
}))
vi.mock('@config/loader', () => ({ runtime_config: () => ({}) }))
vi.mock('@server/lib/db', () => ({ db: { execute: mocks.pool_execute, getConnection: mocks.getConnection } }))
vi.mock('@server/lib/sync', () => ({ publish_refresh: mocks.publish, sync_resource: (kind: string, id: number) => `${kind}:${id}` }))
vi.mock('@server/services/profile.service', () => ({ format_profile_row: vi.fn(), select_profile_row_sql: '' }))

const actor: AuthUser = {
  id: 2, session_id: 12, token_generation_id: 22, username: 'admin', phone: '13800138000',
  avatar_file: null, is_verified: false, is_admin: true,
}
let database: DatabaseSync

beforeEach(() => {
  vi.resetAllMocks()
  database = new DatabaseSync(':memory:')
  database.function('NOW', () => 10)
  database.function('UNIX_TIMESTAMP', value => value)
  database.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, is_admin INTEGER, is_banned INTEGER, permissions TEXT);
    CREATE TABLE user_login_sessions (id INTEGER PRIMARY KEY, user_id INTEGER, is_logged_out INTEGER, expires_at INTEGER, logout_at INTEGER);
    CREATE TABLE user_login_session_tokens (id INTEGER PRIMARY KEY, session_id INTEGER, expires_at INTEGER);
    INSERT INTO users VALUES (2, 1, 0, NULL), (7, 0, 0, '[]');
    INSERT INTO user_login_sessions VALUES (12, 2, 0, 20, NULL), (17, 7, 0, 20, NULL), (18, 7, 0, 20, NULL);
    INSERT INTO user_login_session_tokens VALUES (22, 12, 20), (27, 17, 20);
  `)
  mocks.getConnection.mockResolvedValue(mocks)
  mocks.beginTransaction.mockImplementation(() => database.exec('BEGIN'))
  mocks.commit.mockImplementation(() => database.exec('COMMIT'))
  mocks.rollback.mockImplementation(() => database.exec('ROLLBACK'))
  mocks.execute.mockImplementation(async (sql: string, params: SQLInputValue[] = []) => {
    const statement = database.prepare(sql.replace(/ FOR (?:UPDATE|SHARE)$/, '').replace('IF(', 'iif(').replace('CURRENT_TIMESTAMP(3)', 'NOW()'))
    return sql.startsWith('SELECT') ? [statement.all(... params)] : [statement.run(... params)]
  })
  return () => database.close()
})

function account() {
  return database.prepare('SELECT * FROM users WHERE id = 7').get()
}

function sessions() {
  return database.prepare('SELECT user_id FROM user_login_sessions WHERE is_logged_out = 0 ORDER BY id').all().map(row => row.user_id)
}

function reject_query(fragment: string, error: Error) {
  const execute = mocks.execute.getMockImplementation()!
  mocks.execute.mockImplementation(async (sql, params) => {
    if (sql.includes(fragment))
      throw error
    return execute(sql, params)
  })
}

function expect_target_lock() {
  expect(mocks.execute).toHaveBeenNthCalledWith(1, expect.stringContaining('FROM users WHERE id IN (?, ?) ORDER BY id FOR UPDATE'), [2, 7])
  expect(mocks.beginTransaction).toHaveBeenCalledBefore(mocks.execute)
  expect(mocks.pool_execute).not.toHaveBeenCalled()
}

it('rejects self-demotion before changing the account', async () => {
  await expect(set_user_admin_role(actor, 2, false)).rejects.toMatchObject({ statusCode: 400, message: '不能移除自己的管理员身份', public_data: { code: 'ADMIN_TARGET_REJECTED' } })
  expect(mocks.execute).not.toHaveBeenCalled()
  expect(mocks.publish).not.toHaveBeenCalled()
})

it('rejects a self-ban before writing or revoking sessions', async () => {
  await expect(ban_user(actor, 2)).rejects.toMatchObject({ statusCode: 400, message: '不能封禁自己', public_data: { code: 'ADMIN_TARGET_REJECTED' } })
  expect(mocks.execute).not.toHaveBeenCalled()
  expect(mocks.getConnection).not.toHaveBeenCalled()
  expect(mocks.publish).not.toHaveBeenCalled()
})

it.each([true, false])('rejects a missing role target before the update (is_admin=%s)', async (is_admin) => {
  database.exec('DELETE FROM users WHERE id = 7')
  await expect(set_user_admin_role(actor, 7, is_admin)).rejects.toMatchObject({ statusCode: 404, message: '用户不存在', public_data: { code: 'ADMIN_TARGET_REJECTED' } })
  expect_target_lock()
  expect(mocks.execute.mock.calls.some(([sql]) => sql.startsWith('UPDATE'))).toBe(false)
  expect(mocks.rollback).toHaveBeenCalledOnce()
  expect(mocks.publish).not.toHaveBeenCalled()
})

it.each([
  ['permissions', () => set_user_permissions(actor, 7, [])],
  ['ban', () => ban_user(actor, 7)],
  ['unban', () => unban_user(actor, 7)],
  ['force logout', () => force_logout_user(actor, 7)],
  ['verification', () => set_profile_verification(actor, 7, true, '测试')],
] as const)('rejects a missing target before writing or notifying: %s', async (_, apply) => {
  database.exec('DELETE FROM users WHERE id = 7')
  await expect(apply()).rejects.toMatchObject({ statusCode: 404, message: '用户不存在', public_data: { code: 'ADMIN_TARGET_REJECTED' } })
  expect_target_lock()
  expect(mocks.execute.mock.calls.some(([sql]) => sql.startsWith('UPDATE'))).toBe(false)
  expect(mocks.rollback).toHaveBeenCalledOnce()
  expect(mocks.publish).not.toHaveBeenCalled()
})

it.each([undefined, null, '', ' \n '])('rejects a missing verification note before the update: %j', async (note) => {
  await expect(set_profile_verification(actor, 7, true, note)).rejects.toMatchObject({ statusCode: 400, message: '请填写认证说明', public_data: { code: 'ADMIN_TARGET_REJECTED' } })
  expect(mocks.execute).not.toHaveBeenCalled()
  expect(mocks.publish).not.toHaveBeenCalled()
})

it('promotes the target and clears their grants in the same update', async () => {
  await set_user_admin_role(actor, 7, true)
  expect_target_lock()
  expect(account()).toMatchObject({ is_admin: 1, permissions: null })
  expect(mocks.execute).toHaveBeenLastCalledWith(
    'UPDATE users SET is_admin = ?, permissions = IF(?, NULL, permissions) WHERE id = ?',
    [1, 1, 7],
  )
  expect(mocks.publish).toHaveBeenCalledWith({ resource: 'auth_user:7' })
})

it('rejects editing the permissions of an administrator after reading the target', async () => {
  database.exec('UPDATE users SET is_admin = 1 WHERE id = 7')
  await expect(set_user_permissions(actor, 7, [])).rejects.toMatchObject({ statusCode: 400, message: '管理员拥有全部权限，无需编辑权限', public_data: { code: 'ADMIN_TARGET_REJECTED' } })
  expect_target_lock()
  expect(mocks.execute.mock.calls.some(([sql]) => sql.startsWith('UPDATE'))).toBe(false)
  expect(mocks.rollback).toHaveBeenCalledOnce()
  expect(mocks.publish).not.toHaveBeenCalled()
})

it('clears legacy grants on demotion but preserves new grants if demotion is repeated', async () => {
  const permissions = [{ field: 'story_access', level: 'private_read' }] as const
  database.exec('UPDATE users SET is_admin = 1 WHERE id = 7')
  await set_user_admin_role(actor, 7, false)
  expect(account()).toMatchObject({ is_admin: 0, permissions: null })
  await set_user_permissions(actor, 7, [... permissions])
  await set_user_admin_role(actor, 7, false)
  expect(account()).toMatchObject({ is_admin: 0, permissions: JSON.stringify(permissions) })
  await set_user_admin_role(actor, 7, true)
  await expect(set_user_permissions(actor, 7, [... permissions])).rejects.toMatchObject({ statusCode: 400 })
  await set_user_admin_role(actor, 7, false)
  expect(account()).toMatchObject({ is_admin: 0, permissions: null })
})

it.each(['ban', 'demote'] as const)('blocks a second administrator acting from a stale request after a mutual %s', async (action) => {
  const other = { ... actor, id: 7, session_id: 17, token_generation_id: 27 }
  const run = (from: AuthUser, to: number) => action === 'ban' ? ban_user(from, to) : set_user_admin_role(from, to, false)
  database.exec('UPDATE users SET is_admin = 1 WHERE id = 7')
  await run(other, actor.id)
  expect_target_lock()
  mocks.execute.mockClear()
  mocks.publish.mockClear()
  await expect(run(actor, other.id)).rejects.toMatchObject({ statusCode: action === 'ban' ? 401 : 403, public_data: undefined })
  expect_target_lock()
  expect(account()).toMatchObject({ is_admin: 1, is_banned: 0 })
  expect(mocks.publish).not.toHaveBeenCalled()
})

it.each([
  'UPDATE user_login_sessions SET is_logged_out = 1 WHERE id = 12',
  'UPDATE user_login_sessions SET expires_at = 9 WHERE id = 12',
  'UPDATE user_login_sessions SET user_id = 7 WHERE id = 12',
  'UPDATE user_login_session_tokens SET session_id = 17 WHERE id = 22',
  'UPDATE user_login_session_tokens SET expires_at = 9 WHERE id = 22',
  'UPDATE user_login_session_tokens SET expires_at = 10 WHERE id = 22',
  'DELETE FROM user_login_session_tokens WHERE id = 22',
])('rejects a stale admin session before granting permissions (%s)', async (sql) => {
  database.exec(sql)
  await expect(set_user_permissions(actor, 7, [])).rejects.toMatchObject({ statusCode: 401 })
  expect(account()).toMatchObject({ permissions: '[]' })
  expect(mocks.rollback).toHaveBeenCalledOnce()
  expect(mocks.publish).not.toHaveBeenCalled()
})

it('allows a forced logout of the administrator but blocks subsequent stale writes', async () => {
  await force_logout_user(actor, actor.id)
  expect(sessions()).toEqual([7, 7])
  await expect(set_user_admin_role(actor, 7, true)).rejects.toMatchObject({ statusCode: 401 })
  expect(account()).toMatchObject({ is_admin: 0 })
})

it('preserves a target-read failure without marking a business rejection', async () => {
  const failure = new Error('database unavailable')
  mocks.execute.mockRejectedValueOnce(failure)
  await expect(set_user_admin_role(actor, 7, true)).rejects.toBe(failure)
  expect(failure).not.toHaveProperty('public_data')
  expect(mocks.execute).toHaveBeenCalledOnce()
  expect(mocks.rollback).toHaveBeenCalledBefore(mocks.release)
  expect(mocks.destroy).not.toHaveBeenCalled()
  expect(mocks.publish).not.toHaveBeenCalled()
})

it('discards a connection if rollback fails after a lock error', async () => {
  mocks.execute.mockRejectedValueOnce(new Error('lock timeout'))
  mocks.rollback.mockRejectedValueOnce(new Error('rollback failed'))
  await expect(set_user_admin_role(actor, 7, true)).rejects.toThrow('rollback failed')
  expect(mocks.destroy).toHaveBeenCalledOnce()
  expect(mocks.release).not.toHaveBeenCalled()
  expect(mocks.publish).not.toHaveBeenCalled()
})

it('preserves an update failure without marking a business rejection', async () => {
  const failure = new Error('database response lost')
  reject_query('UPDATE users SET is_admin', failure)
  await expect(set_user_admin_role(actor, 7, true)).rejects.toBe(failure)
  expect(failure).not.toHaveProperty('public_data')
  expect_target_lock()
  expect(mocks.execute).toHaveBeenLastCalledWith(expect.stringContaining('UPDATE users SET is_admin'), [1, 1, 7])
  expect(mocks.rollback).toHaveBeenCalledOnce()
  expect(mocks.publish).not.toHaveBeenCalled()
})

it('does not mark a session-revocation failure after the ban was written', async () => {
  const failure = new ApiError(400, 'session revocation failed')
  reject_query('UPDATE user_login_sessions', failure)
  await expect(ban_user(actor, 7)).rejects.toBe(failure)
  expect(failure.public_data).toBeUndefined()
  expect(mocks.execute).toHaveBeenCalledWith('UPDATE users SET is_banned = 1 WHERE id = ?', [7])
  expect(mocks.rollback).toHaveBeenCalledOnce()
  expect(account()).toMatchObject({ is_banned: 0 })
  expect(sessions()).toEqual([2, 7, 7])
  expect(mocks.publish).not.toHaveBeenCalled()
})

it('does not mark a notification failure after the role update was written', async () => {
  const failure = new ApiError(404, 'notification target missing')
  mocks.publish.mockImplementationOnce(() => {
    throw failure
  })
  await expect(set_user_admin_role(actor, 7, true)).rejects.toBe(failure)
  expect(failure.public_data).toBeUndefined()
  expect(mocks.execute).toHaveBeenLastCalledWith(expect.stringContaining('UPDATE users SET is_admin'), [1, 1, 7])
  expect(mocks.publish).toHaveBeenCalledExactlyOnceWith({ resource: 'profile:7' })
})

it('revokes every session of the forced-out user and notifies its clients to refresh', async () => {
  await force_logout_user(actor, 7)
  expect_target_lock()
  expect(mocks.execute).toHaveBeenLastCalledWith(expect.stringContaining('UPDATE user_login_sessions'), [7])
  expect(sessions()).toEqual([2])
  expect(mocks.publish).toHaveBeenCalledWith({ resource: 'auth_user:7' })
  expect(mocks.publish).toHaveBeenCalledWith({ resource: 'profile_sessions:7' })
  expect(mocks.commit).toHaveBeenCalledOnce()
  // Sessions must be gone before the clients are told to refresh.
  expect(mocks.commit).toHaveBeenCalledBefore(mocks.publish)
})

it('keeps the forced-out client sessions alive and unannounced when the revocation fails', async () => {
  const failure = new Error('session revocation failed')
  reject_query('UPDATE user_login_sessions', failure)
  await expect(force_logout_user(actor, 7)).rejects.toBe(failure)
  expect(mocks.publish).not.toHaveBeenCalled()
})

it('revokes every session of the banned user and restores login eligibility when unbanned', async () => {
  await ban_user(actor, 7)
  expect(mocks.execute).toHaveBeenCalledWith('UPDATE users SET is_banned = 1 WHERE id = ?', [7])
  expect_target_lock()
  expect(mocks.execute).toHaveBeenLastCalledWith(expect.stringContaining('UPDATE user_login_sessions'), [7])
  expect(sessions()).toEqual([2])
  expect(mocks.publish).toHaveBeenCalledWith({ resource: 'profile_sessions:7' })
  expect(mocks.publish).toHaveBeenCalledWith({ resource: 'auth_user:7' })
  await unban_user(actor, 7)
  expect(mocks.execute).toHaveBeenLastCalledWith('UPDATE users SET is_banned = 0 WHERE id = ?', [7])
  expect(mocks.execute.mock.calls.filter(([sql]) => sql.startsWith('UPDATE user_login_sessions'))).toHaveLength(1)
  expect(account()).toMatchObject({ is_banned: 0 })
  expect(sessions()).toEqual([2])
})
