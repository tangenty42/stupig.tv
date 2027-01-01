import * as z from 'zod'

export function includes_code(values: readonly string[], code: string) {
  return values.includes(code)
}

const auth = ['device', 'thirdsword_identity'] as const
export const registry = {
  'security.challenge': { subjects: ['device'], rule: 'challenge', identify: false },
  'auth.login.password': { subjects: auth, rule: 'login', identify: true },
  'auth.login.phone': { subjects: auth, rule: 'login', identify: true },
  'auth.register': { subjects: auth, rule: 'register', identify: true },
  'sms.send': { subjects: ['phone', ... auth], rule: 'sms', identify: true },
} as const

export type Action = keyof typeof registry
const actions = z.enum(Object.keys(registry) as Action[])
const subjects = z.enum(['device', 'phone', 'thirdsword_identity'])
const positive = z.number().int().positive()
const rules = z.discriminatedUnion('aggregation', [
  z.strictObject({
    aggregation: z.literal('per_subject'), actions: z.array(actions).min(1), subjects: z.array(subjects).min(1),
    windowSeconds: positive.max(86400 * 365), limit: positive.max(10000),
  }),
  z.strictObject({
    aggregation: z.literal('union'), actions: z.tuple([z.literal('sms.send')]), subjects: z.array(subjects).length(3),
    calendar: z.literal('utc_day'),
    cooldownAfterSend: z.array(z.union([z.strictObject({ through: positive, seconds: positive.max(86400) }), z.strictObject({ through: positive, until: z.literal('next_utc_day') })])).min(2),
  }),
])
export const actions_schema = z.strictObject({
  policyVersion: z.string().regex(/^[\w.-]{1,32}$/),
  rules: z.record(z.string().regex(/^[\w.-]{1,64}$/), rules),
}).superRefine(({ rules }, ctx) => {
  function invalid(id: string) {
    ctx.addIssue({ code: 'custom', path: ['rules', id], message: 'Invalid action rule' })
  }
  for (const [action, def] of Object.entries(registry)) {
    const rule = rules[def.rule]
    if (! rule || ! includes_code(rule.actions, action) || def.subjects.some(s => ! rule.subjects.includes(s)) || (def.rule === 'sms') !== (rule.aggregation === 'union'))
      invalid(def.rule)
  }
  for (const [id, rule] of Object.entries(rules)) {
    if (new Set(rule.actions).size !== rule.actions.length || new Set(rule.subjects).size !== rule.subjects.length
      || rule.actions.some(a => rule.subjects.some(s => ! includes_code(registry[a].subjects, s)))) {
      invalid(id)
    }
    if (rule.aggregation === 'union') {
      const steps = rule.cooldownAfterSend
      if (steps.some((step, i) => {
        const previous = steps[i - 1]
        return previous && 'seconds' in previous && 'seconds' in step && step.seconds <= previous.seconds
      }) || id !== 'sms' || steps.some((step, i) => ('until' in step) !== (i === steps.length - 1) || step.through <= (steps[i - 1]?.through ?? 0))) {
        invalid(id)
      }
    }
  }
})
export const admin_actions = [
  'admin.reset_password', 'admin.change_phone', 'admin.update_birthday',
  'admin.upload_avatar', 'admin.delete_avatar', 'admin.force_logout_session',
  'admin.ban', 'admin.unban', 'admin.force_logout',
  'admin.set_verification', 'admin.remove_verification',
  'admin.grant_admin', 'admin.revoke_admin', 'admin.set_permissions',
] as const
export type AdminAction = typeof admin_actions[number]
export const audit_actions = ['legal.respond', ... admin_actions] as const
export const logged_actions = z.enum([... actions.options, ... audit_actions])
const retention_hours = z.union([positive.max(87600), z.literal('forever')])

export const retention_schema = z.strictObject({
  mode: z.enum(['preview', 'enforce']),
  logHours: z.record(logged_actions, retention_hours), accessAuditHours: retention_hours, subjectHours: z.record(subjects, positive.max(87600)),
  maxBatches: positive.min(5).max(1000), maxSweepMs: positive.max(60000), backlogIntervalSeconds: positive.max(86400),
  sweepIntervalSeconds: positive.max(86400), scanLimit: positive.max(1000), pendingSeconds: positive.min(120).max(86400),
})
export type Rule = z.infer<typeof rules>
export function validate_actions(policy: z.infer<typeof actions_schema>, retention: z.infer<typeof retention_schema>) {
  function insufficient(action: keyof typeof retention.logHours, seconds: number) {
    const hours = retention.logHours[action]
    return hours !== 'forever' && hours * 3600 < seconds
  }
  if (audit_actions.some(action => insufficient(action, retention.pendingSeconds)))
    throw new Error('Invalid audit action retention')
  const max_hours = { device: 168, phone: 168, thirdsword_identity: 24 }
  for (const subject of subjects.options) {
    if (retention.subjectHours[subject] > max_hours[subject])
      throw new Error(`Invalid ${subject} retention`)
  }
  for (const rule of Object.values(policy.rules)) {
    const seconds = Math.max(retention.pendingSeconds, rule.aggregation === 'union' ? 86400 : rule.windowSeconds)
    if (rule.actions.some(a => insufficient(a, seconds)) || rule.subjects.some(s => retention.subjectHours[s] * 3600 < seconds))
      throw new Error('Invalid actionRetention: insufficient history')
  }
}
