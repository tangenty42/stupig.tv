import type { MigrationContext } from './contract'
import { describe, expect, it, vi } from 'vitest'
import migration from '../../migrations/20261227000000_retire_story_snapshots'

const story = 'content_stories'
const draft = 'content_story_drafts'
const obsolete = {
  [story]: ['title', 'label', 'description', 'cover', 'cover_version', 'event_precision', 'event_dates', 'public_html_body', 'revision', 'body_revision'],
  [draft]: ['draft_revision'],
}

function fixture() {
  const fields = {
    [story]: new Set(['id', 'namespace_revision', 'entry_kind', ... obsolete[story]]),
    [draft]: new Set(['id', 'story_id', 'entry_id', 'created_by', 'lease_epoch', 'published_main_revision', ... obsolete[draft]]),
  }
  const invalid = { [story]: 0, [draft]: 0 }
  const drops: string[] = []
  const assert_active = vi.fn(async () => {})
  const query = async (sql: string) => {
    const table = sql.includes(draft) ? draft : story
    if (sql === `SHOW COLUMNS FROM ${table}`)
      return [Array.from(fields[table], Field => ({ Field }))]
    if (sql.startsWith('SELECT')) {
      expect(fields[table].has(obsolete[table][0]!)).toBe(true)
      return [[{ invalid: String(invalid[table]) }]]
    }
    if (! sql.startsWith(`ALTER TABLE ${table} `))
      throw new Error('Unexpected SQL')
    const retired = Array.from(sql.matchAll(/DROP COLUMN (\w+)/g), match => match[1]!)
    expect(retired).toEqual(obsolete[table])
    for (const name of retired)
      expect(fields[table].delete(name)).toBe(true)
    drops.push(table)
    return []
  }
  const context = { db: { query }, assert_active } as unknown as MigrationContext
  return { context, fields, invalid, drops, assert_active }
}

describe('retire obsolete story and draft fields', () => {
  it('requires maintenance and the previous source comparison', async () => {
    const { context, fields, drops } = fixture()
    expect(migration.execution).toBe('maintenance')
    fields[draft].add('markdown')
    await expect(migration.apply(context)).rejects.toThrow('旧源码核对')
    expect(drops).toEqual([])
  })

  it.each([story, draft] as const)('blocks both changes on a mismatch in %s', async (table) => {
    const { context, invalid, drops } = fixture()
    expect((await migration.plan(context)).blocked).toBe(false)
    invalid[table] = 1
    await expect(migration.apply(context)).rejects.toThrow('核对未通过')
    expect(drops).toEqual([])
  })

  it('refuses an unrecognized partial schema', async () => {
    const { context, fields, drops } = fixture()
    fields[story].delete('title')
    expect((await migration.plan(context)).blocked).toBe(true)
    await expect(migration.apply(context)).rejects.toThrow('核对未通过')
    expect(drops).toEqual([])
  })

  it('rechecks the remaining table after interruption and keeps leases and ownership keys', async () => {
    const { context, fields, invalid, drops, assert_active } = fixture()
    assert_active.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('fenced'))
    await expect(migration.apply(context)).rejects.toThrow('fenced')
    expect(drops).toEqual([story])
    expect(await migration.verify(context)).toBe(false)
    invalid[draft] = 1
    await expect(migration.apply(context)).rejects.toThrow('核对未通过')
    invalid[draft] = 0
    await migration.apply(context)
    expect(await migration.verify(context)).toBe(true)
    await migration.apply(context)
    expect(drops).toEqual([story, draft])
    expect([... fields[story]]).toEqual(['id', 'namespace_revision', 'entry_kind'])
    expect([... fields[draft]]).toEqual(['id', 'story_id', 'entry_id', 'created_by', 'lease_epoch', 'published_main_revision'])
  })
})
