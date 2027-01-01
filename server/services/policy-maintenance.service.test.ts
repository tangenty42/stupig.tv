import { beforeEach, expect, it, vi } from 'vitest'

const connection = vi.hoisted(() => ({
  beginTransaction: vi.fn(), query: vi.fn(), execute: vi.fn(), commit: vi.fn(), rollback: vi.fn(), release: vi.fn(),
}))
const cleanup = vi.hoisted(() => vi.fn())
vi.mock('@server/lib/db', () => ({ db: { getConnection: async () => connection, query: cleanup } }))
vi.mock('@server/services/content-attachments.service', () => ({}))
const { sweep_policies } = await import('./policy-maintenance.service')

beforeEach(() => {
  vi.resetAllMocks()
  cleanup.mockResolvedValue([{ affectedRows: 0 }])
})

it('queues one directory refresh per locked batch and requests another sweep for a full batch', async () => {
  const rows = Array.from({ length: 100 }, (_, i) => ({ id: String(i + 1) }))
  connection.query.mockResolvedValueOnce([rows])
  expect(await sweep_policies(new AbortController().signal)).toEqual({ retryAfterSeconds: 2 })
  expect(connection.query).toHaveBeenNthCalledWith(1, expect.stringContaining('FOR UPDATE SKIP LOCKED'))
  expect(connection.execute).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('INSERT INTO content_sync_outbox'),
    [expect.any(String), 'policies:all', expect.any(String)])
  expect(connection.query).toHaveBeenNthCalledWith(2, expect.stringContaining('SET notified_at='), [rows.map(row => row.id)])
  expect(connection.execute).toHaveBeenCalledBefore(connection.commit)
  expect(connection.commit).toHaveBeenCalledBefore(cleanup)
})

it('rolls back the queued notification if the activation marker cannot be written', async () => {
  connection.query.mockResolvedValueOnce([[{ id: '42' }]]).mockRejectedValueOnce(new Error('cannot stamp'))
  await expect(sweep_policies(new AbortController().signal)).rejects.toThrow('cannot stamp')
  expect(connection.execute).toHaveBeenCalledBefore(connection.rollback)
  expect(connection.commit).not.toHaveBeenCalled()
  expect(cleanup).not.toHaveBeenCalled()
})

it('leaves a claimed batch pending if the runner stops during the lock query', async () => {
  const controller = new AbortController()
  connection.query.mockImplementationOnce(async () => {
    controller.abort()
    return [[{ id: '42' }]]
  })
  await sweep_policies(controller.signal)
  expect(connection.query).toHaveBeenCalledOnce()
  expect(connection.execute).not.toHaveBeenCalled()
  expect(connection.release).toHaveBeenCalledOnce()
  expect(cleanup).not.toHaveBeenCalled()
})

it('still cleans up stale visits without notifying the directory when no version is due', async () => {
  connection.query.mockResolvedValueOnce([[]])
  cleanup.mockResolvedValueOnce([{ affectedRows: 500 }])
  expect(await sweep_policies(new AbortController().signal)).toEqual({ retryAfterSeconds: 2 })
  expect(connection.execute).not.toHaveBeenCalled()
  expect(cleanup).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('DELETE FROM content_story_readers'))
})
