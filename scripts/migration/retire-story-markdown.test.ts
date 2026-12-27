import type { MigrationContext } from './contract'
import { describe, expect, it, vi } from 'vitest'
import migration from '../../migrations/20261226000000_retire_story_markdown'

const story = 'content_stories'
const draft = 'content_story_drafts'

function fixture() {
  const columns = new Set([story, draft])
  const rows = {
    [story]: { total: '3', advanced: '1', invalid: '0' },
    [draft]: { total: '2', advanced: '2', invalid: '0' },
  }
  const dropped: string[] = []
  const assert_active = vi.fn(async () => {})
  const query = vi.fn(async (sql: string) => {
    const table = sql.includes(draft) ? draft : story
    if (sql.startsWith('SHOW COLUMNS'))
      return [columns.has(table) ? [{ Field: 'markdown' }] : []]
    if (! columns.has(table))
      throw new Error('missing column')
    if (sql.startsWith('SELECT'))
      return [[rows[table]]]
    if (sql === `ALTER TABLE ${table} DROP COLUMN markdown`) {
      columns.delete(table)
      dropped.push(table)
      return []
    }
    throw new Error('unexpected write')
  })
  const context = { db: { query }, assert_active } as unknown as MigrationContext
  return { context, columns, rows, dropped, assert_active, query }
}

describe('retire checked story snapshots', () => {
  it('plans both columns with counts only, including advanced sources', async () => {
    const { context, dropped } = fixture()
    expect(migration.execution).toBe('maintenance')
    expect(await migration.verify(context)).toBe(false)
    expect(await migration.plan(context)).toMatchObject({
      counts: {
        story_column: 1, story_snapshots: 3, story_advanced: 1, story_invalid: 0,
        draft_column: 1, draft_snapshots: 2, draft_advanced: 2, draft_invalid: 0,
      },
      blocked: false,
    })
    expect(dropped).toEqual([])
  })

  it.each([story, draft] as const)('rechecks %s before either DDL, even after a clean plan', async (table) => {
    const { context, rows, dropped } = fixture()
    expect((await migration.plan(context)).blocked).toBe(false)
    rows[table].invalid = '1'
    await expect(migration.apply(context)).rejects.toThrow('未通过核对')
    expect((await migration.plan(context)).blocked).toBe(true)
    expect(dropped).toEqual([])
  })

  it('recovers from losing execution rights after one DDL and rechecks the remaining data', async () => {
    const { context, assert_active, rows, dropped } = fixture()
    assert_active.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('fenced'))
    await expect(migration.apply(context)).rejects.toThrow('fenced')
    expect(dropped).toEqual([story])
    expect(await migration.verify(context)).toBe(false)
    rows[draft].invalid = '1'
    await expect(migration.apply(context)).rejects.toThrow('未通过核对')
    expect(dropped).toEqual([story])
    rows[draft].invalid = '0'
    await migration.apply(context)
    expect(await migration.verify(context)).toBe(true)
    await migration.apply(context)
    expect(dropped).toEqual([story, draft])
  })

  it('handles an empty publication table and a previously removed draft column', async () => {
    const { context, columns, rows, dropped } = fixture()
    columns.delete(draft)
    rows[story] = { total: '0', advanced: '0', invalid: '0' }
    expect(await migration.plan(context)).toMatchObject({ counts: { story_snapshots: 0, draft_column: 0 }, blocked: false })
    await migration.apply(context)
    expect(dropped).toEqual([story])
    expect(await migration.verify(context)).toBe(true)
  })
})
