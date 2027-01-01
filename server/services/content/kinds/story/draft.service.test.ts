import type { DraftCommand } from '@shared/types/content-draft'
import { createHash } from 'node:crypto'
import { draft_lease_ms } from '@shared/content-draft'
import { settings } from '@shared/settings'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ execute: vi.fn(), query: vi.fn(), create_story: vi.fn(), update_story: vi.fn(), refresh: vi.fn() }))
vi.mock('@config/loader', () => ({ runtime_config: () => ({ app: { auth: { jwt: { secret: 'draft-test-secret' } } } }) }))
vi.mock('@server/lib/db', () => ({ db: {
  getConnection: async () => ({ execute: mocks.execute, query: mocks.query, beginTransaction: vi.fn(), commit: vi.fn(), rollback: vi.fn(), release: vi.fn() }),
} }))
vi.mock('../../drafts/draft-auth.service', () => ({ require_draft_actor: vi.fn().mockResolvedValue({ session_expires_ms: Number.MAX_SAFE_INTEGER }) }))
vi.mock('../../references/reference-history.service', () => ({
  lock_title_namespace: vi.fn(async () => ({ revision: 7 })),
}))
vi.mock('./story.service', () => ({ create_story: mocks.create_story, delete_story: vi.fn(), update_story: mocks.update_story }))
vi.mock('../../sync-outbox.repository', () => ({ enqueue_content_refresh: mocks.refresh }))

const { acquire_draft, command_draft, create_draft, get_draft, list_drafts } = await import('./draft.service')
const { delete_story } = await import('./story.service')

const actor = { id: 1, session_id: 2 } as never
const id = 'a'.repeat(32)
const lease = { page_id: 'page', epoch: 3, token: 'token' }
const now = 1_000_000
const crlf = '---\r\ntitle: 草稿\r\n---\r\n\r\n<p>正文</p>\r\n\r\n'
const main_source = '---\ntitle: 正式版\n---\n\n<p>正文</p>'
let row: Record<string, unknown>
let main: { source: string, revision: number, namespace_revision: number }
let list_rows: Record<string, unknown>[]

const sql_calls = () => mocks.execute.mock.calls.map(call => String(call[0]))
const updates = () => mocks.execute.mock.calls.filter(call => String(call[0]).includes('UPDATE content_versions SET source=?'))

function command(overrides: Partial<DraftCommand> = {}): DraftCommand {
  return { id, lease, seq: 5, kind: 'sync', ... overrides }
}

beforeEach(() => {
  vi.clearAllMocks()
  row = {
    id, story_id: 9, entry_id: '9', version_id: '201', source_revision: '4', source: 'draft', draft_revision: 4, namespace_revision: 0, title_revision: 7, published_main_revision: 2,
    unpublished_changes: 1, lease_epoch: 3, lease_actor_id: 1, lease_session_id: 2, lease_page_id: 'page',
    lease_token_hash: createHash('sha256').update('token').digest('hex'), until_ms: now + 10_000,
    last_command_seq: 4, last_command_hash: null, last_command_result: null, updated_at: '2026-11-15T00:00:00.000Z',
  }
  main = { source: main_source, revision: 2, namespace_revision: 1 }
  list_rows = []
  mocks.query.mockImplementation(async (sql: string) => sql.includes('LAST_INSERT_ID') ? [[{ id: '9' }]] : [])
  mocks.execute.mockImplementation(async (sql: string, args: unknown[] = []) => {
    if (sql.includes('SELECT d.id,d.story_id,CAST(d.entry_id AS CHAR)'))
      return [[{ id, story_id: row.story_id, entry_id: row.entry_id }]]
    if (sql.includes('now_ms'))
      return [[{ now_ms: now }]]
    if (sql.includes('LEFT(v.source,4096)'))
      return [list_rows]
    if (sql.includes('FROM content_story_drafts d'))
      return [[{ ... row }]]
    if (sql.includes('SELECT v.version revision FROM'))
      return [[{ revision: main.revision }]]
    if (sql.includes('SELECT v.source,'))
      return [[{ source: main.source, source_hash: createHash('sha256').update(main.source).digest(), version: main.revision, namespace_revision: main.namespace_revision, id: '300' }]]
    if (sql.startsWith('UPDATE content_versions SET source=?'))
      Object.assign(row, { source: args[0], source_revision: args[1], draft_revision: Number(row.draft_revision) + 1 })
    return [[]]
  })
})

