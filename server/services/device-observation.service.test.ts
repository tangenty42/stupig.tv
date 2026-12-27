import type { H3Event } from 'h3'
import { randomUUID } from 'node:crypto'
import { api_schema } from '@server/trpc/schemas'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { sweep_device_observations } from './device-observation-cleanup.service'
import { prepare_security, verify_security, withdraw_device_observations } from './device-observation.service'

const sdk = vi.hoisted(() => ({
  createAttempt: vi.fn(),
  resolveAttempt: vi.fn(),
  verifyCollectionFailure: vi.fn(),
  eraseObservation: vi.fn(),
}))
const origin = 'https://site.example.test'
const device = randomUUID()
const verify = vi.hoisted(() => vi.fn())
const reserve = vi.hoisted(() => vi.fn())
vi.mock('@server/lib/captcha', () => ({ verify_captcha: verify }))
vi.mock('./actions.service', () => ({ execute_action: async (input: unknown, run: () => Promise<unknown>) => {
  await reserve(input)
  return run()
} }))
const config = {
  appId: 'site_test', proofKey: 'd'.repeat(64), apiOrigin: 'https://api.example.test',
  collectOrigin: 'https://collect.example.test', keyId: 'key', secret: 'private',
}
const event = { context: { device_id: device }, node: { req: { headers: { origin } } } } as unknown as H3Event
vi.mock('@config/loader', () => ({ runtime_config: () => ({ thirdsword: config, site: { url: origin } }) }))
vi.mock('@tangenty42/thirdsword/server', () => ({ createServerClient: () => sdk }))

const execute = vi.hoisted(() => vi.fn())
vi.mock('@server/lib/db', () => ({ db: { execute } }))

beforeEach(() => {
  vi.clearAllMocks()
  const expires_at = new Date(Date.now() + 600_000)
  execute.mockImplementation(async (sql: string) => sql.startsWith('SELECT') ? [[{ expires_at }]] : [{ affectedRows: 1 }])
})

afterEach(() => vi.unstubAllGlobals())

async function prepare(action: 'login_password' | 'login_phone' | 'register' | 'sms_register' = 'login_password') {
  sdk.createAttempt.mockResolvedValueOnce({ attemptId: randomUUID() })
  const { proof } = await prepare_security(event, { action, turnstile_token: 'verified' })
  return { device_proof: proof, event_id: randomUUID() }
}

it('only issues after captcha and local admission, without sending a device or account to the provider', async () => {
  verify.mockRejectedValueOnce(new Error('captcha rejected'))
  await expect(prepare_security(event, { action: 'register' })).rejects.toThrow('captcha rejected')
  expect(reserve).not.toHaveBeenCalled()
  reserve.mockRejectedValueOnce(new Error('limited'))
  await expect(prepare_security(event, { action: 'register' })).rejects.toThrow('limited')
  expect(sdk.createAttempt).not.toHaveBeenCalled()
  await prepare('register')
  expect(reserve).toHaveBeenCalledWith({ action: 'security.challenge', purpose: 'register', device_id: device, identification: 'not_required' })
  expect(Object.keys(sdk.createAttempt.mock.calls[0]![0]).sort()).toEqual(['collector', 'origin', 'purpose', 'requestId', 'retainUntil'])
  expect(JSON.stringify(sdk.createAttempt.mock.calls)).not.toContain(device)
  expect(api_schema.auth.prepare_security.safeParse({ action: 'register', identityId: randomUUID() }).success).toBe(false)
})

it('uses the same private bucket for SMS, registration and both login paths', async () => {
  const id = randomUUID()
  sdk.resolveAttempt.mockResolvedValue({ match: 'reused', identityId: id })
  const key = await verify_security(event, await prepare('sms_register'), 'sms_register')
  expect(key).toEqual({ identification: 'reused', thirdsword_app_id: config.appId, thirdsword_identity_id: id })
  expect(execute).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('INSERT INTO auth_challenge_redemptions'), [expect.any(String), 150])
  for (const action of ['login_phone', 'login_password', 'register'] as const) {
    expect(await verify_security(event, await prepare(action), action)).toEqual(key)
    expect(reserve).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'security.challenge', purpose: action }))
  }
})

it('rejects omitted, swapped, replayed or invalid events without falling back on client demand', async () => {
  const input = await prepare()
  await expect(verify_security(event, {}, 'login_password')).rejects.toMatchObject({ statusCode: 403 })
  await expect(verify_security(event, input, 'register')).rejects.toMatchObject({ statusCode: 403 })
  execute.mockRejectedValueOnce({ code: 'ER_DUP_ENTRY' })
  await expect(verify_security(event, input, 'login_password')).rejects.toMatchObject({ statusCode: 403 })
  expect(sdk.resolveAttempt).not.toHaveBeenCalled()
  sdk.resolveAttempt.mockRejectedValueOnce({ code: 'not_found', status: 404 })
  await expect(verify_security(event, await prepare(), 'login_password')).rejects.toMatchObject({ statusCode: 403 })
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(null, { status: 204, headers: { 'access-control-allow-origin': origin } })).mockRejectedValueOnce(new Error('offline')))
  await expect(verify_security(event, { device_proof: (await prepare()).device_proof }, 'login_password')).rejects.toMatchObject({ statusCode: 403 })
  expect(await verify_security(event, { device_proof: (await prepare()).device_proof }, 'login_password')).toEqual({ identification: 'unavailable' })
})

