import { randomUUID } from 'node:crypto'
import { ApiError, SmsUnconfirmed } from '@server/errors/ApiError'
import { settings } from '@shared/settings'
import { beforeEach, expect, it, vi } from 'vitest'
import { execute_action, execute_admin_action } from './actions.service'

const db = vi.hoisted(() => ({ getConnection: vi.fn(), execute: vi.fn() }))
vi.mock('@server/lib/db', () => ({ db }))
vi.mock('@server/lib/log', () => ({ log_error: vi.fn() }))
vi.mock('@config/loader', () => ({ runtime_config: () => ({ db: { name: 'qa' }, app: { actions: settings.app.actions,
  actionRetention: { logHours: { 'sms.send': 168, 'legal.respond': 168, 'admin.change_phone': 4464 }, subjectHours: { phone: 168, device: 168 } },
  actionKeys: { current: 1, versions: [{ version: 1, secret: 'x'.repeat(32) }] } } }) }))
const payload = { action: 'sms.send', device_id: randomUUID(), phone: '13800000000', identification: 'disabled', purpose: 'register' } as const
const c = { beginTransaction: vi.fn(), commit: vi.fn(), rollback: vi.fn(), release: vi.fn(), destroy: vi.fn(), execute: vi.fn() }
const recovery = { execute: db.execute, release: vi.fn() }
const business = vi.fn()
const now = new Date()
const response = { action: 'legal.respond', actor_user_id: 7, identification: 'not_required' } as const
const decision = { type: 'policy_decision', relation: 'created', id: '18446744073709551615' } as const

it('retries only the same linked completion and preserves the committed result', async () => {
  db.execute.mockRejectedValue(new Error('lost completion'))
  const value = { id: decision.id }
  const result = await execute_action(response, async (link) => {
    await business()
    link(decision)
    return value
  })
  expect(result).toBe(value)
  expect(business).toHaveBeenCalledOnce()
  const request = c.execute.mock.calls.find(([sql]) => sql.includes('INSERT INTO action_logs'))![1][0]
  expect(db.execute).toHaveBeenCalledTimes(3)
  for (const [sql, params] of db.execute.mock.calls) {
    expect(sql).toContain('resource_type=?,resource_id=?,resource_relation=?')
    expect(params).toEqual(['succeeded', 'ok', decision.type, decision.id, decision.relation, null, request, 'succeeded'])
  }
})

it('records both accounts before an admin change and keeps the conflict without its sensitive message', async () => {
  const conflict = new ApiError(409, 'phone 13900000000')
  business.mockRejectedValueOnce(conflict)
  await expect(execute_admin_action('admin.change_phone', 7, 42, business)).rejects.toBe(conflict)
  expect(c.commit).toHaveBeenCalledBefore(business)
  expect(business).toHaveBeenCalledExactlyOnceWith()
  expect(c.execute).toHaveBeenCalledTimes(2)
  const [sql, params] = c.execute.mock.calls[1]!
  expect(sql).toContain('actor_user_id,target_user_id')
  expect(params.slice(- 2)).toEqual([7, 42])
  expect(params).not.toContain('13900000000')
  expect(db.execute.mock.calls[0]![1]).toEqual(['failed', 'conflict', null, null, null, null, params[0], 'failed'])
})

it('does not change an account if logging the admin action fails', async () => {
  c.execute.mockResolvedValueOnce([[{ instant: now }]]).mockRejectedValueOnce(new Error('unavailable'))
  await expect(execute_admin_action('admin.change_phone', 7, 42, business)).rejects.toMatchObject({ statusCode: 503 })
  expect(c.rollback).toHaveBeenCalledOnce()
  expect(business).not.toHaveBeenCalled()
})

