import type { H3Event } from 'h3'
import { randomBytes, randomUUID } from 'node:crypto'
import { device_collector } from '@shared/device-observation'
import { afterEach, expect, it, vi } from 'vitest'
import { prepare_device } from '../../app/features/account/device-observation'
import { thirdsword_aliases } from '../../config/thirdsword'
import { prepare_security, verify_security } from './device-observation.service'

const fingerprint = vi.hoisted(() => ({ load: vi.fn() }))
vi.mock('@fingerprintjs/fingerprintjs', () => fingerprint)

const origin = 'https://site.example.test'
const config = {
  appId: 'site_test', apiOrigin: 'https://api.example.test', collectOrigin: 'https://collect.example.test',
  proofKey: randomBytes(32).toString('hex'), keyId: `ts_${randomBytes(16).toString('hex')}`, secret: randomBytes(32).toString('base64url'),
}
const device = randomUUID()
const token = randomUUID()
vi.mock('@server/lib/captcha', () => ({ verify_captcha: vi.fn() }))
vi.mock('./actions.service', () => ({ execute_action: async (input: unknown, run: () => Promise<unknown>) => {
  void input
  return run()
} }))
vi.mock('@config/loader', () => ({ runtime_config: () => ({ site: { url: origin }, thirdsword: config }) }))
vi.mock('@server/lib/db', () => ({
  db: { execute: async (sql: string) => sql.startsWith('SELECT') ? [[{ expires_at: new Date(Date.now() + 3600_000) }]] : [{ affectedRows: 1 }] },
}))
vi.mock('@server/lib/session', () => ({ get_auth_token_from_cookie: () => token }))
const event = { context: { device_id: device }, node: { req: { headers: { origin } } } } as unknown as H3Event
const app = { prepare_security: (input: Parameters<typeof prepare_security>[1]) => prepare_security(event, input) }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('does not load a collector without a ticket or after an unexpected ticket', async () => {
  const api = { prepare_security: vi.fn().mockResolvedValueOnce({ ticket: null, proof: 'local' }).mockResolvedValueOnce({ ticket: {} }) }
  expect(await prepare_device(api, null, 'register', { turnstile_token: token })).toEqual({ turnstile_token: token })
  expect(await prepare_device(api, config, 'register')).toEqual({ device_proof: 'local' })
  await expect(prepare_device(api, config, 'register')).rejects.toThrow('版本')
  expect(api.prepare_security).toHaveBeenCalledTimes(2)
  expect(fingerprint.load).not.toHaveBeenCalled()
})

const installed = thirdsword_aliases(process.cwd())['@tangenty42/thirdsword/server'].endsWith('server.js')

it.skipIf(! installed)('relays only a collection write receipt and verifies it with the signed SDK', async () => {
  const attemptId = randomUUID()
  const failureReceipt = randomBytes(32).toString('base64url')
  const ticket = { appId: config.appId, attemptId, collectTicket: randomBytes(32).toString('base64url'), collector: device_collector, expiresAt: new Date(Date.now() + 90_000).toISOString() }
  fingerprint.load.mockResolvedValue({ get: async () => ({ version: device_collector.version, visitorId: 'a'.repeat(32) }) })
  const transport = vi.fn()
    .mockResolvedValueOnce(Response.json(ticket))
    .mockResolvedValueOnce(Response.json({ code: 'unavailable', traceId: randomUUID(), failureReceipt }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ status: 'write_failed' }))
  vi.stubGlobal('fetch', transport)
  const payload = await prepare_device(app, config, 'register')
  expect(payload).toEqual({ device_proof: expect.any(String), collection_failure_receipt: failureReceipt })
  expect(await verify_security(event, payload, 'register')).toEqual({ identification: 'unavailable' })
  expect(transport).toHaveBeenCalledTimes(3)
  const [url, request] = transport.mock.calls[2]!
  expect(url).toBe(`${config.apiOrigin}/v1/attempts/${attemptId}/resolve`)
  expect(request.headers.signature).toBeTruthy()
  expect(JSON.parse(request.body)).toEqual({ failureReceipt })
})

it.skipIf(! installed)('does not translate an ordinary 503 into evidence of an observation write failure', async () => {
  const ticket = { appId: config.appId, attemptId: randomUUID(), collectTicket: randomBytes(32).toString('base64url'), collector: device_collector, expiresAt: new Date(Date.now() + 90_000).toISOString() }
  fingerprint.load.mockRejectedValue(new Error('local failure'))
  const transport = vi.fn()
    .mockResolvedValueOnce(Response.json(ticket))
    .mockResolvedValueOnce(Response.json({ code: 'unavailable', traceId: randomUUID() }, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 204, headers: { 'access-control-allow-origin': origin } }))
  vi.stubGlobal('fetch', transport)
  const payload = await prepare_device(app, config, 'sms_login')
  expect(payload).toEqual({ device_proof: expect.any(String) })
  await expect(verify_security(event, payload, 'sms_login')).rejects.toMatchObject({ statusCode: 403 })
  expect(transport.mock.calls[2]![1].method).toBe('OPTIONS')
})

it.skipIf(! installed)('uses the installed private SDK end to end with synthetic browser and HTTP boundaries', async () => {
  const attemptId = randomUUID()
  const eventId = randomUUID()
  const collectTicket = randomBytes(32).toString('base64url')
  const digest = 'a'.repeat(32)
  fingerprint.load.mockResolvedValue({ get: async () => ({ version: device_collector.version, visitorId: digest, components: { hidden: true } }) })
  const transport = vi.fn()
    .mockResolvedValueOnce(Response.json({ appId: config.appId, attemptId, collectTicket, collector: device_collector, expiresAt: new Date(Date.now() + 90_000).toISOString() }))
    .mockResolvedValueOnce(Response.json({ eventId }))
    .mockResolvedValueOnce(Response.json({
      status: 'observed', observedAt: new Date().toISOString(), identityId: randomUUID(),
      profile: 'same', resume: 'same', profileVersion: 'profile-v2', policyVersion: 'match-v2', match: 'reused', confidence: 100,
    }))
  vi.stubGlobal('fetch', transport)
  const payload = await prepare_device(app, config, 'login_password', { turnstile_token: token })
  expect(payload.event_id).toBe(eventId)
  expect(await verify_security(event, payload, 'login_password')).toMatchObject({ identification: 'reused', thirdsword_app_id: config.appId, thirdsword_identity_id: expect.any(String) })
  expect(fingerprint.load).toHaveBeenCalledExactlyOnceWith({ monitoring: false })
  expect(transport.mock.calls.map(([url]) => url)).toEqual([
    `${config.apiOrigin}/v1/attempts`, `${config.collectOrigin}/v1/collect`, `${config.apiOrigin}/v1/attempts/${attemptId}/resolve`,
  ])
  const [create, collect, resolve] = transport.mock.calls.map(([, request]) => request)
  expect(create.headers.signature).toBeTruthy()
  expect(Object.keys(JSON.parse(create.body)).sort()).toEqual(['collector', 'origin', 'purpose', 'requestId', 'retainUntil'])
  expect(collect).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer', headers: { authorization: `Bearer ${collectTicket}` } })
  expect(JSON.parse(collect.body)).toEqual({
    appId: config.appId, attemptId, collection: { status: 'ok', resume: { ... device_collector, digest } },
  })
  expect(resolve.headers.signature).toBeTruthy()
  expect(JSON.parse(resolve.body)).toEqual({ eventId })
  for (const value of [config.secret, config.proofKey, token, device])
    expect(JSON.stringify(transport.mock.calls)).not.toContain(value)
})
