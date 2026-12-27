import type { H3Event } from 'h3'
import type { SQLInputValue } from 'node:sqlite'
import { DatabaseSync } from 'node:sqlite'
import { hash_password, verify_password } from '@server/lib/password'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  registration_answer: vi.fn(),
  config: {
    thirdsword: null as { appId: string, proofKey: string } | null,
    app: {
      auth: {
        jwt: { secret: 'unit-test-secret-with-at-least-32-characters', expiresInDays: 30 },
      },
    },
  },
  db: { execute: vi.fn(), getConnection: vi.fn() },
  reserve: vi.fn(),
  complete: vi.fn(),
  captcha: { verify_captcha: vi.fn() },
  sms: { send_otp_sms: vi.fn(), check_otp_sms: vi.fn() },
  session_lib: {
    sign_auth_token: vi.fn(),
    make_token_hash: vi.fn(),
    set_auth_token_cookie: vi.fn(),
    clear_auth_token_cookie: vi.fn(),
    clear_password_setup_proof: vi.fn(),
    set_password_setup_proof: vi.fn(),
  },
  sessions: { create_login_session: vi.fn(), logout_current_session: vi.fn() },
  guards: { require_auth_user: vi.fn() },
  sync: { publish_refresh: vi.fn() },
  log: { log_error: vi.fn(), error_fields: vi.fn(() => ({})) },
}))

vi.mock('@config/loader', () => ({ runtime_config: () => mocks.config }))
vi.mock('@server/lib/db', () => ({ db: mocks.db }))
vi.mock('./actions.service', () => ({ execute_action: async (input: unknown, run: (complete: () => void) => Promise<unknown>) => {
  await mocks.reserve(input)
  return run(mocks.complete)
}, record_registration_answer: mocks.registration_answer, preview_sms: vi.fn().mockResolvedValue(null) }))
vi.mock('@server/lib/captcha', () => mocks.captcha)
vi.mock('@server/lib/sms', () => mocks.sms)
vi.mock('@server/lib/log', () => mocks.log)
vi.mock('@server/lib/session', () => mocks.session_lib)
vi.mock('@server/services/session.service', () => mocks.sessions)
vi.mock('@server/services/auth-guards.service', () => mocks.guards)
vi.mock('@server/lib/sync', async importOriginal => ({
  ... (await importOriginal<typeof import('@server/lib/sync')>()),
  publish_refresh: mocks.sync.publish_refresh,
}))

const {
  get_otp_cooldown,
  login_with_password,
  login_with_phone,
  logout_user,
  register_user,
  send_otp_for_request,
} = await import('@server/services/auth.service')

const DEVICE = 'device-a'
const PHONE = '13800138000'
const issued = {
  id: 7,
  username: 'tester',
  phone: PHONE,
  avatar_file: null,
  avatar_version: null,
  is_verified: 1,
  is_admin: 0,
  needs_password_setup: false,
}

function create_event() {
  return { context: {} } as unknown as H3Event
}

function create_device_context() {
  return { login_ip: '203.0.113.1', last_seen_ip: '203.0.113.1', user_agent: 'vitest' }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-09-11T08:00:00Z'))
  vi.clearAllMocks()
  mocks.captcha.verify_captcha.mockResolvedValue(undefined)
  mocks.sms.send_otp_sms.mockResolvedValue(undefined)
  mocks.sms.check_otp_sms.mockResolvedValue(undefined)
  mocks.session_lib.sign_auth_token.mockReturnValue({ token: 'issued-token', exp: 1_900_000_000 })
  mocks.session_lib.make_token_hash.mockResolvedValue('token-hash')
  mocks.sessions.create_login_session.mockResolvedValue(issued)
  mocks.guards.require_auth_user.mockResolvedValue({
    id: 7,
    session_id: 11,
    username: 'tester',
    phone: PHONE,
    avatar_file: null,
    is_verified: true,
    is_admin: false,
  })
})

afterEach(() => {
  vi.useRealTimers()
})