it('only attaches a result account after successful authentication', async () => {
  const login = { action: 'auth.login.password', identification: 'disabled', device_id: randomUUID() } as const
  await execute_action(login, async complete => complete({ result_user_id: 42 }))
  await expect(execute_action(login, async (complete) => {
    complete({ result_user_id: 42 })
    throw new ApiError(401, 'invalid')
  })).rejects.toMatchObject({ statusCode: 401 })
  expect(db.execute.mock.calls.map(([, params]) => [params[0], params[5]])).toEqual([['succeeded', 42], ['failed', null]])
})

it.each([[new ApiError(409, 'rollback'), 'failed'], [new Error('lost commit'), 'unknown']] as const)('drops a provisional link after %s', async (error, status) => {
  await expect(execute_action(response, async (link) => {
    link(decision)
    throw error
  })).rejects.toBe(error)
  expect(db.execute.mock.calls[0]?.[1]).toEqual([status, expect.any(String), null, null, null, null, expect.any(String), status])
})
function respond(sql: string) {
  if (sql.includes('GET_LOCK'))
    return [[{ acquired: 1 }]]
  if (sql.includes('RELEASE_LOCK'))
    return [[{ released: 1 }]]
  if (sql.includes('AS instant'))
    return [[{ instant: now }]]
  return [[]]
}
beforeEach(() => {
  vi.resetAllMocks()
  db.getConnection.mockResolvedValue(c)
  c.execute.mockImplementation(respond)
  business.mockResolvedValue('sent')
})
it('releases partial locks, discards an ambiguous connection and does not execute business', async () => {
  c.execute.mockResolvedValueOnce([[{ acquired: 1 }]]).mockRejectedValueOnce(new Error('disconnect'))
  await expect(execute_action(payload, business)).rejects.toMatchObject({ statusCode: 503 })
  expect(c.execute).toHaveBeenLastCalledWith(expect.stringContaining('RELEASE_LOCK'), c.execute.mock.calls[0]![1].slice(0, 1))
  expect(c.destroy).toHaveBeenCalledOnce()
  expect(c.beginTransaction).not.toHaveBeenCalled()
  expect(business).not.toHaveBeenCalled()
})
it('rolls back a partial subject write and destroys on an unconfirmed release', async () => {
  c.execute.mockImplementation((sql: string) => {
    if (sql.includes('INSERT INTO action_log_subjects'))
      throw new Error('write failed')
    if (sql.includes('RELEASE_LOCK'))
      return [[{ released: null }]]
    return respond(sql)
  })
  await expect(execute_action(payload, business)).rejects.toMatchObject({ statusCode: 503 })
  expect(c.rollback).toHaveBeenCalledOnce()
  expect(c.commit).not.toHaveBeenCalled()
  expect(c.destroy).toHaveBeenCalledOnce()
  expect(business).not.toHaveBeenCalled()
})
it('resolves a lost commit receipt by request UUID and retries only completion', async () => {
  db.getConnection.mockResolvedValueOnce(c).mockResolvedValueOnce(recovery)
  c.commit.mockRejectedValueOnce(new Error('connection lost'))
  db.execute.mockResolvedValueOnce([[{ admitted: 1 }]]).mockRejectedValueOnce(new Error('write failed')).mockRejectedValueOnce(new Error('write failed')).mockRejectedValueOnce(new Error('write failed'))
  await expect(execute_action(payload, business)).resolves.toBe('sent')
  expect(business).toHaveBeenCalledOnce()
  expect(c.destroy).toHaveBeenCalledBefore(business)
  expect(recovery.release).toHaveBeenCalledBefore(business)
  const uuid = c.execute.mock.calls.find(([sql]) => sql.includes('INSERT INTO action_logs'))![1][0]
  expect(db.execute).toHaveBeenNthCalledWith(1, expect.stringContaining('request_id=UUID_TO_BIN'), [uuid])
  expect(db.execute).toHaveBeenCalledTimes(4)
  expect(db.execute).toHaveBeenLastCalledWith(expect.stringContaining('status=\'pending\''), ['succeeded', 'ok', null, null, null, null, uuid, 'succeeded'])
})
it('commits a denial without a cooldown and never invokes the callback', async () => {
  c.execute.mockImplementation((sql: string) => sql.includes('JOIN action_logs') ? [[{ id: '5', action: 'sms.send', type: 'device', created_at: now, cooldown_until: new Date(+ now + 60000) }]] : respond(sql))
  await expect(execute_action(payload, business)).rejects.toMatchObject({ statusCode: 429 })
  expect(c.commit).toHaveBeenCalledBefore(c.release)
  expect(c.execute.mock.calls.find(([sql]) => sql.includes('INSERT INTO action_logs'))![1].slice(6, 11)).toEqual([false, 'rate_limited', 'cooldown', 'sms', null])
  expect(business).not.toHaveBeenCalled()
})

