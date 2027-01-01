import type { UserRow } from '@server/services/profile.service'
import type { AuthUser } from '@server/types/auth'
import type { H3Event } from 'h3'
import { DatabaseSync } from 'node:sqlite'
import { ApiError } from '@server/errors/ApiError'
import { hash_password, verify_password } from '@server/lib/password'
import { settings } from '@shared/settings'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  audit: vi.fn((_action: string, _actor: number, _target: number, run: () => Promise<void>) => run()),
  put_object: vi.fn(),
  execute: vi.fn(),
  getConnection: vi.fn(),
  remove: vi.fn(),
  target: vi.fn(),
  user: vi.fn(),
  check_otp: vi.fn(),
  sessions: vi.fn(),
  logout: vi.fn(),
  publish: vi.fn(),
  has_password_setup_proof: vi.fn(),
  clear_password_setup_proof: vi.fn(),
}))

vi.mock('@server/services/auth-guards.service', () => ({ resolve_operate_target: mocks.target, require_auth_user: mocks.user }))
vi.mock('@server/services/actions.service', () => ({ execute_admin_action: mocks.audit }))

vi.mock('@server/lib/static-storage', () => ({
  delete_avatar_best_effort: mocks.remove,
  put_avatar: mocks.put_object,
}))
vi.mock('@server/lib/db', () => ({
  db: {
    execute: mocks.execute,
    getConnection: mocks.getConnection,
  },
}))
vi.mock('@server/lib/captcha', () => ({
  verify_captcha: vi.fn(),
}))
vi.mock('@server/lib/session', () => ({
  has_password_setup_proof: mocks.has_password_setup_proof,
  clear_password_setup_proof: mocks.clear_password_setup_proof,
}))
vi.mock('@server/lib/sms', () => ({
  check_otp_sms: mocks.check_otp,
}))
vi.mock('@server/lib/sync', () => ({
  publish_refresh: mocks.publish,
  sync_resource: vi.fn(),
}))
vi.mock('@server/services/session.service', () => ({
  logout_session: mocks.logout,
  get_login_sessions: mocks.sessions,
}))
vi.mock('@config/loader', () => ({
  runtime_config: () => ({ app: { online: { timeoutSeconds: 16 }, actionRetention: { accessAuditHours: 168 } } }),
}))

const { format_profile_row, list_sitemap_user_ids, upload_profile_avatar } = await import('@server/services/profile.service')
const { profile_router } = await import('@server/trpc/routers/profile')

const owner: AuthUser = {
  id: 7, username: 'owner', phone: '13800000007', is_admin: false, session_id: 42, token_generation_id: 57,
  is_verified: false, avatar_file: null, permissions: [],
}

function account_writes(actor: AuthUser, target_id = owner.id) {
  const state = { is_admin: actor.is_admin, logged_out: false }
  const connection = {
    beginTransaction: vi.fn(), commit: vi.fn(), rollback: vi.fn(), release: vi.fn(),
    execute: vi.fn(async (sql: string, params) => {
      if (sql.includes('FROM users WHERE id IN'))
        return [[{ id: actor.id, is_admin: Number(state.is_admin), is_banned: 0 }, { id: target_id, is_admin: 0, is_banned: 0 }]]
      if (sql.includes('expires_ms FROM user_login_sessions'))
        return [[{ user_id: actor.id, is_logged_out: state.logged_out, expires_ms: 2000 }]]
      if (sql.includes('FROM user_login_session_tokens'))
        return [[{ session_id: actor.session_id, expires_ms: 2000 }]]
      if (sql.includes(' AS now_ms'))
        return [[{ now_ms: 1000 }]]
      return mocks.execute(sql, params)
    }),
  }
  mocks.getConnection.mockResolvedValue(connection)
  return { connection, state }
}

