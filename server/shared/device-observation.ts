export const device_collector = { id: 'fingerprintjs', version: '5.3.0' } as const
export const observation_hours = 24

export const security_actions = [
  'login_password', 'login_phone', 'register',
  'sms_login', 'sms_register', 'sms_change_password', 'sms_verify_old_phone', 'sms_change_phone',
] as const
export type SecurityAction = typeof security_actions[number]

export interface SecurityInput {
  turnstile_token?: string
  device_proof?: string
  event_id?: string
  collection_failure_receipt?: string
}

export interface ObservationTicket {
  appId: string
  attemptId: string
  collectTicket: string
  expiresAt: string
  collector?: { id: string, version: string }
}
