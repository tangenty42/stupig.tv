import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  config: {
    app: { otp: { debug: false, expiresMinutes: 5 } },
    aliyun: {
      dypns: { accessKeyId: 'test-id', accessKeySecret: 'test-secret', endpoint: 'test.invalid', regionId: 'test-region' },
      sms: { signName: 'test-sign', templateCode: 'test-template', schemeName: 'test-scheme' },
    },
  },
  send: vi.fn(),
  check: vi.fn(),
}))

vi.mock('@config/loader', () => ({ runtime_config: () => mocks.config }))
vi.mock('@server/lib/log', () => ({ error_fields: vi.fn(), log_error: vi.fn() }))
vi.mock('@alicloud/dypnsapi20170525', () => ({
  default: class {
    sendSmsVerifyCode = mocks.send
    checkSmsVerifyCode = mocks.check
  },
  SendSmsVerifyCodeRequest: class {
    constructor(input: object) {
      Object.assign(this, input)
    }
  },
  CheckSmsVerifyCodeRequest: class {
    constructor(input: object) {
      Object.assign(this, input)
    }
  },
}))

const { check_otp_sms, send_otp_sms } = await import('./sms')
const send_input = { phone: '19000000000', out_id: 'test-request' }
const check_input = { phone: '19000000000', code: '123456' }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.config.app.otp.debug = false
  mocks.send.mockResolvedValue({ body: { success: true, code: 'OK' } })
  mocks.check.mockResolvedValue({ body: { success: true, code: 'OK', model: { verifyResult: 'PASS' } } })
})

afterEach(() => vi.unstubAllEnvs())

describe('otp debug environment boundary', () => {
  it.each(['development', 'production'])('keeps test numbers away from the SMS provider in %s', async (NODE_ENV) => {
    vi.stubEnv('NODE_ENV', NODE_ENV)
    const phone = '10000000000'
    const send = send_otp_sms({ ... send_input, phone })
    const check = check_otp_sms({ ... check_input, phone })
    await Promise.all([expect(send).rejects.toMatchObject({ statusCode: 400 }), expect(check).rejects.toMatchObject({ statusCode: 400 })])
    expect(mocks.send).not.toHaveBeenCalled()
    expect(mocks.check).not.toHaveBeenCalled()
  })

  it('skips sending and checking only in development with debug enabled', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    mocks.config.app.otp.debug = true

    await send_otp_sms({ ... send_input, phone: '10000000000' })
    await check_otp_sms({ ... check_input, phone: '10000000000' })

    expect(mocks.send).not.toHaveBeenCalled()
    expect(mocks.check).not.toHaveBeenCalled()
  })

  it.each(['development', 'production', 'test', 'staging', ''])('calls the provider with debug disabled in %s', async (NODE_ENV) => {
    vi.stubEnv('NODE_ENV', NODE_ENV)

    await send_otp_sms(send_input)
    await check_otp_sms(check_input)

    expect(mocks.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ phoneNumber: send_input.phone, returnVerifyCode: false }))
    expect(mocks.check).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ phoneNumber: check_input.phone, verifyCode: check_input.code }))
  })

  it.each(['production', 'test', 'staging', ''])('cannot bypass an invalid OTP using forged debug config in %s', async (NODE_ENV) => {
    vi.stubEnv('NODE_ENV', NODE_ENV)
    mocks.config.app.otp.debug = true
    mocks.check.mockResolvedValue({ body: { success: true, code: 'OK', model: { verifyResult: 'FAIL' } } })

    await send_otp_sms(send_input)
    await expect(check_otp_sms(check_input)).rejects.toMatchObject({ statusCode: 400 })

    expect(mocks.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ returnVerifyCode: false }))
    expect(mocks.check).toHaveBeenCalledOnce()
  })
})

describe('public SMS errors', () => {
  it.each([
    ['VERIFY_CODE_NOT_MATCH', '验证码不正确'],
    ['VERIFY_CODE_EXPIRED', '验证码已过期，请重新发送'],
    ['UNKNOWN_PROVIDER_CODE', '验证码校验失败'],
    [undefined, '验证码校验失败'],
  ])('maps verification code %s to the same public message for responses and exceptions', async (code, message) => {
    const detail = 'private provider diagnostics'
    const expected = { statusCode: 400, message }
    mocks.check.mockResolvedValueOnce({ body: { success: false, code, message: detail } })
    await expect(check_otp_sms(check_input)).rejects.toMatchObject(expected)
    mocks.check.mockRejectedValueOnce(Object.assign(new Error(detail), { code }))
    await expect(check_otp_sms(check_input)).rejects.toMatchObject(expected)
  })

  it('keeps delivery failures generic for responses and exceptions', async () => {
    const detail = 'private delivery diagnostics'
    const expected = { statusCode: 502, message: '短信发送失败' }
    mocks.send.mockResolvedValueOnce({ body: { success: false, message: detail } })
    await expect(send_otp_sms(send_input)).rejects.toMatchObject(expected)
    mocks.send.mockRejectedValueOnce(new Error(detail))
    await expect(send_otp_sms(send_input)).rejects.toMatchObject(expected)
  })
})
