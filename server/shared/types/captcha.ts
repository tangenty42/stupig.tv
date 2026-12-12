export interface CaptchaInput {
  turnstile_token?: string
}

export type CaptchaAction = 'register' | 'login_password' | 'login_phone' | 'change_password' | 'change_password_otp' | 'change_phone' | `sms_${string}`
