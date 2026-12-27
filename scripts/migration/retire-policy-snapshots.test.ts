import type { MigrationContext } from './contract'
import { describe, expect, it, vi } from 'vitest'
import migration from '../../migrations/20261227000400_retire_policy_snapshots'
import { policy_body_hash } from '../../server/services/content/policy-body-evidence'

// The maintenance build resolves the original STML implementation. These mocks
// exercise the comparison rules without substituting today's authoring format.
vi.mock('@shared/policies', () => ({
  policy_text: { parse: (value: unknown) => value },
  policy_stml_source: (text: unknown) => JSON.stringify(text),
  parse_policy_stml: (source: string) => ({
    metadata: JSON.parse(source), document: { nodes: [], frontMatter: { bodyFrom: 7 } },
  }),
  render_policy: (source: string) => [{ text: source }],
}))

const schema = {
  migration_runs: 'filename status finished_at',
  policies: 'id entry_id entry_kind kind sort_order legacy_policy_key created_at',
  content_entries: 'id kind key created_at',
  content_versions: 'id entry_id version base_version_id restored_from revision source source_revision source_hash metadata analysis created_by updated_by published_by published_at effective_at cancelled_by cancelled_at',
  policy_version_settings: 'version_id entry_id policy_id version confirmation_epoch content_hash hash_version legacy_signing_material published_by publish_id publish_hash notified_at',
  account_policy_decisions: 'id user_id policy_id policy_version_id decision submission_id',
  account_policy_receipts: 'user_id submission_id payload_hash decision_id',
  policy_versions: 'id policy_id version confirmation_epoch base_version_id restored_from draft_revision draft_slot title summary source scope format_version body_tree content_hash updated_by published_by published_at effective_at cancelled_by cancelled_at notified_at publish_id publish_hash',
}

function snapshot(version: number | null) {
  const text = { title: '协议', summary: '摘要', scope: {}, source: '<p>原文</p>', change_summary: '发布说明' }
  return {
    row_id: version === null ? '9007199254740994' : '9007199254740993', version,
    title: text.title, summary: text.summary, scope: text.scope, old_source: text.source, body_tree: [{ text: text.source }],
    policy_key: 'terms', kind: 'agreement', source: JSON.stringify(text), metadata: { ... text },
    signing: { format: 1, key: 'terms', kind: 'agreement', ... text },
    evidence: policy_body_hash({ nodes: [], frontMatter: { bodyFrom: 7 } }),
    matched: 1, advanced: 0,
  }
}

function fixture() {
  const fields = new Map(Object.entries(schema).map(([table, names]) => [table, new Set(names.split(' '))]))
  const checks = { completed: 4, current_links: 5, external_links: 0, invalid_entries: 0, invalid_decisions: 0, invalid_receipts: 0 }
  const publication = snapshot(1)
  const draft = snapshot(null)
  const changes: string[] = []
  const assert_active = vi.fn(async () => {})
  const execute = async (sql: string, params: string[]) => {
    if (sql.includes('FROM information_schema.columns'))
      return [params.flatMap(tbl => Array.from(fields.get(tbl) ?? [], col => ({ tbl, col })))]
    if (sql.includes('FROM migration_runs')) {
      expect(params).toContain('20261214130000_content_engine_backfill.ts')
      expect(sql).toContain('status=\'completed\' AND finished_at IS NOT NULL')
      expect(sql).toContain('d.id=r.decision_id AND d.user_id=r.user_id')
      expect(sql.includes('p.legacy_policy_key')).toBe(fields.get('policies')!.has('legacy_policy_key'))
      return [[checks]]
    }
    expect(sql).toContain('FROM policy_versions o')
    expect(fields.has('policy_versions')).toBe(true)
    expect(sql).toContain('s.confirmation_epoch<=>o.confirmation_epoch')
    expect(sql).toContain('s.publish_id<=>o.publish_id AND s.publish_hash<=>o.publish_hash')
    expect(sql).toContain('s.content_hash=o.content_hash')
    expect(sql).toContain('v.cancelled_at<v.effective_at')
    expect(sql).toContain('s.notified_at>=v.effective_at')
    expect(sql).toContain('v.source_hash=UNHEX(SHA2(CAST(v.source AS BINARY),256))')
    if (params[0] === '0')
      return [[publication]]
    if (params[0] === publication.row_id)
      return [[draft]]
    expect(params).toEqual([draft.row_id])
    return [[]]
  }
  const query = async (sql: string) => {
    changes.push(sql)
    if (sql === 'DROP TABLE policy_versions') {
      expect(fields.delete('policy_versions')).toBe(true)
      return []
    }
    expect(sql).toBe('ALTER TABLE policies DROP COLUMN legacy_policy_key, DROP COLUMN created_at')
    expect(fields.has('policy_versions')).toBe(false)
    expect(fields.get('policies')!.delete('legacy_policy_key')).toBe(true)
    expect(fields.get('policies')!.delete('created_at')).toBe(true)
    return []
  }
  const context = { db: { execute, query }, assert_active, signal: new AbortController().signal } as unknown as MigrationContext
  return { context, changes, checks, fields, assert_active, publication, draft }
}

