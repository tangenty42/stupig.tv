import type { MigrationDatabase } from '../migration/contract'
import { expect, it, vi } from 'vitest'
import { scan_legacy_story_caches } from './cache-preflight'

it('classifies retired STML with the first backfill grammar, including the old scheme and card tag', async () => {
  const rows = [
    { id: '1', source_revision: '9', markdown: '---\ntitle: Source\ndesc: 摘要\n---\n\n<p><story-card src="content://Target" /></p>' },
    { id: '2', source_revision: '1', markdown: '---\ntitle: Invalid\n---\n\n<unknown-tag />' },
    { id: '3', source_revision: '1', markdown: `---\ntitle: Large\n---\n\n${'<p>x</p>\n'.repeat(18_000)}` },
  ]
  const query = vi.fn().mockResolvedValue([[{ Field: 'markdown' }]])
  const execute = vi.fn().mockResolvedValueOnce([rows]).mockResolvedValueOnce([[]])
  const counts = await scan_legacy_story_caches({ query, execute } as unknown as MigrationDatabase)
  expect(counts).toEqual({ total: 3, cacheable: 1, invalid: 1, oversized: 1 })
  expect(execute.mock.calls.map(([, params]) => params)).toEqual([['0'], ['3']])
  expect(execute.mock.calls.every(([sql]) => sql.startsWith('SELECT'))).toBe(true)
  expect(rows[0]!.markdown).toContain('content://Target')
})

it('does not scan a database after its source snapshot has been retired', async () => {
  const query = vi.fn().mockResolvedValue([[]])
  const execute = vi.fn()
  await expect(scan_legacy_story_caches({ query, execute } as unknown as MigrationDatabase)).rejects.toThrow('首次切换前')
  expect(execute).not.toHaveBeenCalled()
})