it('includes unfilled profiles in the sitemap and excludes banned accounts', async () => {
  using users = new DatabaseSync(':memory:')
  users.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, is_banned INTEGER, birthday TEXT, avatar_file TEXT)')
  const insert = users.prepare('INSERT INTO users VALUES (?, ?, ?, ?)')
  insert.run(1, 0, null, null)
  insert.run(2, 1, '2000-01-01', 'avatar.jpg')
  insert.run(3, 0, '2000-01-01', 'avatar.jpg')
  mocks.execute.mockImplementationOnce(async (sql: string) => [users.prepare(sql).all()])

  expect(await list_sitemap_user_ids()).toEqual([1, 3])
})

describe('profile visibility', () => {
  const row = { id: 7, username: 'alice', phone: '13800138001', permissions: null } as UserRow
  const viewer = (overrides: Partial<AuthUser>): AuthUser => ({
    id: 1, session_id: 5, token_generation_id: 51, username: 'viewer', phone: '13800138000', avatar_file: null, is_verified: false, is_admin: false, permissions: [], ... overrides,
  })

  it.each([
    ['a visitor', null, null, false, false],
    ['another user', viewer({}), null, false, false],
    ['a console reader', viewer({ permissions: [{ field: 'admin_access', level: 'readonly' }] }), '138****8001', true, false],
    ['a stored full console grant', viewer({ permissions: [{ field: 'admin_access', level: 'full' }] }), null, false, false],
    ['the owner', viewer({ id: 7 }), row.phone, true, true],
    ['an administrator', viewer({ is_admin: true }), '138****8001', true, true],
  ])('shows sensitive fields to %s as permitted', (_name, auth_user, phone, sensitive_readable, editable) => {
    expect(format_profile_row(auth_user, row, row.id)).toMatchObject({ phone, sensitive_readable, editable })
  })

  it('keeps private activity for the owner and excludes pre-consent timestamps even for administrators', () => {
    const user = { ... row, is_online: 1, last_seen_at: '2026-12-12T00:00:00Z' }
    const admin = viewer({ is_admin: true })
    expect(format_profile_row(null, user, 7)).toMatchObject({ is_online: null, last_seen_at: null })
    expect(format_profile_row(admin, user, 7)).toMatchObject({ is_online: null, last_seen_at: null })
    expect(format_profile_row(admin, user, 7)).not.toHaveProperty('social_privacy')
    const own = format_profile_row(viewer({ id: 7 }), user, 7)
    expect(own).toMatchObject({ is_online: true, last_seen_at: user.last_seen_at })
    expect(own).not.toHaveProperty('social_privacy')
    expect(format_profile_row(admin, { ... user, shared_since: new Date('2026-12-13') }, 7)).toMatchObject({ is_online: null, last_seen_at: null })
    expect(format_profile_row(admin, { ... user, shared_since: new Date('2026-12-11') }, 7)).toMatchObject({ is_online: true, last_seen_at: user.last_seen_at })
  })

  it('exposes the verification note only while the account is verified, including legacy rows', () => {
    const user = { ... row, is_verified: 0, verified_note: '旧认证说明' }
    expect(format_profile_row(null, user, user.id).verified_note).toBeNull()
    expect(format_profile_row(null, { ... user, is_verified: 1 }, user.id).verified_note).toBe('旧认证说明')
  })

  it('reads another account\'s sessions and revokes them only at the full management level', async () => {
    const admin = viewer({ is_admin: true })
    const { connection } = account_writes(admin)
    mocks.target.mockReset().mockResolvedValue({ auth_user: admin, target_id: 7 })
    mocks.sessions.mockReset().mockResolvedValue({ records: [] })
    mocks.execute.mockReset().mockResolvedValueOnce([{}]).mockResolvedValueOnce([[{ user_id: 7 }]])
    const event = { context: {} } as H3Event
    const caller = profile_router.createCaller({ event })
    await caller.getSessions({ operate_for: 7 })
    expect(mocks.execute).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('INSERT INTO action_access_audit'), [1, '7', 'session_query', 168, null])
    expect(mocks.audit).not.toHaveBeenCalled()
    expect(mocks.target).toHaveBeenLastCalledWith(event, 7, 'full')
    expect(mocks.sessions).toHaveBeenCalledWith(7, null)
    await caller.forceLogoutSession({ id: 3, operate_for: 7 })
    expect(mocks.audit).toHaveBeenCalledExactlyOnceWith('admin.force_logout_session', 1, 7, expect.any(Function))
    expect(mocks.target).toHaveBeenLastCalledWith(event, 7)
    expect(mocks.logout).toHaveBeenLastCalledWith(3, connection)
  })

  it('does not release a session list when the audit fails, and never audits a self read', async () => {
    const auth_user = viewer({ is_admin: true })
    const caller = profile_router.createCaller({ event: { context: {} } as H3Event })
    mocks.target.mockResolvedValue({ auth_user, target_id: 7 })
    const records = [{ device: 'private device', ip: '192.0.2.1' }]
    mocks.sessions.mockResolvedValue({ records })
    mocks.execute.mockReset().mockRejectedValueOnce(new Error('audit unavailable'))
    await expect(caller.getSessions({ operate_for: 7 })).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' })
    expect(mocks.execute).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('INSERT INTO action_access_audit'), [1, '7', 'session_query', 168, null])
    mocks.target.mockResolvedValue({ auth_user, target_id: auth_user.id })
    await expect(caller.getSessions()).resolves.toEqual({ records })
    await expect(caller.getSessions({ operate_for: auth_user.id })).resolves.toEqual({ records })
    expect(mocks.sessions).toHaveBeenLastCalledWith(auth_user.id, auth_user.session_id)
    expect(mocks.execute).toHaveBeenCalledOnce()
  })

  it.each([false, true])('refuses to revoke the calling session and allows another session (admin=%s)', async (is_admin) => {
    const actor = viewer({ is_admin })
    const { connection } = account_writes(actor, actor.id)
    mocks.audit.mockClear()
    mocks.target.mockResolvedValue({ auth_user: actor, target_id: actor.id })
    mocks.execute.mockResolvedValue([[{ user_id: actor.id }]])
    mocks.logout.mockClear()
    mocks.publish.mockClear()
    const caller = profile_router.createCaller({ event: { context: {} } as H3Event })

    await expect(caller.forceLogoutSession({ id: actor.session_id })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    expect(mocks.logout).not.toHaveBeenCalled()
    expect(mocks.publish).not.toHaveBeenCalled()

    const other_session_id = 12
    await caller.forceLogoutSession({ id: other_session_id })
    expect(mocks.logout).toHaveBeenCalledExactlyOnceWith(other_session_id, connection)
    expect(mocks.audit).not.toHaveBeenCalled()
  })
})