it('only publishes keyed local channels on preview', async () => {
  const result = await get_otp_cooldown({ device_id: DEVICE, phone: PHONE })
  expect(result.channels.phone).toMatch(/^otp_cooldown:v1\.[\w-]{22}$/)
  expect(result.channels.identity).toMatch(/^otp_cooldown_by_identity:v1\.[\w-]{22}$/)
  expect(JSON.stringify(result)).not.toContain(PHONE)
  expect(JSON.stringify(result)).not.toContain(DEVICE)
  expect(mocks.reserve).not.toHaveBeenCalled()
})
it('does not broadcast or send after a denied reservation', async () => {
  mocks.reserve.mockRejectedValueOnce(new Error('limited'))
  await expect(send_otp_for_request(create_event(), { phone: PHONE, purpose: 'login' }, DEVICE)).rejects.toThrow('limited')
  expect(mocks.sms.send_otp_sms).not.toHaveBeenCalled()
  expect(mocks.sync.publish_refresh).not.toHaveBeenCalled()
})

describe('send_otp_for_request', () => {
  const captcha = { turnstile_token: 'verified' }

  it('verifies the captcha before doing anything else', async () => {
    mocks.captcha.verify_captcha.mockRejectedValue(new Error('captcha rejected'))

    await expect(send_otp_for_request(create_event(), { ... captcha, phone: PHONE, purpose: 'login' }, DEVICE))
      .rejects.toThrow('captcha rejected')

    expect(mocks.captcha.verify_captcha).toHaveBeenCalledWith({ ... captcha, phone: PHONE, purpose: 'login' }, 'sms_login')
    expect(mocks.sms.send_otp_sms).not.toHaveBeenCalled()
  })

  it('sends to the phone in the request for a public purpose', async () => {
    await send_otp_for_request(create_event(), { ... captcha, phone: PHONE, purpose: 'login' }, DEVICE)

    expect(mocks.guards.require_auth_user).not.toHaveBeenCalled()
    expect(mocks.sms.send_otp_sms).toHaveBeenCalledWith({ phone: PHONE, out_id: expect.any(String) })
  })

  it.each(['change_password', 'verify_old_phone'] as const)('ignores the request body and targets the signed-in phone for %s', async (purpose) => {
    await send_otp_for_request(create_event(), { ... captcha, phone: '13900139000', purpose }, DEVICE)
    expect(mocks.reserve).toHaveBeenCalledWith(expect.objectContaining({ purpose, actor_user_id: 7 }))

    expect(mocks.guards.require_auth_user).toHaveBeenCalled()
    expect(mocks.sms.send_otp_sms).toHaveBeenCalledWith({ phone: PHONE, out_id: expect.any(String) })
  })

  it('rejects an invalid phone before calling the provider', async () => {
    await expect(send_otp_for_request(create_event(), { ... captcha, phone: '12345', purpose: 'login' }, DEVICE)).rejects.toThrow()

    expect(mocks.sms.send_otp_sms).not.toHaveBeenCalled()
  })

  it('broadcasts both cooldown resources so every tab settles its timer', async () => {
    await send_otp_for_request(create_event(), { ... captcha, phone: PHONE, purpose: 'login' }, DEVICE)

    expect(mocks.sync.publish_refresh).toHaveBeenCalledWith({ resource: `otp_cooldown:${PHONE}` })
    expect(mocks.sync.publish_refresh).toHaveBeenCalledWith({ resource: `otp_cooldown_by_identity:${DEVICE}` })
  })

  it('broadcasts reserved cooldown even when the SMS provider fails', async () => {
    mocks.sms.send_otp_sms.mockRejectedValue(new Error('provider timeout'))

    await expect(send_otp_for_request(create_event(), { phone: PHONE, purpose: 'login' }, DEVICE)).rejects.toThrow('provider timeout')

    expect(mocks.sync.publish_refresh).toHaveBeenCalledWith({ resource: `otp_cooldown:${PHONE}` })
    expect(mocks.sync.publish_refresh).toHaveBeenCalledWith({ resource: `otp_cooldown_by_identity:${DEVICE}` })
  })
})

