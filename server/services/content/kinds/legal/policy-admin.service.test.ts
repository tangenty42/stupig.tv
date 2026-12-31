import { createHash } from 'node:crypto'
import { beforeEach, expect, it, vi } from 'vitest'
import { editor_token_hash } from '../../drafts/lease.repository'

const { execute, rollback, commit } = vi.hoisted(() => ({ execute: vi.fn(), rollback: vi.fn(), commit: vi.fn() }))
vi.mock('@server/lib/db', () => ({ db: {
  execute,
  getConnection: async () => ({ execute, query: execute, beginTransaction: vi.fn(), commit, rollback, release: vi.fn() }),
} }))
vi.mock('@config/loader', () => ({ runtime_config: () => ({ site: { url: 'https://example.test' }, app: { auth: { jwt: { secret: 'draft-test-secret' } } } }) }))
vi.mock('@server/services/content-attachments.service', () => ({ list_scope_attachments: vi.fn(), policy_attachment_directory: vi.fn() }))

const { cancel, discard_draft, discard_input, draft_input, edit_input, edit_policy_lease, get_policy_item, list_policies, policy_source_for_editing, publish, publish_input, save_draft, versions } = await import('./policy-admin.service')
const key = 'terms'
const item = { key, kind: 'agreement', entry_id: '3', policy_id: '4' }
const actor = { id: 7, session_id: 8, token_generation_id: 9, username: 'editor', phone: '', avatar_file: null, is_verified: false, is_admin: true }
const lease = { page_id: 'a'.repeat(32), token: 'b'.repeat(64), epoch: 1 }
const draft = { key, base_id: null, draft_id: null, revision: 0, lease }
const publication = { key, lease, draft_id: '17', revision: 1, base_id: null, mode: 'renew' as const,
  reason: '发布', effective_at: null, publication_hash: 'a'.repeat(64), submission_id: '00000000-0000-4000-8000-000000000001' }
const name_source = '---\ntitle: 草稿\n---\n<file-card src="att://old.txt" />'
let row: Record<string, unknown> | undefined
let revoked: boolean
let signed_out: boolean
let editing: boolean
let released: boolean
let reject_notification: boolean
const events: string[] = []

