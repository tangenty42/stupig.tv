import { beforeEach, expect, it, vi } from 'vitest'

const query = vi.hoisted(() => vi.fn())
vi.mock('@server/lib/db', () => ({ db: { query } }))
vi.mock('@server/lib/log', () => ({ log_info: vi.fn(), log_warn: vi.fn() }))
vi.mock('@config/loader', () => ({ runtime_config: () => ({ app: { actionRetention: {
  mode: 'enforce', scanLimit: 3, pendingSeconds: 300, maxSweepMs: 5000, maxBatches: 6, backlogIntervalSeconds: 5,
} } }) }))

beforeEach(() => {
  vi.resetModules()
  query.mockReset()
})

it('stops launching batches at the deadline and rotates past slow work without counting the whole backlog', async () => {
  const { sweep_actions } = await import('./action-cleanup.service')
  vi.useFakeTimers()
  try {
    const signal = new AbortController().signal
    query.mockImplementation(async (sql: string) => {
      if (sql.startsWith('SELECT'))
        return [[{ delay_seconds: 60 }]]
      vi.advanceTimersByTime(5000)
      return [{ affectedRows: 3 }]
    })
    expect(await sweep_actions(signal)).toEqual({ retryAfterSeconds: 5 })
    expect(query).toHaveBeenCalledTimes(1)
    expect(query.mock.calls[0]![0]).toContain('UPDATE action_logs')
    expect(await sweep_actions(signal)).toEqual({ retryAfterSeconds: 5 })
    expect(query).toHaveBeenCalledTimes(2)
    expect(query.mock.calls[1]![0]).toContain('DELETE FROM action_log_subjects')
    expect(JSON.stringify(query.mock.calls)).not.toContain('COUNT(')
    await sweep_actions(AbortSignal.abort())
    expect(query).toHaveBeenCalledTimes(2)
  }
  finally { vi.useRealTimers() }
})

it.each([10, 5001])('keeps deleting on all twelve sweeps when delay sampling takes %i ms', async (duration) => {
  const { sweep_actions } = await import('./action-cleanup.service')
  vi.useFakeTimers()
  try {
    const signal = new AbortController().signal
    query.mockImplementation(async (sql: string) => {
      if (sql.startsWith('SELECT')) {
        vi.advanceTimersByTime(duration)
        return [[{ task_index: 1, delay_seconds: 60 }]]
      }
      return [{ affectedRows: sql.startsWith('DELETE FROM action_log_subjects') ? 1 : 0 }]
    })
    for (let round = 0; round < 12; round ++) {
      query.mockClear()
      expect(await sweep_actions(signal)).toBeUndefined()
      const calls = query.mock.calls.map(([sql]) => sql)
      expect(calls.filter(sql => sql.startsWith('DELETE FROM action_log_subjects'))).toHaveLength(1)
      expect(calls.filter(sql => sql.startsWith('DELETE FROM action_search_subjects'))).toHaveLength(1)
      expect(calls.filter(sql => sql.startsWith('DELETE FROM'))).toHaveLength(5)
      expect(calls).toHaveLength(7)
      expect(calls.at(- 1)).toContain('SELECT')
    }
  }
  finally { vi.useRealTimers() }
})

it('preserves the early retry when the delay sample fails with work queued', async () => {
  const { sweep_actions } = await import('./action-cleanup.service')
  query.mockImplementation(async (sql: string) => {
    if (sql.startsWith('SELECT'))
      throw new Error('sampling failed')
    return [{ affectedRows: 3 }]
  })
  expect(await sweep_actions(new AbortController().signal)).toEqual({ retryAfterSeconds: 5 })
  expect(query.mock.calls.slice(0, 6).map(([sql]) => sql.split(' ')[0])).toEqual(['UPDATE', 'DELETE', 'DELETE', 'DELETE', 'DELETE', 'DELETE'])
  expect(query.mock.calls[6]![0]).toContain('SELECT')
})
