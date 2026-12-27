import type { Rule } from '@config/actions'
import type { Hit } from './action-policy'
import { randomUUID } from 'node:crypto'
import { actions_schema, audit_actions, retention_schema, validate_actions } from '@config/actions'
import { settings } from '@shared/settings'
import { expect, it } from 'vitest'
import { decide, locks, subjects } from './action-policy'

const policy = actions_schema.parse(settings.app.actions)
const sms: [string, Rule][] = [['sms', policy.rules.sms!]]
const midnight = Date.parse('2026-12-15T00:00:00Z')
const now = midnight - 300000
function hits(n: number): Hit[] {
  return Array.from({ length: n }, (_, i) => ({ id: String(i), action: 'sms.send', created_at: new Date(now - 3600000), type: 'phone', cooldown_until: new Date(now) }))
}
it('counts each direct match once across subjects, including the sixth and tenth boundaries', () => {
  for (let n = 0; n < 10; n ++) {
    const rows = hits(n)
    expect(decide(now, sms, [... rows, ... rows.map(h => ({ ... h, type: 'device' as const })), ... rows.map(h => ({ ... h, type: 'thirdsword_identity' as const }))])).toEqual({ cooldown: n === 9 ? midnight : now + (n < 6 ? 60000 : 1800000) })
  }
  const merged = hits(10)
  for (const h of merged.slice(5))
    h.type = 'device'
  expect(decide(now, sms, merged)).toMatchObject({ code: 'daily_limit', retry: midnight })
  merged[0]!.cooldown_until = new Date(midnight + 1)
  expect(decide(now, sms, merged).retry).toBe(midnight + 1)
})
it('retains the stored deadline across UTC midnight and admits at equality', () => {
  const rows = hits(7)
  rows[6]!.cooldown_until = new Date(now + 1800000)
  expect(decide(midnight, sms, rows)).toEqual({ denied: 'sms', code: 'cooldown', retry: now + 1800000 })
  expect(decide(now + 1800000, sms, rows)).toEqual({ cooldown: now + 1860000 })
})
it('combines rolling windows without adding device and remote counts', () => {
  const rule = policy.rules.login!
  const rows = hits(10).map((h, i): Hit => ({ ... h, action: i % 2 ? 'auth.login.phone' : 'auth.login.password', type: 'device', created_at: new Date(now - 1000) }))
  const rules: [string, Rule][] = [['login', rule]]
  expect(decide(now, rules, [... rows.slice(1), ... rows.slice(1).map(h => ({ ... h, type: 'thirdsword_identity' as const }))])).toEqual({})
  expect(decide(now, rules, rows).retry).toBe(now + 599000)
  expect(decide(now + 599000, rules, rows)).toEqual({})
  rules.push(['long', { aggregation: 'per_subject', actions: ['auth.login.password'], subjects: ['device'], windowSeconds: 3600, limit: 5 }])
  expect(decide(now, rules, rows)).toEqual({ denied: 'login', code: 'window_limit', retry: now + 3599000 })
})
it('locks all aliases with stable ordering and writes only the current key', () => {
  const keys = { current: 2, versions: [{ version: 2, secret: randomUUID() }, { version: 1, secret: randomUUID() }] }
  const aliases = subjects({ action: 'sms.send', phone: '13800000000', device_id: randomUUID(), purpose: 'change_phone', identification: 'new', thirdsword_app_id: 'app', thirdsword_identity_id: randomUUID() }, keys)
  expect(aliases.filter(a => a.write)).toHaveLength(3)
  expect(locks('db', sms, aliases)).toHaveLength(5)
  expect(locks('db', sms, aliases)).toEqual(locks('db', sms, [... aliases].reverse()))
  expect(subjects({ action: 'legal.respond', actor_user_id: 7, identification: 'not_required' }, keys).map(a => a.type)).toEqual([])
  expect(() => subjects({ action: 'auth.register', device_id: '', identification: 'disabled' }, keys)).toThrow()
})
it('rejects missing rules, empty subjects, bad tiers and inadequate retention', () => {
  const base = policy.rules
  for (const rules of [{ ... base, login: undefined }, { ... base, login: { ... base.login, subjects: [] } }, { ... base, login: { ... base.login, actions: ['unknown'] } }, { ... base, sms: { ... base.sms, cooldownAfterSend: [{ through: 7, seconds: 10 }, { through: 7, until: 'next_utc_day' }] } }])
    expect(actions_schema.safeParse({ ... policy, rules }).success).toBe(false)
  const retention = retention_schema.parse({ mode: 'preview', maxBatches: 50, maxSweepMs: 5000, backlogIntervalSeconds: 5, pendingSeconds: 300, accessAuditHours: 168, scanLimit: 100, sweepIntervalSeconds: 60,
    logHours: Object.fromEntries([... audit_actions, ... Object.values(policy.rules).flatMap(rule => rule.actions)].map(a => [a, 168])), subjectHours: { phone: 24, device: 168, thirdsword_identity: 24 } })
  validate_actions(policy, retention)
  expect(() => validate_actions(policy, { ... retention, logHours: { ... retention.logHours, 'legal.respond': 1 }, pendingSeconds: 3601 })).toThrow(/audit/)
  const logHours = { ... retention.logHours, 'legal.respond': 'forever', 'sms.send': 'forever' }
  validate_actions(policy, retention_schema.parse({ ... retention, logHours, accessAuditHours: 'forever' }))
  for (const value of [0, - 1, 1.5, 87601, null, 'never'])
    expect(retention_schema.safeParse({ ... retention, logHours: { ... logHours, 'legal.respond': value } }).success).toBe(false)
  expect(retention_schema.safeParse({ ... retention, subjectHours: { ... retention.subjectHours, device: 'forever' } }).success).toBe(false)
  for (const subject of ['phone', 'device', 'thirdsword_identity'] as const) {
    const max = subject === 'thirdsword_identity' ? 24 : 168
    const with_hours = (hours: number) => ({ ... retention, subjectHours: { ... retention.subjectHours, [subject]: hours } })
    validate_actions(policy, with_hours(max))
    expect(() => validate_actions(policy, with_hours(max + 1))).toThrow(`Invalid ${subject} retention`)
  }
  retention.subjectHours.phone = 23
  expect(() => validate_actions(policy, retention)).toThrow(/insufficient/)
})