beforeEach(() => {
  vi.clearAllMocks()
  events.length = 0
  row = undefined
  revoked = signed_out = editing = released = reject_notification = false
  execute.mockReset().mockImplementation(async (sql: string, args: unknown[] = []) => {
    if (sql.startsWith('INSERT INTO content_sync_outbox')) {
      if (reject_notification)
        throw new Error('outbox unavailable')
      expect(JSON.parse(String(args[2]))).toMatchObject({ id: args[0], resource: args[1], type: 'refresh' })
      events.push(String(args[1]))
    }
    if (sql.startsWith('SELECT COUNT(*) total'))
      return [[{ total: 0 }]]
    if (sql.startsWith('SELECT CAST(e.id AS CHAR) entry_id'))
      return [[item]]
    if (sql.startsWith('UPDATE content_versions SET cancelled_at'))
      return [{ affectedRows: 1 }]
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
    if (sql.startsWith('UPDATE content_story_drafts SET lease_until=NULL'))
      released = true
    if (sql.includes('FROM content_story_drafts WHERE') && editing) {
      return [[{ id: 'lease-id', lease_actor_id: actor.id, lease_session_id: actor.session_id, lease_epoch: lease.epoch, until_ms: released ? null : 2000,
        lease_page_id: lease.page_id, lease_token_hash: editor_token_hash(lease.token) }]]
    }
    if (sql.includes('FROM content_story_drafts WHERE'))
      return [[{ id: 'lease-id', lease_epoch: 0, until_ms: 0 }]]
    if (sql.includes('FROM content_legal_workspaces'))
      return [[{ entry_id: item.entry_id }]]
    if (sql.includes('MAX(revision)'))
      return [[{ revision: 1 }]]
    if (sql.includes('v.source,') && sql.includes('LEFT JOIN policy_version_settings'))
      return [row ? [row] : []]
    if (sql.includes('LAST_INSERT_ID()'))
      return [[{ id: '17' }]]
    const insert = sql.startsWith('INSERT INTO content_versions')
    if (insert || sql.startsWith('UPDATE content_versions SET source=')) {
      const [source, source_revision, hash, metadata, analysis] = insert ? args.slice(3) : args
      const [base_id, restored_id] = insert ? args.slice(- 2) : [args.at(- 2), args.at(- 3)]
      const draft_revision = insert ? args[2] : Number(row?.draft_revision) + 1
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

it('uses the same private entry channel before the first save, during edits and on discard', async () => {
  const directory = await list_policies({ page: 1 })
  const { channel } = await get_policy_item(key)
  expect(directory.channel).toMatch(/^content_drafts:legal\/v1\.[\w-]{22}$/)
  expect(channel).toMatch(/^content_draft:legal\/v1\.[\w-]{22}$/)
  editing = true
  const first = await save_draft(actor, draft_input.parse({ ... draft, source: name_source }))
  expect(events.splice(0)).toEqual([channel, directory.channel])
  const edited = await save_draft(actor, draft_input.parse({ ... draft, draft_id: first.id, revision: first.revision, source: '' }))
  expect(events.splice(0)).toEqual([channel])
  await discard_draft(discard_input.parse({ ... draft, draft_id: edited.id, revision: edited.revision }), actor)
  expect(events).toEqual([channel, directory.channel])
})

it('notifies a lease change but never echoes a heartbeat, a failed acquisition or a foreign release', async () => {
  const identity = edit_input.parse({ key, page_id: lease.page_id, token: lease.token })
  const { channel } = await get_policy_item(key)
  await expect(edit_policy_lease(actor, identity)).resolves.toEqual({ owned: true, epoch: 1 })
  expect(events.splice(0)).toEqual([channel])
  editing = true
  await edit_policy_lease(actor, identity)
  const foreign = { ... identity, page_id: 'another-page' }
  await edit_policy_lease(actor, foreign)
  await edit_policy_lease(actor, { ... foreign, release: true })
  expect(events).toEqual([])
  await edit_policy_lease(actor, { ... identity, release: true })
  await edit_policy_lease(actor, { ... identity, release: true })
  expect(events).toEqual([channel])
})

it('never reacquires a released policy lease through a delayed renewal', async () => {
  editing = true
  const identity = { key, page_id: lease.page_id, token: lease.token }
  const renewal = edit_input.parse({ ... identity, renew_epoch: lease.epoch })
  await expect(edit_policy_lease(actor, renewal)).resolves.toEqual({ owned: true, epoch: lease.epoch })
  await expect(edit_policy_lease(actor, { ... renewal, renew_epoch: lease.epoch + 1 })).resolves.toMatchObject({ owned: false })
  await edit_policy_lease(actor, { ... identity, release: true })
  expect(events.splice(0)).toHaveLength(1)
  await expect(edit_policy_lease(actor, renewal)).resolves.toEqual({ owned: false, epoch: lease.epoch })
  expect(events).toEqual([])
  await expect(edit_policy_lease(actor, identity)).resolves.toEqual({ owned: true, epoch: lease.epoch + 1 })
})

it('rolls a cancellation back if its directory event cannot be recorded', async () => {
  reject_notification = true
  await expect(cancel(actor, key, '17')).rejects.toThrow('outbox unavailable')
  expect(rollback).toHaveBeenCalledOnce()
  expect(commit).not.toHaveBeenCalled()
  reject_notification = false
  await cancel(actor, key, '17')
  expect(events).toEqual(['policies:all'])
  expect(commit).toHaveBeenCalledOnce()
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

it.each([['session', 401], ['token', 401], ['lease', 409]] as const)('rolls back if the %s expires during the save', async (expired, statusCode) => {
  editing = true
  const previous = execute.getMockImplementation()!
  execute.mockImplementation(async (sql: string, args?: unknown[]) => {
    if (sql.includes(' AS now_ms') && events.length)
      return [[{ now_ms: 1500 }]]
    if (expired === 'session' && sql.includes('FROM user_login_sessions WHERE'))
      return [[{ user_id: actor.id, is_logged_out: false, expires_ms: 1500 }]]
    if (expired === 'token' && sql.includes('FROM user_login_session_tokens WHERE'))
      return [[{ session_id: actor.session_id, expires_ms: 1500 }]]
    if (expired === 'lease' && sql.includes('FROM content_story_drafts WHERE')) {
      const [[held]] = await previous(sql, args)
      return [[{ ... held, until_ms: 1500 }]]
    }
    return previous(sql, args)
  })
  await expect(save_draft(actor, { ... draft, source: name_source })).rejects.toMatchObject({ statusCode })
  expect(events).toHaveLength(2)
  expect(rollback).toHaveBeenCalledOnce()
  expect(commit).not.toHaveBeenCalled()
})

it('requires the same active lease for saving, discarding and publishing', async () => {
  for (const [schema, input] of [[draft_input, { ... draft, source: name_source }], [discard_input, draft], [publish_input, publication]] as const) {
    expect(schema.safeParse(input).success).toBe(true)
    expect(schema.safeParse({ ... input, lease: undefined }).success).toBe(false)
  }
  await expect(publish(actor, publication)).rejects.toMatchObject({ statusCode: 409 })
  editing = true
  const foreign = { ... lease, token: 'c'.repeat(64) }
  await expect(save_draft(actor, { ... draft, lease: foreign, source: name_source })).rejects.toMatchObject({ statusCode: 409 })
  await expect(discard_draft({ ... draft, lease: foreign }, actor)).rejects.toMatchObject({ statusCode: 409 })
  await expect(publish(actor, { ... publication, lease: foreign })).rejects.toThrow('编辑权已变更')
  expect(released).toBe(false)
  expect(row).toBeUndefined()
})

it.each([
  '',
  '---\r\ntitle: "未闭合',
  `---\ntitle: ${'字'.repeat(512)}\n---\n<p>正文</p>`,
  '---\ntitle: 测试\n---\n<p>未闭合',
  '---\ntitle: 测试\n---\n<content-card src="legal-id://8/" />',
  '---\ntitle: 测试\n---\n<content-card src="story-id://8" />',
  '---\ntitle: 测试\n---\n<content-card src="legal-id://8/latest?x=1#intro" />',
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
  await expect(publish(actor, { ... publication, draft_id: saved.id, revision: saved.revision }))
    .rejects.toMatchObject({ statusCode: 400, public_data: { code: 'STML_DIAGNOSTIC' } })
  expect(released).toBe(false)
})

it('still restores the verified historical binding of a published policy', async () => {
  row = { ... item, id: '18', version: 1, source: name_source }
  await expect(policy_source_for_editing({ key, id: '18' })).resolves.toBe(name_source.replace('att://old.txt', 'att-id://5'))
})