describe('create_draft', () => {
  it('creates an undated template and reuses the draft for a retried request', async () => {
    const execute = mocks.execute.getMockImplementation()!
    let created = false
    let source = ''
    mocks.execute.mockImplementation(async (sql: string, args: unknown[] = []) => {
      if (sql.includes('MAX(revision)'))
        return [[{ revision: 1 }]]
      if (sql.startsWith('INSERT INTO content_versions')) {
        source = String(args[3])
        expect(args.slice(1, 3)).toEqual([null, 1])
        expect(JSON.parse(String(args[7]))).toMatchObject({ references: 0, complete: true })
      }
      if (sql.startsWith('INSERT INTO content_story_drafts')) {
        if (! created) {
          Object.assign(row, { id: args[0], story_id: null, source, published_main_revision: null })
          created = true
        }
        return [[]]
      }
      return execute(sql, args)
    })
    const first = await create_draft(actor, id)
    const replay = await create_draft(actor, id)
    expect(first.snapshot?.source).toContain('title: 新建档案')
    expect(first.snapshot?.source).not.toMatch(/^time:/m)
    expect(replay.snapshot?.id).toBe(first.snapshot?.id)
    expect(replay.snapshot?.source).toBe(first.snapshot?.source)
    expect(mocks.refresh).toHaveBeenCalledOnce()
  })
})

describe('acquire_draft', () => {
  it('takes over an expired draft and clears the command record when the epoch matches', async () => {
    row.until_ms = now - 1
    const execute = mocks.execute.getMockImplementation()!
    mocks.execute.mockImplementation(async (sql: string, args: unknown[] = []) => {
      if (sql.startsWith('UPDATE content_story_drafts SET lease_epoch')) {
        Object.assign(row, {
          lease_epoch: 4, lease_actor_id: 1, lease_session_id: 2, lease_page_id: 'next-page',
          lease_token_hash: createHash('sha256').update('next-token').digest('hex'),
          until_ms: now + draft_lease_ms(), last_command_seq: 0, last_command_hash: null, last_command_result: null,
        })
        return [{ affectedRows: 1 }]
      }
      return execute(sql, args)
    })

    const result = await acquire_draft(actor, { id, expected_epoch: 3, page_id: 'next-page', token: 'next-token' })

    const takeover = mocks.execute.mock.calls.find(call => String(call[0]).startsWith('UPDATE content_story_drafts SET lease_epoch'))
    expect(takeover).toBeDefined()
    expect(takeover![1]).toEqual([1, 2, 'next-page', createHash('sha256').update('next-token').digest('hex'), draft_lease_ms() * 1000, id])
    expect(String(takeover![0])).toContain('lease_epoch = lease_epoch + 1')
    expect(String(takeover![0])).toContain('last_command_seq = 0, last_command_hash = NULL, last_command_result = NULL')
    expect(mocks.refresh).toHaveBeenCalledWith(expect.anything(), [`content_draft:story/${id}`])
    expect(result.snapshot).toMatchObject({ lease_epoch: 4, owned: true, occupied: true })
  })

  it('leaves a draft whose lease is still held untouched', async () => {
    const result = await acquire_draft(actor, { id, expected_epoch: 3, page_id: 'other-page', token: 'other-token' })

    expect(sql_calls().some(sql => sql.includes('SET lease_epoch'))).toBe(false)
    expect(mocks.refresh).not.toHaveBeenCalled()
    expect(result.snapshot).toMatchObject({ lease_epoch: 3, occupied: true, owned: false })
  })

  it('refuses a stale epoch and reports the current one', async () => {
    row.until_ms = now - 1
    row.lease_epoch = 5

    const result = await acquire_draft(actor, { id, expected_epoch: 3, page_id: 'next-page', token: 'next-token' })

    expect(sql_calls().some(sql => sql.includes('SET lease_epoch'))).toBe(false)
    expect(mocks.refresh).not.toHaveBeenCalled()
    expect(result.snapshot).toMatchObject({ lease_epoch: 5, occupied: false, owned: false })
  })
})

