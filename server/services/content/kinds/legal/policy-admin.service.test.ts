import { createHash } from 'node:crypto'
import { beforeEach, expect, it, vi } from 'vitest'
import { editor_token_hash } from '../../drafts/lease.repository'

const execute = vi.hoisted(() => vi.fn())
vi.mock('@server/lib/db', () => ({ db: {
  execute,
  getConnection: async () => ({ execute, beginTransaction: vi.fn(), commit: vi.fn(), rollback: vi.fn(), release: vi.fn() }),
} }))
vi.mock('@config/loader', () => ({ runtime_config: () => ({ site: { url: 'https://example.test' } }) }))
vi.mock('@server/lib/sync', () => ({ publish_refresh: vi.fn(), sync_resource: vi.fn() }))
vi.mock('@server/services/content-attachments.service', () => ({ list_scope_attachments: vi.fn(), policy_attachment_directory: vi.fn() }))
vi.mock('../../sync-outbox.repository', () => ({ enqueue_content_refresh: vi.fn() }))

const { cancel, draft_input, policy_source_for_editing, publish, save_draft, versions } = await import('./policy-admin.service')
const key = 'terms'
const item = { key, kind: 'agreement', entry_id: '3', policy_id: '4' }
const actor = { id: 7, session_id: 8, token_generation_id: 9, username: 'editor', phone: '', avatar_file: null, is_verified: false, is_admin: true }
const lease = { page_id: '00000000-0000-4000-8000-000000000001', token: '00000000-0000-4000-8000-000000000002', epoch: 1 }
const draft = { key, base_id: null, draft_id: null, revision: 0, lease }
const publication = { key, draft_id: '17', revision: 1, base_id: null, mode: 'renew' as const,
  reason: '发布', effective_at: null, publication_hash: 'a'.repeat(64), submission_id: '00000000-0000-4000-8000-000000000001' }
const name_source = '---\ntitle: 草稿\n---\n<file-card src="att://old.txt" />'
let row: Record<string, unknown> | undefined
let revoked: boolean
let signed_out: boolean
let editing: boolean

beforeEach(() => {
  row = undefined
  revoked = signed_out = editing = false
  execute.mockReset().mockImplementation(async (sql: string, args: unknown[] = []) => {
    if (sql.includes('FROM content_title_namespace'))
      return [[{ revision: 7 }]]
    if (sql.includes('FROM policies p') && sql.endsWith('FOR UPDATE'))
      return [[item]]
    if (sql.includes('FROM users WHERE')) {
      expect(args).toEqual([actor.id])
      return [[{ id: actor.id, is_admin: ! revoked, is_banned: false, permissions: [] }]]
    }
    if (sql.includes('FROM user_login_sessions WHERE')) {
      expect(args).toEqual([actor.session_id])
      return [[{ user_id: actor.id, is_logged_out: signed_out, expires_ms: 2000 }]]
    }
    if (sql.includes('FROM user_login_session_tokens WHERE')) {
      expect(args).toEqual([actor.token_generation_id])
      return [[{ session_id: actor.session_id, expires_ms: 2000 }]]
    }
    if (sql.includes(' AS now_ms'))
      return [[{ now_ms: 1000 }]]
    if (sql.includes('FROM content_story_drafts WHERE') && editing) {
      return [[{ lease_actor_id: actor.id, lease_session_id: actor.session_id, lease_epoch: lease.epoch, until_ms: 2000,
        lease_page_id: lease.page_id.replaceAll('-', ''), lease_token_hash: editor_token_hash(lease.token) }]]
    }
    if (sql.includes('FROM content_legal_workspaces'))
      return [[{ entry_id: item.entry_id }]]
    if (sql.includes('MAX(revision)'))
      return [[{ revision: 1 }]]
    if (sql.includes('v.source,') && sql.includes('LEFT JOIN policy_version_settings'))
      return [row ? [row] : []]
    if (sql.startsWith('INSERT INTO content_versions') || sql.startsWith('UPDATE content_versions SET base_version_id')) {
      const [base_id, restored_id, draft_revision, source, source_revision, hash, metadata, analysis] = args
      expect(hash).toEqual(createHash('sha256').update(String(source)).digest())
      row = { ... item, id: '17', version: null, base_id, restored_id, draft_revision, source, source_revision,
        ... JSON.parse(String(metadata)), analysis: JSON.parse(String(analysis)) }
    }
    if (sql.includes('FROM content_references r')) {
      const destination = 'att://old.txt'
      const source_from = name_source.indexOf(destination)
      return [[{ source_from, source_to: source_from + destination.length, scheme: 'att', destination, attachment_id: '5', attachment_entry: item.entry_id }]]
    }
    return [[]]
  })
})

