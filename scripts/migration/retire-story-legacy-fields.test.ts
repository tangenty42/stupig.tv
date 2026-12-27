import type { MigrationContext } from './contract'
import { describe, expect, it, vi } from 'vitest'
import migration from '../../migrations/20261227000200_retire_story_legacy_fields'

const retained = {
  content_stories: 'id entry_kind namespace_revision',
  content_story_drafts: 'id story_id entry_id created_by create_request_id namespace_revision title_revision published_main_revision lease_epoch',
  content_title_namespace: 'id revision',
  content_reference_journals: 'scope_id revision entry_index node_id from_ref to_ref from_key to_key is_folder created_at',
  content_attachments: 'original_key display_key fallback_key node_revision image_revision read_revision',
  content_entries: 'created_by created_at',
  content_versions: 'version revision source_revision created_at updated_at updated_by',
  content_story_views: 'story_id total',
  content_story_readers: 'story_id user_id last_viewed_at visits_epoch',
}
const retired = {
  content_stories: 'created_by created_at updated_at namespace_floor',
  content_story_drafts: 'updated_by created_at updated_at',
  content_title_namespace: 'revision_floor',
  content_attachments: 'source_display_key is_edited',
  content_story_visits: 'story_id visitor_key user_id last_viewed_at',
}

function fixture() {
  const fields = new Map<string, Set<string>>()
  for (const [table, names] of [... Object.entries(retained), ... Object.entries(retired)])
    fields.set(table, new Set([... (fields.get(table) ?? []), ... names.split(' ')]))
  const changes: string[] = []
  const assert_active = vi.fn(async () => {})
  const execute = async (sql: string, tables: string[]) => {
    expect(sql).toContain('information_schema.columns WHERE table_schema=DATABASE()')
    return [tables.flatMap(tbl => Array.from(fields.get(tbl) ?? [], col => ({ tbl, col })))]
  }
  const query = async (sql: string) => {
    changes.push(sql)
    if (sql === 'DROP TABLE content_story_visits') {
      expect(fields.delete('content_story_visits')).toBe(true)
      return []
    }
    const table = /^ALTER TABLE (\w+) /.exec(sql)?.[1]
    if (! table)
      throw new Error('Unexpected SQL')
    for (const match of sql.matchAll(/DROP COLUMN (\w+)/g))
      expect(fields.get(table)?.delete(match[1]!)).toBe(true)
    return []
  }
  const context = { db: { execute, query }, assert_active } as unknown as MigrationContext
  return { context, fields, changes, assert_active }
}

describe('retire unused story fields and pre-consent visits', () => {
  it('drops only the ten legacy columns, their dependencies and the old table during maintenance', async () => {
    const { context, fields, changes } = fixture()
    expect(migration.execution).toBe('maintenance')
    expect(await migration.plan(context)).toMatchObject({
      blocked: false,
      counts: { pending_columns: 10, old_visits_table: 1, missing_dependencies: 0, partial_groups: 0, unexpected_visits: 0 },
    })
    expect(changes).toEqual([])
    await migration.apply(context)
    expect(await migration.verify(context)).toBe(true)
    expect(changes[0]).toContain('DROP FOREIGN KEY fk_content_stories_creator')
    expect(changes[0]).toContain('DROP INDEX idx_content_stories_created_by')
    expect(changes[0]).toContain('DROP INDEX idx_content_stories_updated_at')
    expect(changes[1]).toContain('DROP INDEX idx_content_draft_updated')
    expect(Object.fromEntries(Array.from(fields, ([table, names]) => [table, [... names].join(' ')]))).toEqual(retained)
  })

  it.each([
    ['content_story_drafts', 'created_by'],
    ['content_title_namespace', 'revision'],
    ['content_stories', 'namespace_revision'],
    ['content_reference_journals', 'from_ref'],
    ['content_story_readers', 'visits_epoch'],
    ['content_story_views', 'total'],
    ['content_attachments', 'image_revision'],
    ['content_attachments', 'is_edited'],
    ['content_story_visits', 'visitor_key'],
  ] as const)('refuses all DDL when %s.%s is unexpectedly absent', async (table, column) => {
    const { context, fields, changes } = fixture()
    expect(fields.get(table)!.delete(column)).toBe(true)
    expect((await migration.plan(context)).blocked).toBe(true)
    await expect(migration.apply(context)).rejects.toThrow('档案结构与预期不符')
    expect(changes).toEqual([])
    expect(await migration.verify(context)).toBe(false)
  })

  it('rechecks the shape of the old table after planning', async () => {
    const { context, fields, changes } = fixture()
    expect((await migration.plan(context)).blocked).toBe(false)
    fields.get('content_story_visits')!.add('unexpected')
    await expect(migration.apply(context)).rejects.toThrow('档案结构与预期不符')
    expect(changes).toEqual([])
  })

  it.each([1, 2, 3, 4])('resumes after %i committed ALTER statements without repeating any change', async (count) => {
    const { context, changes, assert_active } = fixture()
    for (let i = 0; i < count; i ++)
      assert_active.mockResolvedValueOnce(undefined)
    assert_active.mockRejectedValueOnce(new Error('fenced'))
    await expect(migration.apply(context)).rejects.toThrow('fenced')
    expect(changes).toHaveLength(count)
    expect(await migration.verify(context)).toBe(false)
    await migration.apply(context)
    expect(await migration.verify(context)).toBe(true)
    await migration.apply(context)
    expect(changes).toHaveLength(5)
    expect(changes.at(- 1)).toBe('DROP TABLE content_story_visits')
  })
})