describe('command_draft', () => {
  it('rejects a command from a page that no longer holds the lease', async () => {
    row.until_ms = now - 1
    const result = await command_draft(actor, command({ source: 'new' }))
    expect(result.receipt).toMatchObject({ ok: false, error: 'lease_lost' })
    expect(updates()).toHaveLength(0)
  })

  it('rejects a command whose seq skips ahead', async () => {
    const result = await command_draft(actor, command({ seq: 6, source: 'new' }))
    expect(result.receipt).toMatchObject({ ok: false, error: 'command_order' })
    expect(updates()).toHaveLength(0)
  })

  it('replays the stored receipt for the same seq and fingerprint without writing', async () => {
    const input = command({ seq: 4, source: 'new' })
    const stored = { seq: 4, kind: 'sync', ok: true, story_id: 9 }
    Object.assign(row, { last_command_hash: createHash('sha256').update(JSON.stringify(input)).digest('hex'), last_command_result: JSON.stringify(stored) })
    const result = await command_draft(actor, input)
    expect(result.receipt).toEqual(stored)
    expect(sql_calls().some(sql => sql.startsWith('UPDATE'))).toBe(false)
  })

  it('treats the same seq with a different payload as out of order', async () => {
    Object.assign(row, { last_command_hash: 'other', last_command_result: '{}' })
    const result = await command_draft(actor, command({ seq: 4, source: 'new' }))
    expect(result.receipt).toMatchObject({ ok: false, error: 'command_order' })
  })

  it.each([
    '',
    '---\r\ntitle: "尚未闭合',
    `---\ntitle: ${'字'.repeat(512)}\n---\n<p>正文</p>`,
    '---\ntitle: 草稿\ncover: att-id://\n---\n<p>未闭合',
    '<file-card src="att://old" />',
    '<content-card src="legal-id://7/2" />',
    '<content-card src="story-id://8?x=1#intro" />',
    '<file-card src="att-id://999" />',
    '---\ntitle: 草稿\ncover: "att-id://2?role=original"\n---\n<file-card src="att-id://2?download=1#part" />',
  ])('saves unfinished source verbatim and reopens it without binding names (case %#)', async (source) => {
    const result = await command_draft(actor, command({ source }))
    expect(result.receipt).toMatchObject({ ok: true, kind: 'sync' })
    expect(result.snapshot).toMatchObject({ source, draft_revision: 5 })
    expect(updates()[0]![1].slice(0, 3)).toEqual([source, '5', createHash('sha256').update(source).digest()])
    expect(mocks.execute).toHaveBeenCalledWith('DELETE FROM content_references WHERE version_id=?', ['201'])
    expect(sql_calls().some(sql => sql.includes('INSERT INTO content_references'))).toBe(false)
    expect((await get_draft(actor, { id })).snapshot).toMatchObject({ source, draft_revision: 5 })
  })

  it('keeps the last saved source when the submitted bytes exceed the draft limit', async () => {
    const source = '字'.repeat(Math.floor(settings.app.content.kinds.story.sourceMaxBytes / 3) + 1)
    const result = await command_draft(actor, command({ source }))
    expect(result.receipt).toMatchObject({ ok: false, error: 'validation_failed' })
    expect(updates()).toHaveLength(0)
    expect(result.snapshot?.source).toBe('draft')
  })

  it('replaces the index with only usable IDs on release, retaining incomplete references in the source', async () => {
    const source = '---\ntitle: 草稿\ncover: att-id://\n---\n<file-card src="att-id://2" />\n<file-card src="att://old" />'
    const execute = mocks.execute.getMockImplementation()!
    mocks.execute.mockImplementation((sql: string, args: unknown[]) => sql.includes('JOIN content_attachments a')
      ? [[{ id: '2', file_name: 'a.txt', object_key: 'obj', is_folder: 0, is_private: 0 }]]
      : execute(sql, args))
    const result = await command_draft(actor, command({ kind: 'release', source }))
    expect(result.receipt).toMatchObject({ ok: true, kind: 'release' })
    expect(result.snapshot?.source).toBe(source)
    expect(JSON.parse(updates()[0]![1][4])).toMatchObject({ references: 1 })
    const inserts = mocks.execute.mock.calls.filter(([sql]) => sql.includes('INSERT INTO content_references'))
    expect(inserts).toHaveLength(1)
    const from = source.indexOf('att-id://2')
    expect(inserts[0]![1]).toEqual(['201', from, from + 'att-id://2'.length, 'att', 'att-id://2', null, null, '2', null, 'directory', false])
  })

  it('retries just the version update without either AST when MySQL refuses the cache depth', async () => {
    const source = `---\ntitle: 草稿\n---\n${'<div>'.repeat(55)}正文${'</div>'.repeat(55)}`
    const execute = mocks.execute.getMockImplementation()!
    mocks.execute.mockImplementation((sql: string, args: unknown[]) => {
      if (sql.startsWith('UPDATE content_versions SET source=?') && args[5])
        throw Object.assign(new Error('AST too deep'), { code: 'ER_JSON_DOCUMENT_TOO_DEEP' })
      return execute(sql, args)
    })
    const result = await command_draft(actor, command({ source }))
    expect(result.receipt?.ok).toBe(true)
    expect(result.snapshot).toMatchObject({ source, draft_revision: 5 })
    expect(updates()).toHaveLength(2)
    const stored = updates()[1]![1]
    expect(stored.slice(0, 4)).toEqual(updates()[0]![1].slice(0, 4))
    expect(JSON.parse(stored[4])).toMatchObject({ complete: false })
    expect(stored.slice(5, 7)).toEqual([null, null])
    expect(sql_calls().filter(sql => sql.includes('DELETE FROM content_references'))).toHaveLength(1)
    expect(mocks.refresh).toHaveBeenCalledOnce()
  })

  it('does not renew a lease or record a receipt if the lease expires during outbox insertion', async () => {
    const execute = mocks.execute.getMockImplementation()!
    mocks.execute.mockImplementation((sql: string, args: unknown[]) => {
      if (sql.includes(' AS now_ms') && mocks.refresh.mock.calls.length)
        return [[{ now_ms: row.until_ms }]]
      return execute(sql, args)
    })
    await expect(command_draft(actor, command({ source: crlf }))).rejects.toMatchObject({ statusCode: 409 })
    expect(mocks.refresh).toHaveBeenCalledOnce()
    expect(sql_calls().some(sql => sql.startsWith('UPDATE content_story_drafts SET last_command_seq'))).toBe(false)
  })

  it.each(['sync', 'release'] as const)('saves the exact submitted source and fingerprints the %s command', async (kind) => {
    const input = command({ kind, source: crlf })
    const result = await command_draft(actor, input)

    expect(result.receipt).toMatchObject({ ok: true, kind })
    expect(result.snapshot?.source).toBe(crlf)
    expect(mocks.refresh).toHaveBeenCalledExactlyOnceWith(expect.anything(), [`content_draft:story/${id}`, 'content_drafts:story/all'])
    expect(updates()).toHaveLength(1)
    expect(updates()[0]![1].slice(0, 2)).toEqual([crlf, '5'])
    expect(updates()[0]![1].at(- 1)).toBe('201')
    const receipt = mocks.execute.mock.calls.find(([sql]) => sql.includes('SET last_command_seq'))
    expect(receipt?.[1][1]).toBe(createHash('sha256').update(JSON.stringify(input)).digest('hex'))
  })

  it('renews the lease without writing a new version when sync omits the source', async () => {
    const result = await command_draft(actor, command())
    expect(result.receipt).toMatchObject({ ok: true, kind: 'sync' })
    expect(result.snapshot).toMatchObject({ source: 'draft', draft_revision: 4 })
    expect(sql_calls().some(sql => /lease_until\s*=\s*TIMESTAMPADD/.test(sql))).toBe(true)
    expect(updates()).toHaveLength(0)
  })

  it('refuses to publish when the draft revision changed', async () => {
    const result = await command_draft(actor, command({ kind: 'publish', expected_revision: 3 }))
    expect(result.receipt).toMatchObject({ ok: false, error: 'snapshot_changed' })
    expect(mocks.update_story).not.toHaveBeenCalled()
  })

  it('refuses to publish when the main story moved past the draft baseline', async () => {
    main.revision = 3
    const result = await command_draft(actor, command({ kind: 'publish', expected_revision: 4 }))
    expect(result.receipt).toMatchObject({ ok: false, error: 'validation_failed' })
    expect(mocks.query).toHaveBeenCalledWith('ROLLBACK TO SAVEPOINT draft_effects')
    expect(mocks.update_story).not.toHaveBeenCalled()
  })

  it.each([
    { bound: false, story_id: 10, revision: 1, namespace_revision: 0 },
    { bound: true, story_id: 9, revision: 3, namespace_revision: 2 },
  ])('copies the exact published source into the draft after publish (bound=$bound)', async ({ bound, story_id, revision, namespace_revision }) => {
    const published = '---\ntitle: 草稿\n---\n\n<p>引用重放后的正文</p>\n\n'
    Object.assign(row, { source: crlf, story_id: bound ? story_id : null, published_main_revision: bound ? 2 : null })
    const publish = bound ? mocks.update_story : mocks.create_story
    publish.mockImplementationOnce(async () => {
      main = { source: published, revision, namespace_revision }
      return bound ? main : story_id
    })
    const execute = mocks.execute.getMockImplementation()!
    mocks.execute.mockImplementation(async (sql: string, args: unknown[] = []) => {
      if (sql.startsWith('UPDATE content_story_drafts SET story_id=?')) {
        expect(args).toEqual([story_id, namespace_revision, revision, id])
        expect(sql).toContain('unpublished_changes=0')
        Object.assign(row, { namespace_revision: main.namespace_revision, story_id, published_main_revision: main.revision, unpublished_changes: 0 })
        return [{ affectedRows: 1 }]
      }
      return execute(sql, args)
    })

    const result = await command_draft(actor, command({ kind: 'publish', expected_revision: 4 }))

    expect(publish).toHaveBeenCalledOnce()
    expect(publish.mock.calls[0]?.slice(0, 2)).toEqual([bound ? story_id : 1, crlf])
    expect(updates()[0]![1][0]).toBe(published)
    expect(updates()[0]![0]).toContain('revision=revision+1')
    expect(bound ? mocks.create_story : mocks.update_story).not.toHaveBeenCalled()
    expect(result.receipt).toMatchObject({ kind: 'publish', ok: true, story_id, main_revision: revision })
    expect(result.snapshot).toMatchObject({ source: published, story_id, published_main_revision: revision, namespace_revision, draft_revision: 5, unpublished_changes: false })
  })

  it('resets a bound draft to the published story', async () => {
    const result = await command_draft(actor, command({ kind: 'reset', expected_revision: 4 }))
    expect(result.receipt).toMatchObject({ ok: true })
    expect(updates()).toHaveLength(1)
    expect(updates()[0]![1][0]).toBe(main_source)
    expect(mocks.execute.mock.calls.find(([sql]) => sql.includes('SELECT v.source,v.source_hash'))?.[1]).toEqual([9, '9'])
    expect(mocks.execute.mock.calls.find(([sql]) => sql.includes('unpublished_changes=0'))?.[1]).toEqual([2, 1, 7, id])
  })

  it('verifies historical bindings on reset but only indexes currently valid targets for the draft', async () => {
    main.source = `${main_source}\n<file-card src="att-id://2" />\n<file-card src="att-id://3" />\n<p><link-card src="legal-id://8/2">旧协议</link-card></p>`
    const bindings = ['att-id://2', 'att-id://3', 'legal-id://8/2'].map((destination, i) => {
      const source_from = main.source.indexOf(destination)
      const range = { destination, source_from, source_to: source_from + destination.length, confidential: 0, directory: null }
      return i === 2
        ? { ... range, scheme: 'legal', context: 'link', entry_id: '8', kind: 'legal', target_version_id: '18', version_owner: '8', version: 2, attachment_id: null, attachment_owner: null }
        : { ... range, scheme: 'att', context: 'directory', entry_id: null, kind: null, target_version_id: null, attachment_id: String(i + 2), attachment_owner: i ? null : '9' }
    })
    const execute = mocks.execute.getMockImplementation()!
    mocks.execute.mockImplementation((sql: string, args: unknown[]) => {
      if (sql.includes('FROM content_references r')) {
        expect(args).toEqual(['300'])
        return [bindings]
      }
      if (sql.includes('JOIN content_attachments a'))
        return [[{ id: '2', file_name: 'a.txt', object_key: 'obj', is_folder: 0, is_private: 0 }]]
      return execute(sql, args)
    })
    const result = await command_draft(actor, command({ kind: 'reset', expected_revision: 4 }))
    expect(result.receipt).toMatchObject({ ok: true })
    expect(result.snapshot?.source).toBe(main.source)
    expect(JSON.parse(updates()[0]![1][4])).toMatchObject({ references: 1 })
    expect(updates()[0]![1].slice(- 2)).toEqual(['300', '201'])
    const writes = mocks.execute.mock.calls.filter(([sql]) => /^(?:DELETE FROM|INSERT INTO) content_references/.test(sql))
    expect(writes.map(([, args]) => args)).toEqual([
      ['201'],
      ['201', bindings[0]!.source_from, bindings[0]!.source_to, 'att', 'att-id://2', null, null, '2', null, 'directory', false],
    ])
  })

  it.each([
    ['source', '正式版正文校验失败'],
    ['hash', '正式版正文摘要不一致'],
    ['binding', '正式版引用记录与正文不一致'],
  ])('refuses to reset from a corrupt published %s without replacing the draft', async (corrupt, message) => {
    main.source = corrupt === 'source' ? '<p>未闭合' : `${main_source}\n<file-card src="att-id://2" />`
    const execute = mocks.execute.getMockImplementation()!
    mocks.execute.mockImplementation((sql: string, args: unknown[]) => {
      if (sql.includes('SELECT v.source,v.source_hash') && corrupt === 'hash')
        return [[{ ... main, source_hash: Buffer.alloc(32), id: '300' }]]
      if (sql.includes('FROM content_references r'))
        return [[{ destination: 'att-id://3' }]]
      return execute(sql, args)
    })
    const result = await command_draft(actor, command({ kind: 'reset', expected_revision: 4 }))
    expect(result.receipt).toMatchObject({ ok: false, error: 'validation_failed', message: expect.stringContaining(message) })
    expect(result.snapshot?.source).toBe('draft')
    expect(updates()).toHaveLength(0)
    expect(sql_calls().some(sql => sql.startsWith('DELETE FROM content_references'))).toBe(false)
  })

  it('deletes a bound draft through the story service', async () => {
    const result = await command_draft(actor, command({ kind: 'delete' }))

    expect(result.snapshot).toBeNull()
    expect(result.receipt).toMatchObject({ seq: 5, kind: 'delete', ok: true, story_id: 9 })
    expect(vi.mocked(delete_story)).toHaveBeenCalledWith(9, 1, expect.objectContaining({ title: { revision: 7 } }))
    expect(mocks.refresh).toHaveBeenCalledWith(expect.anything(), [`content_draft:story/${id}`, 'content_drafts:story/all'])
    expect(sql_calls().some(sql => sql.includes('SET last_command_seq'))).toBe(false)
  })

  it('deletes an unbound draft row directly', async () => {
    row.story_id = null

    const result = await command_draft(actor, command({ kind: 'delete' }))

    expect(result.snapshot).toBeNull()
    expect(result.receipt).toMatchObject({ seq: 5, kind: 'delete', ok: true, story_id: null })
    expect(vi.mocked(delete_story)).not.toHaveBeenCalled()
    const removal = mocks.execute.mock.calls.find(call => String(call[0]).includes('DELETE FROM content_entries'))
    expect(removal).toBeDefined()
    expect(removal![1]).toEqual(['9'])
    expect(mocks.refresh).toHaveBeenCalledWith(expect.anything(), [`content_draft:story/${id}`, 'content_drafts:story/all'])
  })
})