describe('login_with_password token issuance', () => {
  const payload = { username_or_phone: 'tester', password: 'secret' }

  async function use_accounts(database: DatabaseSync, accounts: { id: number, username: string, phone: string, password: string, banned?: boolean }[]) {
    database.exec(`CREATE TABLE users (
      id INTEGER PRIMARY KEY, username TEXT NOT NULL, phone TEXT NOT NULL,
      password_hash TEXT NOT NULL, is_banned INTEGER NOT NULL,
      avatar_file TEXT, avatar_version TEXT, is_verified INTEGER DEFAULT 0,
      is_admin INTEGER DEFAULT 0, permissions TEXT
    )`)
    const insert = database.prepare('INSERT INTO users (id, username, phone, password_hash, is_banned) VALUES (?, ?, ?, ?, ?)')
    for (const account of accounts)
      insert.run(account.id, account.username, account.phone, await hash_password(account.password), Number(account.banned ?? false))
    mocks.db.execute.mockImplementation(async (sql: string, params: SQLInputValue[] = []) => [database.prepare(sql).all(... params), []])
    mocks.sessions.create_login_session.mockImplementation(async (id: number) => database.prepare('SELECT * FROM users WHERE id = ?').get(id))
  }

  function use_collision(database: DatabaseSync, banned = false) {
    // Exact equality reproduces the two matching accounts without depending on
    // MySQL's full-width/half-width collation in this isolated SQLite fixture.
    return use_accounts(database, [
      { id: 1, username: PHONE, phone: '13900138001', password: 'legacy-password' },
      { id: 7, username: 'phone-owner', phone: PHONE, password: 'phone-password', banned },
    ])
  }

  function use_user(password_hash: string | null, overrides: Record<string, unknown> = {}) {
    mocks.db.execute.mockResolvedValue([[{ id: 7, phone: PHONE, password_hash, is_banned: 0, ... overrides }], []])
  }

  it('rejects an unknown account without touching the session tables', async () => {
    mocks.db.execute.mockResolvedValue([[], []])

    await expect(login_with_password(create_event(), payload, create_device_context(), DEVICE))
      .rejects.toMatchObject({ statusCode: 401, message: '用户名或密码错误' })

    expect(mocks.sessions.create_login_session).not.toHaveBeenCalled()
  })

  it('rejects a disabled account before comparing the password', async () => {
    use_user('irrelevant', { is_banned: 1 })

    await expect(login_with_password(create_event(), payload, create_device_context(), DEVICE))
      .rejects.toMatchObject({ statusCode: 401, message: '账号已被禁用' })

    expect(mocks.sessions.create_login_session).not.toHaveBeenCalled()
  })

  it('rejects a wrong password', async () => {
    use_user(await hash_password('another-secret'))

    await expect(login_with_password(create_event(), payload, create_device_context(), DEVICE))
      .rejects.toMatchObject({ statusCode: 401, message: '用户名或密码错误' })

    expect(mocks.sessions.create_login_session).not.toHaveBeenCalled()
  })

  it('directs accounts with no password to phone login without creating a session', async () => {
    use_user(null)

    await expect(login_with_password(create_event(), payload, create_device_context(), DEVICE))
      .rejects.toMatchObject({ statusCode: 400, message: '尚未设置密码，请使用手机号验证码登录' })

    expect(mocks.sessions.create_login_session).not.toHaveBeenCalled()
  })

  it('issues a cookie-backed session and never returns the token in the body', async () => {
    const password_hash = await hash_password('secret')
    use_user(password_hash)

    const result = await login_with_password(create_event(), payload, create_device_context(), DEVICE)

    expect(mocks.complete).toHaveBeenCalledWith({ result_user_id: 7 })
    expect(mocks.session_lib.sign_auth_token).toHaveBeenCalledWith(7)
    // The stored generation must be the hash of the token in the cookie, so the
    // next request can find it.
    expect(mocks.sessions.create_login_session).toHaveBeenCalledWith(
      7,
      { hash: 'token-hash', exp: 1_900_000_000 },
      DEVICE,
      expect.objectContaining({ user_agent: 'vitest' }),
      { phone: PHONE, password_hash },
    )
    expect(mocks.session_lib.set_auth_token_cookie).toHaveBeenCalledWith(expect.anything(), 'issued-token')
    expect(mocks.sync.publish_refresh).toHaveBeenCalledWith({ resource: 'profile_sessions:7' })
    expect(result).toEqual({
      user: {
        id: 7,
        username: 'tester',
        phone: PHONE,
        avatar_file: null,
        avatar_version: null,
        is_verified: true,
        is_admin: false,
        permissions: [],
      },
    })
    expect(JSON.stringify(result)).not.toContain('issued-token')
  })

  it('does not issue a cookie or publish a login when the locked account rejects the verified credentials', async () => {
    use_user(await hash_password('secret'))
    mocks.sessions.create_login_session.mockRejectedValueOnce(new Error('account changed'))
    await expect(login_with_password(create_event(), payload, create_device_context(), DEVICE)).rejects.toThrow('account changed')
    expect(mocks.session_lib.set_auth_token_cookie).not.toHaveBeenCalled()
    expect(mocks.sync.publish_refresh).not.toHaveBeenCalled()
  })

  it('logs in the phone owner when a historical username matches the same identifier', async () => {
    using users = new DatabaseSync(':memory:')
    await use_collision(users)

    const result = await login_with_password(create_event(), { username_or_phone: PHONE, password: 'phone-password' }, create_device_context(), DEVICE)

    expect(result.user).toMatchObject({ id: 7, username: 'phone-owner', phone: PHONE })
    expect(mocks.sessions.create_login_session).toHaveBeenCalledExactlyOnceWith(7, expect.any(Object), DEVICE, expect.any(Object), { phone: PHONE, password_hash: expect.any(String) })
  })

  it.each([false, true])('never falls back to a colliding username when the phone owner rejects login (banned=%s)', async (banned) => {
    using users = new DatabaseSync(':memory:')
    await use_collision(users, banned)

    await expect(login_with_password(create_event(), { username_or_phone: PHONE, password: 'legacy-password' }, create_device_context(), DEVICE))
      .rejects.toMatchObject({ statusCode: 401, message: banned ? '账号已被禁用' : '用户名或密码错误' })
    expect(mocks.db.execute).toHaveBeenCalledTimes(1)
    expect(mocks.sessions.create_login_session).not.toHaveBeenCalled()
    expect(mocks.session_lib.sign_auth_token).not.toHaveBeenCalled()
  })

  it.each(['ordinary-user', '42', '４２', PHONE])('still accepts a username-only match for %s', async (username) => {
    using users = new DatabaseSync(':memory:')
    await use_accounts(users, [{ id: 1, username, phone: '13900138001', password: 'legacy-password' }])

    const result = await login_with_password(create_event(), { username_or_phone: username, password: 'legacy-password' }, create_device_context(), DEVICE)

    expect(result.user).toMatchObject({ id: 1, username, phone: '13900138001' })
    expect(mocks.sessions.create_login_session).toHaveBeenCalledExactlyOnceWith(1, expect.any(Object), DEVICE, expect.any(Object), { phone: '13900138001', password_hash: expect.any(String) })
  })
})

