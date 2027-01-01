import { logged_actions } from '@config/actions'
import { expect, it, vi } from 'vitest'
import { exact, filters, list_actions } from './action-admin.service'

const viewer = { id: 7, is_admin: false, permissions: [] }
const execute = vi.hoisted(() => vi.fn())
const getConnection = vi.hoisted(() => vi.fn())
vi.mock('@server/lib/db', () => ({ db: { execute, getConnection } }))
vi.mock('@config/loader', () => ({ runtime_config: () => ({ app: { actionRetention: { accessAuditHours: 24, subjectHours: { thirdsword_identity: 6 } } } }) }))

function search_transaction() {
  const query = { id: '9007199254740993', created_at: new Date(), expires_at: new Date(Date.now() + 86400000) }
  const connection = {
    beginTransaction: vi.fn(), execute: vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([[query]]),
    commit: vi.fn(), rollback: vi.fn(), release: vi.fn(),
  }
  getConnection.mockResolvedValueOnce(connection)
  return { connection, query }
}

it('combines multiple actions with a legacy status for both summaries and rows', async () => {
  const end = new Date()
  execute.mockResolvedValueOnce([[{ instant: end }]]).mockResolvedValue([[]])
  const input = filters.parse({ action: ['sms.send', 'auth.register', 'sms.send'], status: 'failed', purpose: [] })
  await list_actions(input, viewer)
  expect(execute).toHaveBeenCalledTimes(3)
  for (const [sql, params] of execute.mock.calls.slice(1)) {
    expect(sql).toContain('l.action IN (?,?) AND l.status IN (?)')
    expect(params).toEqual([expect.any(Date), end, ... logged_actions.options, 'sms.send', 'auth.register', 'failed'])
  }
})

it('keeps subject matching exact and audited with multi-value filters', async () => {
  execute.mockReset().mockResolvedValueOnce([[{ instant: new Date() }]]).mockResolvedValue([[]])
  const uuid = 'ca19127c-efde-4cd3-89da-f4b34854bfb7'
  const input = exact.parse({ app: 'test', uuid, denied_by: ['sms', 'login'], result_code: ['daily_limit', 'window_limit'] })
  const { connection, query } = search_transaction()
  await list_actions(input, viewer)
  expect(execute.mock.calls[2]![1].slice(2 + logged_actions.options.length)).toEqual(['daily_limit', 'window_limit', 'sms', 'login', 'test', uuid])
  expect(connection.execute.mock.calls[0]![0]).toContain('search_query')
  expect(connection.execute.mock.calls[2]![1]).toEqual([query.id, 'ca19127cb34854bfb7', query.created_at, new Date(+ query.created_at + 6 * 3600000)])
  expect(JSON.stringify(connection.execute.mock.calls)).not.toContain(uuid)
  expect(exact.safeParse({ ... input, uuid: [uuid] }).success).toBe(false)
  expect(filters.safeParse({ purpose: [''] }).success).toBe(false)
})

it('rolls back an empty search when its short-lived UUID hint cannot be stored', async () => {
  execute.mockReset().mockResolvedValueOnce([[{ instant: new Date() }]]).mockResolvedValue([[]])
  const { connection } = search_transaction()
  connection.execute.mockRejectedValueOnce(new Error('hint failed'))
  const input = exact.parse({ app: 'test', uuid: 'ca19127c-efde-4cd3-89da-f4b34854bfb7' })
  await expect(list_actions(input, viewer)).rejects.toThrow('hint failed')
  expect(connection.execute.mock.calls[2]![0]).toContain('INSERT INTO action_search_subjects')
  expect(connection.commit).not.toHaveBeenCalled()
  expect(connection.rollback).toHaveBeenCalledOnce()
  expect(connection.release).toHaveBeenCalledOnce()
})

it.each(['action', 'audit'] as const)('filters both summary and items by the %s record ID', async (scope) => {
  const record_id = '18446744073709551615'
  execute.mockReset().mockResolvedValueOnce([[{ instant: new Date() }]]).mockResolvedValue([[]])
  await list_actions(filters.parse({ scope, record_id }), { ... viewer, is_admin: true })
  expect(execute).toHaveBeenCalledTimes(3)
  for (const [sql, params] of execute.mock.calls.slice(1)) {
    expect(sql).toContain(scope === 'audit' ? 'FROM action_access_audit' : 'FROM action_logs')
    expect(sql).toContain('l.id=CAST(? AS UNSIGNED)')
    expect(sql).not.toContain('request_id')
    expect(params).toContain(record_id)
  }
  for (const value of ['0', '01', 'OP #42', '18446744073709551616'])
    expect(filters.safeParse({ scope, record_id: value }).success).toBe(false)
  expect(filters.safeParse({ request_id: 'ca19127c-efde-4cd3-89da-f4b34854bfb7' }).success).toBe(false)
})

