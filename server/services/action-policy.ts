import type { Action, AdminAction, Rule } from '@config/actions'
import type { AppConfig } from '@config/loader'
import type { AuthSendOtpInput } from '@server/types/auth'
import type { SecurityAction } from '@shared/device-observation'
import { createHash, createHmac } from 'node:crypto'
import { audit_actions, includes_code, registry } from '@config/actions'
import { device_uuid } from '@server/lib/device-identity'

export type Identification
  = | { identification: 'new' | 'reused', thirdsword_app_id: string, thirdsword_identity_id: string }
    | { identification: 'disabled' | 'ambiguous' | 'insufficient' | 'unavailable' | 'timeout' | 'upstream_limit' | 'configuration' }

// DATETIME(3) is non-nullable. Reserve its UTC maximum for records without expiry.
export const permanent_expiry = '9999-12-31T23:59:59.999Z'

export type AuditInput = {
  actor_user_id: number
  identification: 'not_required'
} & (
  | { action: 'legal.respond' }
  | { action: AdminAction, target_user_id: number }
)
export type Input = { device_id: string } & (
  | { action: 'security.challenge', purpose: SecurityAction, identification: 'not_required' }
  | ({ action: 'sms.send', actor_user_id?: number, phone: string, purpose: AuthSendOtpInput['purpose'] } & Identification)
  | ({ action: 'auth.login.password' | 'auth.login.phone' | 'auth.register' } & Identification)
)

type Local = 'device' | 'phone'
export type Alias = { type: Local, version: number, hash: Buffer, write: boolean } | { type: 'thirdsword_identity', app: string, id: string, write: true }
type Keys = AppConfig['app']['actionKeys']

export function local_aliases(keys: Keys, type: Local, value: string): Alias[] {
  if (! value || (type === 'device' && ! device_uuid.test(value)) || (type === 'phone' && ! /^1\d{10}$/.test(value)))
    throw new Error('Missing action subject')
  return keys.versions.map(({ version, secret }) => ({ type, version, write: version === keys.current,
    hash: createHmac('sha256', secret).update(JSON.stringify([type, value.toLowerCase()])).digest() }))
}

export function subjects(input: Input | AuditInput, keys: Keys) {
  if (! ('device_id' in input)) {
    if (! audit_actions.includes(input.action) || input.identification !== 'not_required' || ! Number.isSafeInteger(input.actor_user_id) || input.actor_user_id < 1)
      throw new Error('Invalid audit action')
    if (input.action !== 'legal.respond' && (! Number.isSafeInteger(input.target_user_id) || input.target_user_id < 1))
      throw new Error('Invalid admin target')
    return []
  }
  if (! Object.hasOwn(registry, input.action) || (! registry[input.action].identify && input.identification !== 'not_required'))
    throw new Error('Invalid action')
  const aliases = local_aliases(keys, 'device', input.device_id)
  if (input.action === 'sms.send')
    aliases.push(... local_aliases(keys, 'phone', input.phone))
  if (input.identification === 'new' || input.identification === 'reused') {
    if (! device_uuid.test(input.thirdsword_identity_id) || ! input.thirdsword_app_id)
      throw new Error('Invalid identity')
    aliases.push({ type: 'thirdsword_identity', app: input.thirdsword_app_id, id: input.thirdsword_identity_id.toLowerCase(), write: true })
  }
  else if (registry[input.action].identify ? ! ['disabled', 'ambiguous', 'insufficient', 'unavailable', 'timeout', 'upstream_limit', 'configuration'].includes(input.identification) : input.identification !== 'not_required') {
    throw new Error('Missing identification outcome')
  }
  return aliases
}

export function locks(database: string, rules: [string, Rule][], aliases: Alias[]) {
  const names = new Set<string>()
  for (const [id, rule] of rules) {
    for (const a of aliases) {
      if (! includes_code(rule.subjects, a.type))
        continue
      const value = a.type === 'thirdsword_identity' ? [a.app, a.id] : [a.version, a.hash.toString('hex')]
      names.add(createHash('sha256').update(JSON.stringify([database, id, a.type, ... value])).digest('hex'))
    }
  }
  return [... names].sort()
}

export interface Hit { id: string, action: Action, created_at: Date, cooldown_until: Date | null, type: Alias['type'] }
interface Decision { retry?: number, cooldown?: number, code?: 'daily_limit' | 'cooldown' | 'window_limit', denied?: string }
const day = 86400000
export function decide(now: number, rules: [string, Rule][], history: Hit[]) {
  const result: Decision = {}
  function reject(id: string, code: NonNullable<Decision['code']>, retry: number) {
    result.denied ??= id
    result.code ??= code
    result.retry = Math.max(result.retry ?? 0, retry)
  }
  for (const [id, rule] of rules) {
    const hits = history.filter(h => includes_code(rule.actions, h.action) && includes_code(rule.subjects, h.type) && + h.created_at <= now)
    if (rule.aggregation === 'union') {
      const start = now - now % day
      const today = new Set<string>()
      let until = 0
      for (const hit of hits) {
        if (+ hit.created_at >= start)
          today.add(hit.id)
        until = Math.max(until, hit.cooldown_until?.getTime() ?? 0)
      }
      const step = rule.cooldownAfterSend.find(s => s.through > today.size)
      if (! step)
        reject(id, 'daily_limit', Math.max(start + day, until))
      else if (until > now)
        reject(id, 'cooldown', until)
      else result.cooldown = 'seconds' in step ? now + step.seconds * 1000 : start + day
    }
    else {
      const width = rule.windowSeconds * 1000
      for (const type of rule.subjects) {
        const times = hits.filter(h => h.type === type && + h.created_at > now - width).map(h => + h.created_at).sort((a, b) => b - a)
        if (times.length >= rule.limit)
          reject(id, 'window_limit', times[rule.limit - 1]! + width)
      }
    }
  }
  if (result.denied)
    delete result.cooldown
  return result
}