describe('register_user token issuance', () => {
  const payload = { terms: { accepted: true as const, version_id: '1', content_hash: 'a'.repeat(64), submission_id: '10000000-0000-4000-8000-000000000001' }, username: 'newbie', phone: PHONE, password: 'secret', otp: '123456' }

  const terms = { id: '1', policy_id: '1', content_hash: payload.terms.content_hash }
  beforeEach(() => {
    mocks.db.execute.mockResolvedValueOnce([[terms]])
  })

  it('rejects an obsolete version before security checks, quota or OTP use', async () => {
    await expect(register_user(create_event(), { ... payload, terms: { ... payload.terms, version_id: '2' } }, create_device_context(), DEVICE)).rejects.toMatchObject({ statusCode: 409 })
    expect(mocks.captcha.verify_captcha).not.toHaveBeenCalled()
    expect(mocks.reserve).not.toHaveBeenCalled()
    expect(mocks.sms.check_otp_sms).not.toHaveBeenCalled()
    expect(mocks.db.getConnection).not.toHaveBeenCalled()
  })

  it('only reads the current agreement before captcha, without spending the code', async () => {
    mocks.captcha.verify_captcha.mockRejectedValue(new Error('captcha rejected'))
    const input = { ... payload, turnstile_token: 'verified' }

    await expect(register_user(create_event(), input, create_device_context(), DEVICE)).rejects.toThrow('captcha rejected')

    expect(mocks.captcha.verify_captcha).toHaveBeenCalledWith(input, 'register')
    expect(mocks.sms.check_otp_sms).not.toHaveBeenCalled()
    expect(mocks.db.execute).toHaveBeenCalledTimes(1)
    expect(mocks.db.execute).toHaveBeenCalledWith(expect.stringContaining('JOIN content_versions'), ['terms'])
    expect(mocks.db.getConnection).not.toHaveBeenCalled()
  })

  it('refuses a duplicate username or phone and leaves no session behind', async () => {
    mocks.db.execute.mockResolvedValue([[{ id: 9 }], []])

    await expect(register_user(create_event(), payload, create_device_context(), DEVICE))
      .rejects.toMatchObject({ statusCode: 409, message: '用户名或手机号已存在' })

    expect(mocks.sessions.create_login_session).not.toHaveBeenCalled()
  })

  it('returns a conflict if a concurrent registration claims the name after the initial check', async () => {
    const connection = {
      beginTransaction: vi.fn(), commit: vi.fn(), rollback: vi.fn(), release: vi.fn(),
      execute: mocks.db.execute,
    }
    mocks.db.getConnection.mockResolvedValueOnce(connection)
    mocks.db.execute.mockImplementation(async (sql: string) => {
      if (sql.includes('INSERT INTO users'))
        throw Object.assign(new Error('duplicate'), { code: 'ER_DUP_ENTRY' })
      return sql.includes('FROM policies') ? [[terms]] : [[]]
    })
    await expect(register_user(create_event(), payload, create_device_context(), DEVICE))
      .rejects.toMatchObject({ statusCode: 409, message: '用户名或手机号已存在' })
    expect(connection.rollback).toHaveBeenCalledOnce()
    expect(connection.commit).not.toHaveBeenCalled()
    expect(mocks.registration_answer).not.toHaveBeenCalled()
    expect(mocks.sessions.create_login_session).not.toHaveBeenCalled()
  })

  it('commits the account, acceptance and linked action before issuing a session', async () => {
    const commit = vi.fn()
    const connection = {
      beginTransaction: vi.fn(), commit, rollback: vi.fn(), release: vi.fn(),
      execute: mocks.db.execute, query: vi.fn().mockResolvedValue([[{ id: '3' }]]),
    }
    mocks.db.getConnection.mockResolvedValueOnce(connection)
    mocks.sessions.create_login_session.mockResolvedValueOnce({ ... issued, id: 77, username: 'newbie', is_verified: 0 })
    mocks.db.execute.mockImplementation(async (sql: string) => {
      if (String(sql).includes('SELECT id FROM users')) {
        return [[], []]
      }
      if (sql.includes('FROM policies'))
        return [[terms]]
      if (String(sql).includes('INSERT INTO users')) {
        return [{ insertId: 77, affectedRows: 1 }, []]
      }
      return [[{
        id: 77,
        username: 'newbie',
        phone: PHONE,
        avatar_file: null,
        avatar_version: null,
        is_verified: 0,
        is_admin: 0,
      }], []]
    })

    const result = await register_user(create_event(), payload, create_device_context(), DEVICE)

    expect(mocks.registration_answer).toHaveBeenCalledExactlyOnceWith(connection, 77, '3')
    expect(mocks.registration_answer).toHaveBeenCalledBefore(commit)
    expect(mocks.sms.check_otp_sms).toHaveBeenCalledWith({ phone: PHONE, code: '123456' })
    expect(mocks.complete).toHaveBeenCalledWith({ result_user_id: 77 })
    expect(result).toMatchObject({ user: { id: 77, is_verified: false } })

    expect(mocks.db.execute).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO account_policy_decisions'), [77, '1', '1', 'accepted', 'registration', payload.terms.submission_id])
    expect(commit).toHaveBeenCalledBefore(mocks.sessions.create_login_session)
    const insert = mocks.db.execute.mock.calls.find(call => String(call[0]).includes('INSERT INTO users'))!
    expect(mocks.sessions.create_login_session).toHaveBeenCalledWith(77, expect.any(Object), DEVICE, expect.any(Object), { phone: PHONE, password_hash: insert[1][2] })
    // Never store the plaintext password.
    expect(insert[1]?.[2]).not.toBe('secret')
    expect(String(insert[1]?.[2])).toMatch(/^\$argon2id\$/)
    expect(await verify_password(payload.password, insert[1]?.[2])).toBe(true)
  })
})

