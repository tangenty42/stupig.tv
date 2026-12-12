import { sign_device, verify_device } from '@server/lib/device-identity'
import { sign_auth_token } from '@server/lib/session'
import { createApp, defineEventHandler, getCookie, setCookie, toWebHandler } from 'h3'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'

const { identity, execute } = vi.hoisted(() => ({
  identity: { cookieName: 'test_device_id', cookieMaxAgeDays: 5, secret: 'a'.repeat(48), previousSecret: 'b'.repeat(48) },
  execute: vi.fn(),
}))
vi.mock('@config/loader', () => ({ runtime_config: () => ({ app: {
  identity,
  auth: { cookie: { tokenName: 'auth' }, jwt: { secret: 'c'.repeat(48), expiresInDays: 14 } },
} }) }))
vi.mock('@server/lib/db', () => ({ db: { execute } }))
vi.stubGlobal('defineEventHandler', defineEventHandler)
vi.stubGlobal('getCookie', getCookie)
vi.stubGlobal('setCookie', setCookie)
const middleware = (await import('./identity')).default
afterAll(() => vi.unstubAllGlobals())

const app = createApp()
app.use(middleware)
app.use(defineEventHandler(event => ({
  uuid: event.context.identity_token,
  hint: event.context.legacy_otp_identity?.uuid,
  auth: event.context.auth_user,
})))
const request = toWebHandler(app)
const uuid = 'aabbccdd-0000-4000-8000-000000000001'
const now = Date.parse('2026-12-12T12:00:00Z') / 1000
const lifetime = identity.cookieMaxAgeDays * 86400
const signed = sign_device(uuid, now, identity.secret)

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(now * 1000)
  execute.mockReset().mockResolvedValue([[]])
})
afterEach(() => {
  vi.useRealTimers()
})

async function visit(cookie = '') {
  const response = await request(new Request('https://example.test/', { headers: { cookie } }))
  const headers = response.headers.getSetCookie()
  const cookies = headers.map(line => line.split(';')[0]).join('; ')
  const data = await response.json() as { uuid: string, hint?: string, auth?: unknown }
  expect(data.auth).toBeUndefined()
  return { ... data, headers, cookies }
}

it('issues independent first cookies and returns only a stable UUID to services', async () => {
  const [first, parallel] = await Promise.all([visit(), visit()])
  expect(first.uuid).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/)
  expect(parallel.uuid).not.toBe(first.uuid)
  expect(first.headers[0]?.split('; ')).toEqual(expect.arrayContaining([
    `test_device_id=${sign_device(first.uuid, now, identity.secret)}`, 'Secure', 'HttpOnly', 'Path=/', 'SameSite=Lax', `Max-Age=${lifetime}`,
  ]))
  expect(await visit(first.cookies)).toMatchObject({ uuid: first.uuid, headers: [] })
})

it('rejects expired, future, altered and malformed values without treating them as legacy', async () => {
  for (const value of [
    signed.slice(0, - 1), `${signed}x`, signed.replace('v1', 'v2'), signed.replace(uuid, uuid.toUpperCase()),
    sign_device(uuid, now - lifetime, identity.secret), sign_device(uuid, now + 1, identity.secret),
    sign_device(uuid, now, 'unknown'), 'invalid', 'a'.repeat(4096), 'v1...!',
  ]) {
    const result = await visit(`test_device_id=${value}`)
    expect(result.uuid).not.toBe(uuid)
    expect(result.hint).toBeUndefined()
    expect(result.headers).toHaveLength(1)
  }
})

it('rotates only a verified previous key and preserves absolute expiry', async () => {
  const old = sign_device(uuid, now - 100, identity.previousSecret)
  const result = await visit(`test_device_id=${old}`)
  expect(result.uuid).toBe(uuid)
  expect(result.headers[0]).toContain(`Max-Age=${lifetime - 100}`)
  expect(result.cookies).toBe(`test_device_id=${sign_device(uuid, now - 100, identity.secret)}`)
  expect(verify_device(old, { ... identity, previousSecret: '' }, now, lifetime)).toBeUndefined()
})

it('retains a legacy UUID only with a valid JWT and a matching live session', async () => {
  const cookie = `test_device_id=${uuid}; auth=${sign_auth_token(7).token}`
  expect((await visit(`test_device_id=${uuid}; auth=bad`)).uuid).not.toBe(uuid)
  expect(execute).not.toHaveBeenCalled()
  expect((await visit(cookie)).uuid).not.toBe(uuid)
  expect(execute).toHaveBeenCalledWith(expect.stringContaining('s.is_logged_out = 0'), [expect.any(String), 7, uuid])
  execute.mockResolvedValueOnce([[{ found: 1 }]])
  const migrated = await visit(cookie)
  expect(migrated.cookies).toBe(`test_device_id=${signed}`)
  expect(migrated.hint).toBeUndefined()
  vi.setSystemTime(new Date('2027-01-14T00:00:00Z'))
  expect((await visit(`test_device_id=${uuid}; auth=${sign_auth_token(7).token}`)).uuid).not.toBe(uuid)
  expect(execute).toHaveBeenCalledTimes(2)
})

it('binds the temporary OTP restriction to the new UUID and retires it automatically', async () => {
  const first = await visit(`test_device_id=${uuid}`)
  expect(first.uuid).not.toBe(uuid)
  expect(first.hint).toBe(uuid)
  expect((await visit(first.cookies)).hint).toBe(uuid)
  const other = await visit()
  expect((await visit(`${other.cookies}; ${first.cookies.split('; ')[1]}`)).hint).toBeUndefined()
  vi.advanceTimersByTime(86400000)
  expect((await visit(first.cookies)).hint).toBeUndefined()
  vi.setSystemTime(new Date('2026-12-16T00:00:00Z'))
  expect((await visit(`test_device_id=${uuid}`)).hint).toBeUndefined()
})