it('accepts large pages and rejects invalid limits or offsets', () => {
  expect(filters.parse({ limit: 154801 }).limit).toBe(154801)
  for (const limit of [0, - 1, 1.5])
    expect(filters.safeParse({ limit }).success).toBe(false)
  expect(filters.parse({ offset: 20 }).offset).toBe(20)
  for (const offset of [- 1, 1.5, '20', Number.MAX_SAFE_INTEGER + 1])
    expect(filters.safeParse({ offset }).success).toBe(false)
})

it('keeps audits out of exact subject searches and never audits the audit rows themselves', async () => {
  const now = new Date()
  const admin = { ... viewer, is_admin: true }
  const entry = { id: '9', created_at: now, expires_at: now, action: 'inspect', actor_user_id: '7', action_log_id: '19' }
  execute.mockReset().mockResolvedValueOnce([[{ instant: now }]]).mockResolvedValueOnce([[{ action: 'inspect', count: 1 }]]).mockResolvedValueOnce([[entry]])
  const page = await list_actions(filters.parse({ scope: 'audit' }), admin)
  expect(page.summary).toEqual([])
  expect(page.items).toMatchObject([{ id: '9', kind: 'audit', action_log_id: '19' }])
  expect(execute.mock.calls.every(([sql]) => sql.startsWith('SELECT') && ! sql.includes('FROM action_logs'))).toBe(true)

  const search = exact.parse({ scope: 'action', app: 'test', uuid: 'ca19127c-efde-4cd3-89da-f4b34854bfb7' })
  const { connection } = search_transaction()
  execute.mockReset().mockResolvedValueOnce([[{ instant: now }]]).mockResolvedValue([[]])
  expect((await list_actions(search, admin)).audits).toEqual([])
  expect(execute.mock.calls.some(([sql]) => sql.includes('FROM action_access_audit'))).toBe(false)
  expect(connection.execute.mock.calls[0]![1]).toEqual([7, 24, 0, expect.any(Date), now])
  expect(connection.execute).toHaveBeenCalledTimes(3)
  expect(connection.commit).toHaveBeenCalledOnce()
})

it('rejects mixed scopes, cross-list cursors and action-only filters before reading', async () => {
  execute.mockReset()
  const admin = { ... viewer, is_admin: true }
  expect(filters.safeParse({ scope: 'all' }).success).toBe(false)
  const cursor = { created_at: new Date().toISOString(), id: '1' }
  for (const input of [
    { cursor, offset: 20 },
    { scope: 'audit', cursor },
    { scope: 'action', cursor: { ... cursor, kind: 'audit' } },
    { scope: 'audit', status: ['failed'] },
  ])
    await expect(list_actions(filters.parse(input), admin)).rejects.toMatchObject({ statusCode: 400 })
  expect(execute).not.toHaveBeenCalled()
})

it.each([false, true])('audits a large search atomically, second batch fails: %s', async (fail) => {
  const now = new Date()
  const rows = Array.from({ length: 1001 }, (_, i) => ({ id: String(i + 1), created_at: now, expires_at: now }))
  execute.mockReset().mockResolvedValueOnce([[{ instant: now }]]).mockResolvedValueOnce([[{ admitted: rows.length, limited: 0 }]]).mockResolvedValueOnce([rows])
  const { connection, query } = search_transaction()
  if (fail)
    connection.execute.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('audit failed'))
  const result = list_actions(exact.parse({ app: 'test', uuid: 'ca19127c-efde-4cd3-89da-f4b34854bfb7', limit: 154800 }), viewer)
  if (fail)
    await expect(result).rejects.toThrow('audit failed')
  else
    expect((await result).items).toHaveLength(rows.length)
  expect(connection.beginTransaction).toHaveBeenCalledOnce()
  expect(connection.execute).toHaveBeenCalledTimes(5)
  const params = connection.execute.mock.calls.slice(3).flatMap(call => call[1])
  expect(params.filter(value => value === query.id)).toHaveLength(rows.length)
  expect(params.filter(value => value === 'search')).toHaveLength(rows.length)
  expect(connection.commit).toHaveBeenCalledTimes(fail ? 0 : 1)
  expect(connection.rollback).toHaveBeenCalledTimes(fail ? 1 : 0)
  expect(connection.release).toHaveBeenCalledOnce()
})