describe('login_with_phone token issuance', () => {
  const payload = { phone: PHONE, otp: '123456' }

  function use_phone_lookup(rows: Record<string, unknown>[]) {
    mocks.db.execute.mockResolvedValue([rows, []])
  }

  it('rejects a missing security ticket before consuming an OTP or creating a session', async () => {
    mocks.config.thirdsword = { appId: 'site_test', proofKey: 'b'.repeat(64) }
    try {
      await expect(login_with_phone(create_event(), payload, create_device_context(), DEVICE)).rejects.toMatchObject({ statusCode: 403 })
      expect(mocks.sms.check_otp_sms).not.toHaveBeenCalled()
      expect(mocks.sessions.create_login_session).not.toHaveBeenCalled()
    }
    finally {
      mocks.config.thirdsword = null
    }
  })

  it('charges login attempts before credential verification and never returns a device identifier', async () => {
    mocks.reserve.mockRejectedValueOnce(new Error('too many attempts'))
    await expect(login_with_phone(create_event(), payload, create_device_context(), DEVICE)).rejects.toThrow('too many attempts')
    expect(mocks.reserve).toHaveBeenCalledWith({ action: 'auth.login.phone', device_id: DEVICE, identification: 'disabled' })
    expect(mocks.sms.check_otp_sms).not.toHaveBeenCalled()
    use_phone_lookup([{ id: 7, is_banned: 0, password_hash: 'already-set' }])
    const result = await login_with_phone(create_event(), payload, create_device_context(), DEVICE)
    expect(mocks.complete).toHaveBeenCalledWith({ result_user_id: 7 })
    expect(result).not.toHaveProperty('identity_id')
    expect(result).not.toHaveProperty('observation_proof')
  })

  it('verifies the captcha before spending the code or looking the account up', async () => {
    mocks.captcha.verify_captcha.mockRejectedValue(new Error('captcha rejected'))
    const input = { ... payload, turnstile_token: 'verified' }

    await expect(login_with_phone(create_event(), input, create_device_context(), DEVICE)).rejects.toThrow('captcha rejected')

    expect(mocks.captcha.verify_captcha).toHaveBeenCalledWith(input, 'login_phone')
    expect(mocks.sms.check_otp_sms).not.toHaveBeenCalled()
    expect(mocks.db.execute).not.toHaveBeenCalled()
  })

  it('checks the code before looking the account up', async () => {
    mocks.sms.check_otp_sms.mockRejectedValue(new Error('验证码不正确'))

    await expect(login_with_phone(create_event(), payload, create_device_context(), DEVICE))
      .rejects.toThrow('验证码不正确')

    expect(mocks.sessions.create_login_session).not.toHaveBeenCalled()
  })

  it('rejects an unregistered phone without issuing a session', async () => {
    use_phone_lookup([])

    await expect(login_with_phone(create_event(), payload, create_device_context(), DEVICE))
      .rejects.toMatchObject({ statusCode: 401, message: '手机号未注册' })

    expect(mocks.sessions.create_login_session).not.toHaveBeenCalled()
  })

  it('rejects a disabled account', async () => {
    use_phone_lookup([{ id: 7, is_banned: 1 }])

    await expect(login_with_phone(create_event(), payload, create_device_context(), DEVICE))
      .rejects.toMatchObject({ statusCode: 401, message: '账号已被禁用' })

    expect(mocks.sessions.create_login_session).not.toHaveBeenCalled()
  })

  it('issues a cookie-backed session without returning the token', async () => {
    use_phone_lookup([{ id: 7, is_banned: 0, password_hash: 'already-set' }])

    const result = await login_with_phone(create_event(), payload, create_device_context(), DEVICE)

    expect(mocks.sms.check_otp_sms).toHaveBeenCalledWith({ phone: PHONE, code: '123456' })
    expect(mocks.session_lib.set_auth_token_cookie).toHaveBeenCalledWith(expect.anything(), 'issued-token')
    expect(mocks.sessions.create_login_session).toHaveBeenCalledWith(
      7,
      { hash: 'token-hash', exp: 1_900_000_000 },
      DEVICE,
      expect.objectContaining({ user_agent: 'vitest' }),
      { phone: PHONE },
    )
    expect(result).toEqual({
      user: {
        id: 7,
        username: 'tester',
        phone: PHONE,
        avatar_file: null,
        avatar_version: null,
        is_verified: true,
        is_admin: false,
        permissions: [],
      },
    })
    expect(JSON.stringify(result)).not.toContain('issued-token')
    expect(mocks.session_lib.set_password_setup_proof).not.toHaveBeenCalled()
  })

  it('flags a successful SMS login for a passwordless account and grants setup to that session', async () => {
    use_phone_lookup([{ id: 7, is_banned: 0 }])
    mocks.sessions.create_login_session.mockResolvedValueOnce({ ... issued, needs_password_setup: true })
    const event = create_event()

    const result = await login_with_phone(event, payload, create_device_context(), DEVICE)

    expect(result).toMatchObject({ user: { id: 7 }, needs_password_setup: true })
    expect(mocks.session_lib.set_password_setup_proof).toHaveBeenCalledExactlyOnceWith(event, 'issued-token', PHONE)
  })
})