describe('list_drafts', () => {
  it('queries every unpublished draft in descending update order', async () => {
    list_rows = Array.from({ length: 32 }, (_, index) => ({
      id: (32 - index).toString(16).padStart(32, '0'),
      story_id: index === 0 ? 9 : null,
      prefix: '---\ntitle: 草稿标题\n---\n机密正文',
      complete: 1,
      updated_at: '2026-11-15T03:00:00.000Z',
    }))
    const result = await list_drafts(actor)
    const sql = sql_calls().find(query => query.includes('LEFT(v.source,4096)'))!
    expect(sql).toContain('WHERE (d.story_id IS NULL OR d.unpublished_changes=1) ORDER BY v.updated_at DESC,d.id DESC')
    expect(sql).not.toMatch(/\bLIMIT\b/)
    expect(result.items.map(item => item.id)).toEqual(list_rows.map(row => row.id))
    expect(result.items[0]).toEqual({
      id: list_rows[0]!.id,
      story_id: 9,
      title: '草稿标题',
      updated_at: '2026-11-15T03:00:00.000Z',
    })
  })

  it('returns the notification channel even when there are no drafts', async () => {
    await expect(list_drafts(actor)).resolves.toEqual({ items: [], channel: expect.stringMatching(/^content_drafts:story\/v1\./) })
  })
})
