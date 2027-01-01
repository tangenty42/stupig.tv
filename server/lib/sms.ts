import type DypnsapiClass from '@alicloud/dypnsapi20170525'
import DypnsapiModule, { CheckSmsVerifyCodeRequest, SendSmsVerifyCodeRequest } from '@alicloud/dypnsapi20170525'
import { Config } from '@alicloud/openapi-client'
import { runtime_config } from '@config/loader'
import { ApiError, SmsUnconfirmed } from '@server/errors/ApiError'
import { log_error } from '@server/lib/log'
import { dev_phone_pattern } from '@shared/schemas'

const config = runtime_config()

function is_dypnsapi_module_default(value: unknown): value is { default: typeof DypnsapiClass } {
  return typeof value === 'object' && value !== null && 'default' in value
}

// CJS interop: Nitro ESM bundling wraps CJS default behind .default
const Dypnsapi = is_dypnsapi_module_default(DypnsapiModule)
  ? DypnsapiModule.default
  : DypnsapiModule as unknown as typeof DypnsapiClass

const client = new Dypnsapi(new Config({
  accessKeyId: config.aliyun.dypns.accessKeyId,
  accessKeySecret: config.aliyun.dypns.accessKeySecret,
  connectTimeout: 5000, readTimeout: 10000,
  endpoint: config.aliyun.dypns.endpoint,
  regionId: config.aliyun.dypns.regionId,
}))

interface SendOtpSmsInput {
  phone: string
  out_id: string
}

function bypass_otp_for_debug(phone: string) {
  const debug = process.env.NODE_ENV === 'development' && config.app.otp.debug
  if (! debug && dev_phone_pattern.test(phone)) {
    throw new ApiError(400, '测试手机号须启用开发短信调试')
  }
  return debug
}

export async function send_otp_sms(input: SendOtpSmsInput) {
  if (bypass_otp_for_debug(input.phone)) {
    return
  }

  const request = new SendSmsVerifyCodeRequest({
    phoneNumber: input.phone,
    signName: config.aliyun.sms.signName,
    templateCode: config.aliyun.sms.templateCode,
    templateParam: JSON.stringify({
      code: '##code##',
      min: `${config.app.otp.expiresMinutes}`,
    }),
    schemeName: config.aliyun.sms.schemeName,
    codeLength: 6,
    codeType: 1,
    validTime: config.app.otp.expiresMinutes * 60,
    returnVerifyCode: false,
    outId: input.out_id,
  })

  try {
    const response = await client.sendSmsVerifyCode(request)
    const body = response.body

    if (! body?.code)
      throw new SmsUnconfirmed()
    if (! body.success || body.code !== 'OK') {
      throw new ApiError(502, '短信发送失败')
    }
  }
  catch (error) {
    if (error instanceof ApiError)
      throw error
    log_error('SMS provider outcome unknown')
    throw new SmsUnconfirmed()
  }
}

interface CheckOtpSmsInput {
  phone: string
  code: string
}

function otp_verification_error(code: unknown) {
  switch (code) {
    case 'VERIFY_CODE_NOT_MATCH': return new ApiError(400, '验证码不正确')
    case 'VERIFY_CODE_EXPIRED': return new ApiError(400, '验证码已过期，请重新发送')
    default: return new ApiError(400, '验证码校验失败')
  }
}

export async function check_otp_sms(input: CheckOtpSmsInput) {
  if (bypass_otp_for_debug(input.phone)) {
    return
  }

  const request = new CheckSmsVerifyCodeRequest({
    phoneNumber: input.phone,
    verifyCode: input.code,
    schemeName: config.aliyun.sms.schemeName,
  })

  let response
  try {
    response = await client.checkSmsVerifyCode(request)
  }
  catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    throw otp_verification_error(code)
  }

  const body = response.body
  if (! body?.success || body.code !== 'OK')
    throw otp_verification_error(body?.code)
  if (body.model?.verifyResult !== 'PASS')
    throw new ApiError(400, '验证码不正确或已过期')
}