it.each([
  [new SmsUnconfirmed(), 'unknown', 'supplier_unconfirmed'],
  [new ApiError(502, 'rejected'), 'failed', 'supplier_rejected'],
  [new Error('connection lost'), 'unknown', 'indeterminate'],
] as const)('records the outcome without resending on %s', async (error, status, code) => {
  business.mockRejectedValueOnce(error)
  await expect(execute_action(payload, business)).rejects.toBe(error)
  expect(c.release).toHaveBeenCalledBefore(business)
  expect(business).toHaveBeenCalledOnce()
  expect(db.execute).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('UPDATE action_logs'), [status, code, null, null, null, null, expect.any(String), status])
})

it('does not run the callback when a commit cannot be confirmed', async () => {
  db.getConnection.mockResolvedValueOnce(c).mockResolvedValueOnce(recovery)
  c.commit.mockRejectedValueOnce(new Error('connection lost'))
  db.execute.mockResolvedValueOnce([[]])
  await expect(execute_action(payload, business)).rejects.toMatchObject({ statusCode: 503 })
  expect(business).not.toHaveBeenCalled()
  expect(c.destroy).toHaveBeenCalledOnce()
  expect(c.commit).toHaveBeenCalledOnce()
})

it('returns a late pool grant unused and spends only the remaining budget on locks', async () => {
  vi.useFakeTimers()
  try {
    db.getConnection.mockImplementationOnce(() => new Promise(resolve => setTimeout(resolve, 2500, c)))
    const denied = expect(execute_action(payload, business)).rejects.toMatchObject({ statusCode: 503 })
    await vi.advanceTimersByTimeAsync(2000)
    await denied
    expect(c.release).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(500)
    expect(c.release).toHaveBeenCalledOnce()
    expect(c.execute).not.toHaveBeenCalled()
    expect(business).not.toHaveBeenCalled()
    db.getConnection.mockImplementationOnce(() => new Promise(resolve => setTimeout(resolve, 1500, c)))
    const allowed = execute_action(payload, business)
    await vi.advanceTimersByTimeAsync(1500)
    await expect(allowed).resolves.toBe('sent')
    expect(c.execute.mock.calls[0]![1][1]).toBeCloseTo(0.5)
  }
  finally { vi.useRealTimers() }
})

it('bounds the second checkout after an ambiguous commit by the original deadline', async () => {
  vi.useFakeTimers()
  try {
    c.commit.mockImplementationOnce(async () => {
      vi.advanceTimersByTime(1500)
      throw new Error('lost receipt')
    })
    db.getConnection.mockResolvedValueOnce(c).mockImplementationOnce(() => new Promise(resolve => setTimeout(resolve, 600, recovery)))
    const denied = expect(execute_action(payload, business)).rejects.toMatchObject({ statusCode: 503 })
    await vi.advanceTimersByTimeAsync(2000)
    await denied
    await vi.advanceTimersByTimeAsync(100)
    expect(recovery.release).toHaveBeenCalledOnce()
    expect(recovery.execute).not.toHaveBeenCalled()
    expect(business).not.toHaveBeenCalled()
  }
  finally { vi.useRealTimers() }
})