it('only accepts an exclusive, well-formed collection receipt at the shared sign-in boundary', () => {
  const receipt = 'A'.repeat(43)
  const login = { username_or_phone: 'tester', password: 'example', device_proof: 'signed', collection_failure_receipt: receipt }
  expect(api_schema.auth.login_with_password.parse(login)).toEqual(login)
  expect(api_schema.auth.send_otp.parse({ purpose: 'login', collection_failure_receipt: receipt })).toMatchObject({ collection_failure_receipt: receipt })
  for (const invalid of ['failed', 'A'.repeat(42), 'A'.repeat(44), `${'A'.repeat(42)}B`])
    expect(api_schema.auth.login_with_password.safeParse({ ... login, collection_failure_receipt: invalid }).success).toBe(false)
  expect(api_schema.auth.login_with_password.safeParse({ ... login, event_id: randomUUID() }).success).toBe(false)
})

it('checks a collection write receipt with the bound attempt before falling back once', async () => {
  const attemptId = randomUUID()
  const receipt = 'A'.repeat(43)
  sdk.createAttempt.mockResolvedValueOnce({ attemptId })
  const { proof } = await prepare_security(event, { action: 'login_phone' })
  const input = { device_proof: proof, collection_failure_receipt: receipt }
  const probe = vi.fn()
  vi.stubGlobal('fetch', probe)
  sdk.verifyCollectionFailure.mockResolvedValueOnce({ status: 'write_failed' })
  expect(await verify_security(event, input, 'login_phone')).toEqual({ identification: 'unavailable' })
  execute.mockRejectedValueOnce({ code: 'ER_DUP_ENTRY' })
  await expect(verify_security(event, input, 'login_phone')).rejects.toMatchObject({ statusCode: 403 })
  expect(sdk.verifyCollectionFailure).toHaveBeenCalledExactlyOnceWith(attemptId, receipt, expect.any(Object))
  expect(sdk.resolveAttempt).not.toHaveBeenCalled()
  expect(probe).not.toHaveBeenCalled()
})

it('rejects conflicting, swapped or unverified receipts even if preflight would fail', async () => {
  const probe = vi.fn().mockRejectedValue(new Error('offline'))
  vi.stubGlobal('fetch', probe)
  const proof = (await prepare()).device_proof
  const input = { device_proof: proof, collection_failure_receipt: 'A'.repeat(43) }
  await expect(verify_security(event, { ... input, event_id: randomUUID() }, 'login_password')).rejects.toMatchObject({ statusCode: 403 })
  await expect(verify_security(event, input, 'register')).rejects.toMatchObject({ statusCode: 403 })
  sdk.createAttempt.mockRejectedValueOnce({ code: 'timeout' })
  const local = await prepare_security(event, { action: 'login_password' })
  await expect(verify_security(event, { ... input, device_proof: local.proof }, 'login_password')).rejects.toMatchObject({ statusCode: 403 })
  expect(sdk.verifyCollectionFailure).not.toHaveBeenCalled()
  for (const code of ['not_found', 'expired', 'forbidden', 'timeout', 'unavailable', 'network', 'invalid_response']) {
    sdk.verifyCollectionFailure.mockRejectedValueOnce({ code })
    await expect(verify_security(event, { ... input, device_proof: (await prepare()).device_proof }, 'login_password')).rejects.toMatchObject({ statusCode: 403 })
  }
  sdk.verifyCollectionFailure.mockResolvedValueOnce({ status: 'observed' })
  await expect(verify_security(event, input, 'login_password')).rejects.toMatchObject({ statusCode: 403 })
  expect(probe).not.toHaveBeenCalled()
  expect(sdk.resolveAttempt).not.toHaveBeenCalled()
})

it('keeps explicit degradation categories', async () => {
  sdk.createAttempt.mockRejectedValueOnce({ code: 'rate_limited' })
  const { proof, ticket } = await prepare_security(event, { action: 'register' })
  expect(ticket).toBeNull()
  expect(await verify_security(event, { device_proof: proof }, 'register')).toEqual({ identification: 'upstream_limit' })
  expect(sdk.resolveAttempt).not.toHaveBeenCalled()
  for (const code of ['timeout', 'network', 'unavailable']) {
    sdk.resolveAttempt.mockRejectedValueOnce({ code })
    expect(await verify_security(event, await prepare(), 'login_password')).toEqual({ identification: code === 'timeout' ? 'timeout' : 'unavailable' })
  }
  for (const match of ['ambiguous', 'insufficient']) {
    sdk.resolveAttempt.mockResolvedValueOnce({ match })
    expect(await verify_security(event, await prepare(), 'login_password')).toEqual({ identification: match })
  }
})

it('drops the local link first and retries erasure by request ID after an outage', async () => {
  const id = randomUUID()
  execute.mockResolvedValueOnce([{ affectedRows: 1 }]).mockResolvedValueOnce([[{ id }]]).mockResolvedValueOnce([[{}]])
  sdk.eraseObservation.mockRejectedValueOnce(new Error('offline'))
  expect(await withdraw_device_observations(event, 7)).toEqual({ pending: true })
  expect(execute.mock.calls[0]![0]).toContain('identity_id=NULL')
  expect(execute.mock.calls[0]![1]).toEqual([7, config.appId])
  expect(sdk.eraseObservation).toHaveBeenCalledWith(id, expect.any(Object))
  execute.mockResolvedValueOnce([{}]).mockResolvedValueOnce([[{ id }]])
  sdk.eraseObservation.mockResolvedValueOnce({ status: 'erased' })
  await sweep_device_observations(new AbortController().signal)
  expect(execute.mock.calls[3]![0]).toContain('expires_at<=UTC_TIMESTAMP')
  expect(sdk.eraseObservation).toHaveBeenCalledTimes(2)
  expect(execute).toHaveBeenCalledWith(expect.stringContaining('SET erased_at='), expect.any(Array))
})
