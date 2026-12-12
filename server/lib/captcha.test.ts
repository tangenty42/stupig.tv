import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const config = vi.hoisted(() => ({
  app: { captcha: { debug: false } },
  turnstile: { secretKey: 'private-secret' },
  site: { url: 'https://www.stupig.tv' },
}))
vi.mock('@config/loader', () => ({ runtime_config: () => config }))
const { verify_captcha } = await import('./captcha')
const request = vi.fn()
const token = { turnstile_token: 'proof' }
const valid = { success: true, hostname: 'www.stupig.tv', action: 'login_phone' }

beforeEach(() => {
  config.app.captcha.debug = false
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubGlobal('fetch', request.mockReset())
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('turnstile Siteverify', () => {
  it('sends only the secret and token, and revalidates every submission', async () => {
    request.mockResolvedValueOnce(Response.json(valid))
      .mockResolvedValueOnce(Response.json({ 'success': false, 'error-codes': ['timeout-or-duplicate'] }))
    await verify_captcha(token, 'login_phone')
    const [url, options] = request.mock.calls[0]!
    expect(url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify')
    expect(options.method).toBe('POST')
    expect(Object.fromEntries(options.body)).toEqual({ secret: 'private-secret', response: 'proof' })
    await expect(verify_captcha(token, 'login_phone')).rejects.toMatchObject({ statusCode: 403 })
  })

  it.each([{}, { turnstile_token: ' ' }, { turnstile_token: 'x'.repeat(2049) }])('rejects invalid input locally', async (input) => {
    await expect(verify_captcha(input, 'register')).rejects.toMatchObject({ statusCode: 400 })
    expect(request).not.toHaveBeenCalled()
  })

  it.each([{ hostname: 'other.example' }, { action: 'sms_login' }, { action: undefined }, { success: false }])('rejects a mismatched challenge %j', async (override) => {
    request.mockResolvedValue(Response.json({ ... valid, ... override }))
    await expect(verify_captcha(token, 'login_phone')).rejects.toMatchObject({ statusCode: 403 })
  })

  it('fails closed on transport, HTTP, and malformed provider responses', async () => {
    request.mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(Response.json(valid, { status: 500 }))
      .mockResolvedValueOnce(Response.json({ ... valid, success: 'true' }))
      .mockResolvedValueOnce(new Response('not JSON'))
    for (let i = 0; i < 4; i ++)
      await expect(verify_captcha(token, 'login_phone')).rejects.toMatchObject({ statusCode: 503 })
  })

  it('only skips verification with both development and debug enabled', async () => {
    config.app.captcha.debug = true
    await expect(verify_captcha({}, 'register')).rejects.toMatchObject({ statusCode: 400 })
    vi.stubEnv('NODE_ENV', 'development')
    await expect(verify_captcha({}, 'register')).resolves.toBeUndefined()
    config.app.captcha.debug = false
    await expect(verify_captcha({}, 'register')).rejects.toMatchObject({ statusCode: 400 })
    expect(request).not.toHaveBeenCalled()
  })
})
