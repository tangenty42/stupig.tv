import type { CaptchaAction, CaptchaInput } from '@shared/types/captcha'
import { runtime_config } from '@config/loader'
import { ApiError } from '@server/errors/ApiError'

const config = runtime_config()

export async function verify_captcha(params: CaptchaInput, action: CaptchaAction) {
  if (process.env.NODE_ENV === 'development' && config.app.captcha.debug)
    return

  const token = params.turnstile_token
  if (! token?.trim() || token.length > 2048)
    throw new ApiError(400, 'Wow~这招厉害！')

  let result: { success: boolean, hostname?: string, action?: string }
  try {
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: new URLSearchParams({ secret: config.turnstile.secretKey, response: token }),
      signal: AbortSignal.timeout(8000),
      redirect: 'error',
    })
    if (! response.ok)
      throw new Error('Siteverify failed')
    result = await response.json() as typeof result
    if (typeof result?.success !== 'boolean')
      throw new TypeError('Invalid Siteverify response')
  }
  catch {
    throw new ApiError(503, '人机验证服务暂时不可用，请稍后重试')
  }

  if (! result.success || result.hostname !== new URL(config.site.url).hostname || result.action !== action)
    throw new ApiError(403, '汝果真人机乎？！')
}