it.each(['publish', 'cancel'] as const)('rechecks authority after locking the policy before %s or replay', async (action) => {
  const submit = () => action === 'publish' ? publish(actor, publication) : cancel(actor, key, '17')
  revoked = true
  await expect(submit()).rejects.toMatchObject({ statusCode: 403 })
  revoked = false
  signed_out = true
  await expect(submit()).rejects.toMatchObject({ statusCode: 401 })
  const statements = execute.mock.calls.map(([sql]) => sql as string)
  const locked = statements.findIndex(sql => sql.includes('FROM policies p') && sql.endsWith('FOR UPDATE'))
  expect(locked).toBeGreaterThanOrEqual(0)
  expect(statements.findIndex(sql => sql.includes('FROM users WHERE'))).toBeGreaterThan(locked)
  expect(statements.filter(sql => /publish_hash|^\s*(?:INSERT|UPDATE|DELETE)/.test(sql))).toEqual([])
})

it('requires a lease to save and an idle workspace to publish', async () => {
  await expect(save_draft(actor, { ... draft, lease: undefined, source: name_source })).rejects.toMatchObject({ statusCode: 409 })
  editing = true
  await expect(publish(actor, publication)).rejects.toThrow('仍在编辑')
  expect(row).toBeUndefined()
})

it.each([
  '',
  '---\r\ntitle: "未闭合',
  `---\ntitle: ${'字'.repeat(512)}\n---\n<p>正文</p>`,
  '---\ntitle: 测试\n---\n<p>未闭合',
  '---\ntitle: 测试\n---\n<content-card src="legal-id://8/" />',
  '---\ntitle: 测试\n---\n<content-card src="story-id://8" />',
  '---\ntitle: 测试\n---\n<file-card src="att-id://2?download=1#part" />',
])('keeps edits verbatim on both saves and rejects publishing an invalid policy (case %#)', async (source) => {
  editing = true
  const first = await save_draft(actor, draft_input.parse({ ... draft, source: name_source }))
  expect(first).toEqual({ id: '17', revision: 1 })
  await expect(policy_source_for_editing({ key, id: first.id })).resolves.toBe(name_source)
  expect(execute.mock.calls.some(([sql]) => sql.includes('FROM content_references r'))).toBe(false)
  const update = { ... draft, draft_id: first.id, revision: first.revision, source }
  const saved = await save_draft(actor, draft_input.parse(update))
  expect(saved).toEqual({ id: first.id, revision: 2 })
  expect(row).toMatchObject({ source_revision: '2', analysis: { references: 0 } })
  expect(execute.mock.calls.filter(([sql]) => sql.startsWith('DELETE FROM content_references'))).toHaveLength(2)
  await expect(policy_source_for_editing({ key, id: saved.id })).resolves.toBe(source)
  await expect(versions(key)).resolves.toMatchObject([{ id: saved.id, source, revision: saved.revision }])
  await expect(save_draft(actor, draft_input.parse(update))).rejects.toMatchObject({ statusCode: 409 })
  editing = false
  await expect(publish(actor, { ... publication, draft_id: saved.id, revision: saved.revision }))
    .rejects.toMatchObject({ statusCode: 400, public_data: { code: 'STML_DIAGNOSTIC' } })
})

it('still restores the verified historical binding of a published policy', async () => {
  row = { ... item, id: '18', version: 1, source: name_source }
  await expect(policy_source_for_editing({ key, id: '18' })).resolves.toBe(name_source.replace('att://old.txt', 'att-id://5'))
})