describe('retire policy snapshots', () => {
  it('checks the original versions before removing only their old table and the two policy columns', async () => {
    const { context, changes } = fixture()
    expect(migration.execution).toBe('maintenance')
    expect(await migration.plan(context)).toMatchObject({
      blocked: false,
      counts: { old_table: 1, old_columns: 2, publications: 1, drafts: 1, advanced_drafts: 0 },
    })
    expect(await migration.verify(context)).toBe(false)
    expect(changes).toEqual([])
    await migration.apply(context)
    expect(await migration.verify(context)).toBe(true)
    await migration.apply(context)
    expect(changes).toEqual(['DROP TABLE policy_versions', 'ALTER TABLE policies DROP COLUMN legacy_policy_key, DROP COLUMN created_at'])
  })

  it.each(['current_links', 'external_links', 'invalid_entries', 'invalid_decisions', 'invalid_receipts'] as const)('rechecks %s before any DDL', async (reason) => {
    const { context, checks, changes } = fixture()
    expect((await migration.plan(context)).blocked).toBe(false)
    checks[reason] = reason === 'current_links' ? 4 : 1
    await expect(migration.apply(context)).rejects.toThrow('已停止移除旧快照')
    expect(changes).toEqual([])
  })

  it.each([
    ['policies', 'legacy_policy_key'],
    ['policy_versions', 'source'],
    ['content_entries', 'kind'],
    ['content_versions', 'analysis'],
    ['policy_version_settings', 'legacy_signing_material'],
    ['account_policy_decisions', 'policy_version_id'],
    ['account_policy_receipts', 'payload_hash'],
  ] as const)('blocks when %s.%s is unexpectedly absent', async (table, field) => {
    const { context, fields, changes } = fixture()
    fields.get(table)!.delete(field)
    expect((await migration.plan(context)).blocked).toBe(true)
    await expect(migration.apply(context)).rejects.toThrow('已停止移除旧快照')
    expect(changes).toEqual([])
  })

  it.each([
    { matched: 0 },
    { matched: null },
    { old_source: '<p>不同原文</p>' },
    { source: 'different source' },
    { signing: null },
    { signing: { ... snapshot(1).signing, key: 'privacy' } },
    { metadata: { ... snapshot(1).metadata, summary: '不同摘要' } },
    { evidence: '0'.repeat(64) },
    { body_tree: [] },
  ])('refuses inconsistent publication evidence %#', async (patch) => {
    const { context, publication, changes } = fixture()
    Object.assign(publication, patch)
    expect(await migration.plan(context)).toMatchObject({ blocked: true, counts: { invalid_publications: 1 } })
    await expect(migration.apply(context)).rejects.toThrow('已停止移除旧快照')
    expect(changes).toEqual([])
  })

  it('only accepts a changed or removed draft after verified backfill and ownership checks', async () => {
    const { context, checks, changes, draft } = fixture()
    draft.source = 'changed'
    expect(await migration.plan(context)).toMatchObject({ blocked: true, counts: { invalid_drafts: 1 } })
    draft.advanced = 1
    draft.matched = 0
    expect(await migration.plan(context)).toMatchObject({ blocked: true, counts: { invalid_drafts: 1 } })
    draft.matched = 1
    checks.completed = 3
    expect(await migration.plan(context)).toMatchObject({ blocked: true, counts: { missing_migrations: 1 } })
    await expect(migration.apply(context)).rejects.toThrow('已停止移除旧快照')
    expect(changes).toEqual([])
    checks.completed = 4
    expect(await migration.plan(context)).toMatchObject({ blocked: false, counts: { advanced_drafts: 1 } })
    await migration.apply(context)
    expect(await migration.verify(context)).toBe(true)
  })

  it('resumes after the old table was dropped and checks the remaining entries again', async () => {
    const { context, assert_active, changes, checks } = fixture()
    assert_active.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('fenced'))
    await expect(migration.apply(context)).rejects.toThrow('fenced')
    expect(await migration.verify(context)).toBe(false)
    checks.invalid_entries = 1
    await expect(migration.apply(context)).rejects.toThrow('已停止移除旧快照')
    expect(changes).toEqual(['DROP TABLE policy_versions'])
    checks.invalid_entries = 0
    await migration.apply(context)
    expect(await migration.verify(context)).toBe(true)
    expect(changes).toHaveLength(2)
  })
})