describe('profile changes', () => {
  const event = { context: {} } as H3Event
  const caller = profile_router.createCaller({ event })
  const phone = { new_phone: '13900000001', old_otp: '245692', new_otp: '927482' }
  const password = { new_password: 'Changed!953', confirm_new_password: 'Changed!953' }

  function use_admin(id: number, authorized = true) {
    const admin = { ... owner, id, is_admin: true }
    mocks.user.mockResolvedValue(admin)
    const { connection, state } = account_writes(admin)
    state.is_admin = authorized
    return { admin, connection, state }
  }

  beforeEach(() => {
    vi.resetAllMocks()
    mocks.user.mockResolvedValue(owner)
    account_writes(owner)
    mocks.execute.mockResolvedValue([{ affectedRows: 1 }])
    mocks.check_otp.mockImplementation(async ({ phone: number, code }) => {
      if (! ((number === owner.phone && code === phone.old_otp) || (number === phone.new_phone && code === phone.new_otp)))
        throw new ApiError(400, 'Invalid code')
    })
  })

  it.each(['old_otp', 'new_otp'] as const)('requires a valid %s before changing the phone', async (field) => {
    await expect(caller.changePhone({ ... phone, [field]: '000000' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('rejects a setup form opened for a different user, even if the current user also has a setup proof', async () => {
    mocks.has_password_setup_proof.mockReturnValue(true)
    await expect(caller.setInitialPassword({ ... password, expected_user_id: 71 })).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(mocks.getConnection).not.toHaveBeenCalled()
    expect(mocks.clear_password_setup_proof).not.toHaveBeenCalled()
  })

  it('does not apply a verified phone or password change after the owner session ends', async () => {
    const { state, connection } = account_writes(owner)
    mocks.check_otp.mockImplementation(async () => {
      state.logged_out = true
    })
    await expect(caller.changePhone(phone)).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
    await expect(caller.changePasswordByOtp({ ... password, otp: phone.old_otp })).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
    expect(connection.rollback).toHaveBeenCalledTimes(2)
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(mocks.publish).not.toHaveBeenCalled()
  })

  it('refuses a number already in use and accepts an available number after verifying both codes', async () => {
    mocks.execute.mockRejectedValueOnce({ code: 'ER_DUP_ENTRY' })
    await expect(caller.changePhone(phone)).rejects.toMatchObject({ code: 'CONFLICT', message: '新手机号已被使用' })
    expect(mocks.publish).not.toHaveBeenCalled()

    mocks.check_otp.mockClear()
    await caller.changePhone(phone)
    expect(mocks.check_otp.mock.calls).toEqual([
      [{ phone: owner.phone, code: phone.old_otp }],
      [{ phone: phone.new_phone, code: phone.new_otp }],
    ])
    expect(mocks.execute).toHaveBeenLastCalledWith('UPDATE users SET phone = ? WHERE id = ? AND is_banned = 0 AND phone = ?', [phone.new_phone, owner.id, owner.phone])
  })

  it('requires the owner\'s SMS code to set a password without the old password', async () => {
    await expect(caller.changePasswordByOtp({ ... password, otp: '000000' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    expect(mocks.execute).not.toHaveBeenCalled()
    await caller.changePasswordByOtp({ ... password, otp: phone.old_otp })
    expect(mocks.execute).toHaveBeenCalledExactlyOnceWith('UPDATE users SET password_hash = ? WHERE id = ? AND is_banned = 0 AND phone = ?', [expect.any(String), owner.id, owner.phone])
    expect(await verify_password(password.new_password, mocks.execute.mock.calls[0]![1][0])).toBe(true)
  })

  it.each([
    { phone: '13900000009', is_banned: 0 },
    { phone: owner.phone, is_banned: 1 },
  ])('rejects both SMS edits when the verified phone or account is stale ($phone, $is_banned)', async (current) => {
    using users = new DatabaseSync(':memory:')
    users.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, phone TEXT, is_banned INTEGER, password_hash TEXT)')
    users.prepare('INSERT INTO users VALUES (7, ?, ?, NULL)').run(current.phone, current.is_banned)
    mocks.execute.mockImplementation(async (sql: string, params: string[]) => [{ affectedRows: users.prepare(sql).run(... params).changes }])
    await expect(caller.changePhone(phone)).rejects.toMatchObject({ code: 'CONFLICT' })
    await expect(caller.changePasswordByOtp({ ... password, otp: phone.old_otp })).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(users.prepare('SELECT * FROM users WHERE id = 7').get()).toMatchObject({ ... current, password_hash: null })
    expect(mocks.publish).not.toHaveBeenCalled()
  })

  it.each(['unchanged', 'reset', 'banned'])('checks the exact verified hash and ban state before changing a password (%s)', async (state) => {
    const old_password = 'OldPassword#62'
    const old_hash = await hash_password(old_password)
    using users = new DatabaseSync(':memory:')
    users.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, is_banned INTEGER, password_hash TEXT COLLATE NOCASE)')
    users.prepare('INSERT INTO users VALUES (7, 0, ?)').run(old_hash)
    const current_hash = state === 'reset' ? old_hash.toUpperCase() : old_hash
    mocks.execute.mockImplementation(async (sql: string, params: string[]) => {
      if (sql.startsWith('SELECT')) {
        const rows = users.prepare(sql).all(... params)
        users.prepare('UPDATE users SET password_hash = ?, is_banned = ? WHERE id = 7').run(current_hash, Number(state === 'banned'))
        return [rows]
      }
      const update = users.prepare(sql.replace('CAST(password_hash AS BINARY)', 'password_hash COLLATE BINARY'))
      return [{ affectedRows: update.run(... params).changes }]
    })
    const run = caller.changePassword({ ... password, old_password })
    const read = users.prepare('SELECT password_hash FROM users WHERE id = 7')
    if (state === 'unchanged') {
      await run
      expect(await verify_password(password.new_password, read.get()!.password_hash as string)).toBe(true)
      expect(mocks.publish).toHaveBeenCalledOnce()
    }
    else {
      await expect(run).rejects.toMatchObject({ code: 'CONFLICT' })
      expect(read.get()!.password_hash).toBe(current_hash)
      expect(mocks.publish).not.toHaveBeenCalled()
    }
  })

  it('requires proof from SMS login before setting an initial password', async () => {
    mocks.has_password_setup_proof.mockReturnValue(false)
    await expect(caller.setInitialPassword({ ... password, expected_user_id: owner.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(mocks.has_password_setup_proof).toHaveBeenCalledWith(event, owner.phone)
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('sets a password once without another SMS and preserves all bytes', async () => {
    mocks.has_password_setup_proof.mockReturnValue(true)
    using users = new DatabaseSync(':memory:')
    users.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, phone TEXT, is_banned INTEGER, password_hash TEXT);
      INSERT INTO users VALUES (7, '13800000007', 0, NULL);`)
    mocks.execute.mockImplementation(async (sql: string, params: string[]) => [{ affectedRows: users.prepare(sql).run(... params).changes }])
    const prefix = '春风夏雨秋月冬雪'.repeat(3)
    const new_password = `${prefix}山`
    await caller.setInitialPassword({ expected_user_id: owner.id, new_password, confirm_new_password: new_password })
    await expect(caller.setInitialPassword({ ... password, expected_user_id: owner.id })).rejects.toMatchObject({ code: 'CONFLICT' })
    const row = users.prepare('SELECT password_hash FROM users WHERE id = 7').get()
    expect(await verify_password(new_password, row!.password_hash as string)).toBe(true)
    expect(await verify_password(`${prefix}海`, row!.password_hash as string)).toBe(false)
    expect(mocks.check_otp).not.toHaveBeenCalled()
    expect(mocks.clear_password_setup_proof).toHaveBeenCalledExactlyOnceWith(event)
  })

  it('rechecks the administrator after the upload and only cleans up the rejected new avatar', async () => {
    const { admin, state, connection } = use_admin(99)
    mocks.target.mockResolvedValue({ auth_user: admin, target_id: owner.id })
    const form = new FormData()
    form.append('operate_for', String(owner.id))
    form.append('avatar', new Blob(['new'], { type: 'image/png' }), 'photo.png')
    mocks.put_object.mockImplementation(async () => {
      state.is_admin = false
      return 'new-etag'
    })
    await expect(caller.uploadAvatar(form)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith(mocks.put_object.mock.calls[0]![0])
    await expect(caller.deleteAvatar({ operate_for: owner.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(caller.updateBirthday({ operate_for: owner.id, birthday: '2000-02-03' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(caller.forceLogoutSession({ operate_for: owner.id, id: 7 })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(connection.rollback).toHaveBeenCalledTimes(4)
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(mocks.logout).not.toHaveBeenCalled()
    expect(mocks.publish).not.toHaveBeenCalled()
  })

  it('does not remove either avatar when the commit response is lost', async () => {
    const { connection } = account_writes(owner)
    connection.commit.mockRejectedValueOnce(new Error('commit response lost'))
    const form = new FormData()
    form.append('avatar', new Blob(['new'], { type: 'image/png' }), 'photo.png')
    mocks.execute.mockResolvedValueOnce([[{ avatar_file: 'old.png' }]])
    mocks.put_object.mockResolvedValue('new-etag')
    await expect(upload_profile_avatar(owner, owner.id, form)).rejects.toThrow('commit response lost')
    expect(mocks.remove).not.toHaveBeenCalled()
    expect(mocks.publish).not.toHaveBeenCalled()
  })

  it('lets an administrator change another account\'s credentials, birthday and avatar', async () => {
    const { admin, connection } = use_admin(99)
    mocks.target.mockResolvedValue({ auth_user: admin, target_id: owner.id })
    await caller.resetPasswordFor({ operate_for: owner.id, ... password })
    expect(mocks.execute).toHaveBeenLastCalledWith('UPDATE users SET password_hash = ? WHERE id = ?', [expect.any(String), owner.id])
    expect(await verify_password(password.new_password, mocks.execute.mock.calls[0]![1][0])).toBe(true)
    await caller.changePhoneFor({ operate_for: owner.id, new_phone: phone.new_phone })
    expect(mocks.execute).toHaveBeenLastCalledWith('UPDATE users SET phone = ? WHERE id = ?', [phone.new_phone, owner.id])
    expect(mocks.check_otp).not.toHaveBeenCalled()
    expect(connection.commit).toHaveBeenCalledTimes(2)
    expect(connection.commit).toHaveBeenCalledBefore(mocks.publish)

    const birthday = '2000-02-03T00:00:00.000Z'
    await caller.updateBirthday({ operate_for: owner.id, birthday })
    expect(mocks.target).toHaveBeenCalledExactlyOnceWith(event, owner.id)
    expect(mocks.execute).toHaveBeenLastCalledWith('UPDATE users SET birthday = ? WHERE id = ?', [new Date(birthday), owner.id])

    const form = new FormData()
    form.append('operate_for', String(owner.id))
    form.append('avatar', new Blob(['image'], { type: 'image/png' }), 'photo.png')
    mocks.put_object.mockResolvedValue('new-etag')
    mocks.execute.mockResolvedValueOnce([[{ avatar_file: null }]])
    mocks.target.mockClear()
    await caller.uploadAvatar(form)
    expect(mocks.target).toHaveBeenCalledExactlyOnceWith(event, owner.id)
    expect(mocks.execute).toHaveBeenLastCalledWith(expect.stringContaining('UPDATE users SET avatar_file'), [expect.stringMatching(/^7-.*\.png$/), 'new-etag', owner.id])
    mocks.execute.mockResolvedValueOnce([[{ avatar_file: 'old.png' }]])
    await caller.deleteAvatar({ operate_for: owner.id })
    expect(mocks.audit.mock.calls).toEqual([
      'admin.reset_password', 'admin.change_phone', 'admin.update_birthday', 'admin.upload_avatar', 'admin.delete_avatar',
    ].map(action => [action, admin.id, owner.id, expect.any(Function)]))
  })

  it('audits privileged credential changes for self but not ordinary self-service edits', async () => {
    const { admin, connection } = use_admin(owner.id)
    mocks.target.mockResolvedValue({ auth_user: admin, target_id: admin.id })
    await caller.updateBirthday({ birthday: null })
    expect(mocks.audit).not.toHaveBeenCalled()
    mocks.execute.mockRejectedValueOnce({ code: 'ER_DUP_ENTRY' })
    await expect(caller.changePhoneFor({ operate_for: admin.id, new_phone: phone.new_phone })).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(mocks.audit).toHaveBeenCalledExactlyOnceWith('admin.change_phone', admin.id, admin.id, expect.any(Function))
    expect(connection.rollback).toHaveBeenCalledOnce()
    await caller.resetPasswordFor({ operate_for: admin.id, ... password })
    expect(connection.commit).toHaveBeenCalledTimes(2)
    expect(mocks.check_otp).not.toHaveBeenCalled()
  })

  it('refuses privileged changes when the administrator lost authority after the request began', async () => {
    const { connection } = use_admin(99, false)
    await expect(caller.changePhoneFor({ operate_for: owner.id, new_phone: phone.new_phone })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(caller.resetPasswordFor({ operate_for: owner.id, ... password })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(connection.rollback).toHaveBeenCalledTimes(2)
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(mocks.publish).not.toHaveBeenCalled()
  })
})

describe('upload_profile_avatar', () => {
  beforeEach(() => {
    mocks.put_object.mockReset()
    mocks.execute.mockReset()
    mocks.remove.mockReset()
    account_writes(owner)
    mocks.target.mockReset().mockResolvedValue({ auth_user: owner, target_id: 7 })
  })

  afterEach(() => vi.unstubAllGlobals())

  it('enforces the settings limit through the real route before reading or storing bytes', async () => {
    vi.stubGlobal('useRuntimeConfig', () => ({ public: {} }))
    mocks.put_object.mockResolvedValue('etag-new')
    mocks.execute.mockResolvedValueOnce([[{ avatar_file: null }]]).mockResolvedValueOnce([{}])
    const form = new FormData()
    form.append('avatar', new Blob([new Uint8Array(settings.app.avatar.maxSizeMb * 1024 ** 2 + 1)], { type: 'image/jpeg' }), 'avatar.jpg')
    const read = vi.spyOn(form.get('avatar') as Blob, 'arrayBuffer')
    const caller = profile_router.createCaller({ event: { context: {} } as H3Event })
    await expect(caller.uploadAvatar(form)).rejects.toMatchObject({ code: 'PAYLOAD_TOO_LARGE' })
    expect(read).not.toHaveBeenCalled()
    expect(mocks.put_object).not.toHaveBeenCalled()
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('rejects an avatar larger than the configured limit before writing to storage', async () => {
    const form = new FormData()
    form.append('avatar', new Blob([new Uint8Array(settings.app.avatar.maxSizeMb * 1024 ** 2 + 1)], { type: 'image/jpeg' }), 'avatar.jpg')
    const read = vi.spyOn(form.get('avatar') as Blob, 'arrayBuffer')

    await expect(upload_profile_avatar(owner, 7, form))
      .rejects.toMatchObject({ statusCode: 413 })
    expect(mocks.put_object).not.toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()
  })

  it('accepts the exact size limit through the real route', async () => {
    mocks.put_object.mockResolvedValue('etag-new')
    mocks.execute.mockResolvedValueOnce([[{ avatar_file: null }]]).mockResolvedValueOnce([{}])
    const form = new FormData()
    const limit = settings.app.avatar.maxSizeMb * 1024 ** 2
    form.append('avatar', new Blob([new Uint8Array(limit)], { type: 'image/png' }), 'avatar.png')
    const caller = profile_router.createCaller({ event: { context: {} } as H3Event })
    await expect(caller.uploadAvatar(form)).resolves.toBeUndefined()
    expect(mocks.put_object).toHaveBeenCalledOnce()
    expect(mocks.put_object.mock.calls[0]![1].length).toBe(limit)
  })

  it('publishes a new immutable avatar key and removes the previous avatar through OSS', async () => {
    mocks.put_object.mockResolvedValue('etag-new')
    mocks.execute.mockResolvedValueOnce([[{ avatar_file: '7.jpg' }]]).mockResolvedValueOnce([{}])
    const form = new FormData()
    form.append('avatar', new Blob(['image'], { type: 'image/png' }), 'avatar.png')
    await upload_profile_avatar(owner, 7, form)
    const key = mocks.put_object.mock.calls[0]![0]
    expect(key).toMatch(/^avatar\/7-[a-f0-9-]{36}\.png$/)
    expect(mocks.execute).toHaveBeenLastCalledWith(expect.stringContaining('UPDATE users'), [key.slice('avatar/'.length), 'etag-new', 7])
    expect(mocks.remove).toHaveBeenCalledWith('avatar/7.jpg')
    expect(mocks.put_object.mock.invocationCallOrder[0]).toBeLessThan(mocks.execute.mock.invocationCallOrder[1]!)
  })
})
