import type { MigrationContext } from './contract'
import { describe, expect, it, vi } from 'vitest'
import migration from '../../migrations/20261227000300_retire_attachment_legacy_fields'

const retained = {
  content_transfer_sessions: 'id actor_id scope_id operation status intent revision result expected_size execution_epoch executor_id lease_until active_attempt_id source_attachment_id target_parent_id target_name_key reserved_parent_id reserved_name_key reserved_source_id',
  content_transfer_attempts: 'id session_id execution_epoch target_key upload_id part_size status cleanup_required',
  content_transfer_parts: 'attempt_id part_number byte_length etag',
  content_upload_part_grants: 'attempt_id part_number byte_length content_md5',
  content_image_jobs: 'id status intent execution_epoch active_attempt_id result error_code',
  content_image_attempts: 'id job_id display_key fallback_key cleanup_required adopted',
}
const retired = {
  content_transfer_sessions: 'error_code replacement_attachment_id',
  content_transfer_attempts: 'revision object_etag oss_version_id',
  content_transfer_parts: 'range_start',
  content_image_attempts: 'execution_epoch',
}

function fixture() {
  const fields = new Map<string, Set<string>>()
  for (const [table, names] of [... Object.entries(retained), ... Object.entries(retired)])
    fields.set(table, new Set([... (fields.get(table) ?? []), ... names.split(' ')]))
  const counts = { non_null_error_codes: 0, legacy_transfers: 0, legacy_replacements: 0, legacy_image_jobs: 0 }
  const changes: string[] = []
  const assert_active = vi.fn(async () => {})
  const execute = async (sql: string, tables: string[]) => {
    expect(sql).toContain('information_schema.columns WHERE table_schema=DATABASE()')
    return [tables.flatMap(tbl => Array.from(fields.get(tbl) ?? [], col => ({ tbl, col })))]
  }
  const query = async (sql: string) => {
    if (sql.startsWith('SELECT')) {
      const sessions = fields.get('content_transfer_sessions')!
      expect(sql.includes('COUNT(error_code)')).toBe(sessions.has('error_code'))
      expect(sql.includes('replacement_attachment_id IS NOT NULL')).toBe(sessions.has('replacement_attachment_id'))
      expect(sql.match(/status IN \('queued', 'uploading', 'running', 'verifying'\)/g)).toHaveLength(2)
      expect(sql).toContain('JSON_CONTAINS_PATH(intent, \'one\', \'$.replacement\')')
      expect(sql).toContain('FROM content_image_jobs WHERE status NOT IN (\'completed\', \'cancelled\')')
      for (const path of ['purpose', 'image.mode', 'redacted_policy', 'image.redacted_policy', 'mode'])
        expect(sql).toContain(`intent->>'$.${path}'`)
      return [[counts]]
    }
    const table = /^ALTER TABLE (\w+) /.exec(sql)?.[1]
    if (! table)
      throw new Error('Unexpected SQL')
    changes.push(table)
    for (const match of sql.matchAll(/DROP COLUMN (\w+)/g))
      expect(fields.get(table)?.delete(match[1]!)).toBe(true)
    return []
  }
  const context = { db: { execute, query }, assert_active } as unknown as MigrationContext
  return { context, fields, changes, assert_active, counts }
}

describe('retire unused attachment fields', () => {
  it('drops only the seven old columns during maintenance and preserves upload and cleanup state', async () => {
    const { context, changes, fields, counts } = fixture()
    expect(migration.execution).toBe('maintenance')
    expect(await migration.plan(context)).toMatchObject({
      blocked: false, counts: { ... counts, pending_columns: 7, missing_dependencies: 0, partial_groups: 0 },
    })
    expect(await migration.verify(context)).toBe(false)
    expect(changes).toEqual([])
    await migration.apply(context)
    expect(await migration.verify(context)).toBe(true)
    expect((await migration.plan(context)).counts?.pending_columns).toBe(0)
    expect(changes).toEqual(Object.keys(retired))
    expect(Object.fromEntries(Array.from(fields, ([table, names]) => [table, [... names].join(' ')]))).toEqual(retained)
  })

  it.each(['non_null_error_codes', 'legacy_transfers', 'legacy_replacements', 'legacy_image_jobs'] as const)('rechecks %s before any DDL', async (key) => {
    const { context, changes, counts } = fixture()
    expect((await migration.plan(context)).blocked).toBe(false)
    counts[key] = 2
    expect(await migration.plan(context)).toMatchObject({ blocked: true, counts: { [key]: 2 } })
    await expect(migration.apply(context)).rejects.toThrow('已停止清理旧字段')
    expect(changes).toEqual([])
  })

  it.each([
    ['content_transfer_sessions', 'replacement_attachment_id', 'partial_groups'],
    ['content_transfer_attempts', 'revision', 'partial_groups'],
    ['content_transfer_sessions', 'result', 'missing_dependencies'],
    ['content_transfer_attempts', 'execution_epoch', 'missing_dependencies'],
    ['content_transfer_parts', 'etag', 'missing_dependencies'],
    ['content_upload_part_grants', 'content_md5', 'missing_dependencies'],
    ['content_image_jobs', 'execution_epoch', 'missing_dependencies'],
    ['content_image_attempts', 'cleanup_required', 'missing_dependencies'],
  ] as const)('refuses schema drift at %s.%s', async (table, column, reason) => {
    const { context, fields, changes } = fixture()
    expect(fields.get(table)!.delete(column)).toBe(true)
    expect(await migration.plan(context)).toMatchObject({ blocked: true, counts: { [reason]: 1 } })
    await expect(migration.apply(context)).rejects.toThrow('已停止清理旧字段')
    expect(await migration.verify(context)).toBe(false)
    expect(changes).toEqual([])
  })

  it.each([1, 2, 3])('resumes after %i committed tables without reading removed fields or repeating DDL', async (count) => {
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
    expect(changes).toEqual(Object.keys(retired))
  })
})
