import type { Connection } from 'mysql2/promise'
import { expect, it, vi } from 'vitest'
import { append_reference_journal } from './reference-journal.repository'

it('appends a journal batch with normalized searchable keys while keeping authored names', async () => {
  const execute = vi.fn()
  const connection = { execute } as unknown as Connection
  await append_reference_journal(connection, 3, 1, [{ node_id: 23, from: 'ATT://E\u0301.PNG', to: 'att://Photo.PNG' }])
  expect(execute).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('INSERT INTO content_reference_journals'),
    [3, 1, 0, 23, 'ATT://E\u0301.PNG', 'att://Photo.PNG', 'att://é.png', 'att://photo.png', false])
})

it('does not delete journal history when a batch follows an older retention window', async () => {
  const execute = vi.fn()
  await append_reference_journal({ execute } as unknown as Connection, 3, 10000, [])
  expect(execute).toHaveBeenCalledTimes(1)
})

it('keeps one revision and a continuous index across large rename inserts', async () => {
  const execute = vi.fn()
  const changes = Array.from({ length: 501 }, (_, index) => ({ node_id: index + 1, from: `att://old/${index}`, to: `att://new/${index}` }))
  await append_reference_journal({ execute } as unknown as Connection, 3, 7, changes)
  expect(execute).toHaveBeenCalledTimes(2)
  expect(execute.mock.calls[0]![1]).toHaveLength(500 * 9)
  expect(execute.mock.calls[1]![1]).toEqual([3, 7, 500, 501, 'att://old/500', 'att://new/500', 'att://old/500', 'att://new/500', false])
})