describe('logout_user', () => {
  it('ends the session, clears the cookie and refreshes dependent clients', async () => {
    await logout_user(create_event(), {
      id: 7,
      session_id: 11,
      token_generation_id: 12,
      username: 'tester',
      phone: PHONE,
      avatar_file: null,
      is_verified: true,
      is_admin: false,
    })

    expect(mocks.sessions.logout_current_session).toHaveBeenCalledWith(11, 12)
    expect(mocks.session_lib.clear_auth_token_cookie).toHaveBeenCalled()
    expect(mocks.sync.publish_refresh).toHaveBeenCalledWith({ resource: 'profile_sessions:7' })
    expect(mocks.sync.publish_refresh).toHaveBeenCalledWith({ resource: 'auth_user:7' })
  })

  it('does not clear the new cookie or publish a logout for a reused session', async () => {
    mocks.sessions.logout_current_session.mockRejectedValueOnce(new Error('expired generation'))
    const actor = { ... issued, session_id: 11, token_generation_id: 12, is_admin: false, is_verified: true }
    await expect(logout_user(create_event(), actor)).rejects.toThrow('expired generation')
    expect(mocks.session_lib.clear_auth_token_cookie).not.toHaveBeenCalled()
    expect(mocks.session_lib.clear_password_setup_proof).not.toHaveBeenCalled()
    expect(mocks.sync.publish_refresh).not.toHaveBeenCalled()
  })
})
