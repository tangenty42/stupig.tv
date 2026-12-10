import type { DraftCommand } from '@shared/types/content-draft'
import { createHash } from 'node:crypto'
import { draft_lease_ms } from '@shared/content-draft'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ execute: vi.fn(), query: vi.fn(), create_story: vi.fn(), update_story: vi.fn(), refresh: vi.fn() }))
vi.mock('@config/loader', () => ({ runtime_config: () => ({ app: { auth: { jwt: { secret: 'draft-test-secret' } } } }) }))
vi.mock('@server/lib/db', () => ({ db: {
  getConnection: async () => ({ execute: mocks.execute, query: mocks.query, beginTransaction: vi.fn(), commit: vi.fn(), rollback: vi.fn(), release: vi.fn() }),
} }))
vi.mock('./draft-auth.service', () => ({ require_draft_actor: vi.fn() }))
vi.mock('./reference-history.service', () => ({
  lock_title_namespace: vi.fn(async () => ({ revision: 7 })),
  replay_locked_references: vi.fn(async (_c: unknown, _s: number, markdown: string) => ({ markdown, namespace_revision: 0, title_revision: 7, baseline_unavailable: { namespace: false, title: false } })),
}))
vi.mock('./story.service', () => ({ create_story: mocks.create_story, delete_story: vi.fn(), update_story: mocks.update_story }))
vi.mock('./sync-outbox.repository', () => ({ enqueue_content_refresh: mocks.refresh }))

const { acquire_draft, command_draft, create_draft, list_drafts } = await import('./draft.service')
const { replay_locked_references } = await import('./reference-history.service')
const { delete_story } = await import('./story.service')

const actor = { id: 1, session_id: 2 } as never
const id = 'a'.repeat(32)
const lease = { page_id: 'page', epoch: 3, token: 'token' }
const now = 1_000_000
const crlf = '---\r\ntitle: 草稿\r\n---\r\n\r\n<p>正文</p>\r\n\r\n'
let row: Record<string, unknown>
let main: { markdown: string, revision: number, namespace_revision: number }
let list_rows: Record<string, unknown>[]

const sql_calls = () => mocks.execute.mock.calls.map(call => String(call[0]))
const updates = () => mocks.execute.mock.calls.filter(call => String(call[0]).includes('UPDATE content_story_drafts SET markdown'))

function command(overrides: Partial<DraftCommand> = {}): DraftCommand {
  return { id, lease, seq: 5, kind: 'sync', base_namespace_revision: 0, base_title_revision: 7, ... overrides } as DraftCommand
}

beforeEach(() => {
  vi.clearAllMocks()
  row = {
    id, story_id: 9, markdown: 'draft', draft_revision: 4, namespace_revision: 0, title_revision: 7, published_main_revision: 2,
    unpublished_changes: 1, lease_epoch: 3, lease_actor_id: 1, lease_session_id: 2, lease_page_id: 'page',
    lease_token_hash: createHash('sha256').update('token').digest('hex'), until_ms: now + 10_000,
    last_command_seq: 4, last_command_hash: null, last_command_result: null, updated_at: '2026-11-15T00:00:00.000Z',
  }
  main = { markdown: 'main', revision: 2, namespace_revision: 1 }
  list_rows = []
  mocks.execute.mockImplementation(async (sql: string) => {
    if (sql.includes('SELECT id, story_id FROM content_story_drafts'))
      return [[{ id, story_id: row.story_id }]]
    if (sql.includes('now_ms'))
      return [[{ now_ms: now }]]
    if (sql.includes('FROM content_story_drafts d'))
      return [[{ ... row }]]
    if (sql.includes('SELECT revision FROM content_stories'))
      return [[{ revision: main.revision }]]
    if (sql.includes('SELECT markdown, revision, namespace_revision FROM content_stories'))
      return [[main]]
    if (sql.includes('LEFT(markdown, 4096)'))
      return [list_rows]
    return [[]]
  })
})

describe('create_draft', () => {
  it('creates an undated template and reuses the draft for a retried request', async () => {
    const execute = mocks.execute.getMockImplementation()!
    let created = false
    mocks.execute.mockImplementation(async (sql: string, args: unknown[] = []) => {
      if (sql.startsWith('INSERT INTO content_story_drafts')) {
        if (! created) {
          Object.assign(row, { id: args[0], story_id: null, markdown: args[2], published_main_revision: null })
          created = true
        }
        return [[]]
      }
      return execute(sql, args)
    })
    const first = await create_draft(actor, id)
    const replay = await create_draft(actor, id)
    expect(first.snapshot?.markdown).toContain('title: 新建档案')
    expect(first.snapshot?.markdown).not.toMatch(/^time:/m)
    expect(replay.snapshot?.id).toBe(first.snapshot?.id)
    expect(replay.snapshot?.markdown).toBe(first.snapshot?.markdown)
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
    expect(mocks.refresh).toHaveBeenCalledWith(expect.anything(), [`content_draft:${id}`])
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
    const result = await command_draft(actor, command({ markdown: 'new' }))
    expect(result.receipt).toMatchObject({ ok: false, error: 'lease_lost' })
    expect(updates()).toHaveLength(0)
  })

  it('rejects a command whose seq skips ahead', async () => {
    const result = await command_draft(actor, command({ seq: 6, markdown: 'new' }))
    expect(result.receipt).toMatchObject({ ok: false, error: 'command_order' })
    expect(updates()).toHaveLength(0)
  })

  it('replays the stored receipt for the same seq and fingerprint without writing', async () => {
    const input = command({ seq: 4, markdown: 'new' })
    const stored = { seq: 4, kind: 'sync', ok: true, story_id: 9 }
    Object.assign(row, { last_command_hash: createHash('sha256').update(JSON.stringify(input)).digest('hex'), last_command_result: JSON.stringify(stored) })
    const result = await command_draft(actor, input)
    expect(result.receipt).toEqual(stored)
    expect(sql_calls().some(sql => sql.startsWith('UPDATE'))).toBe(false)
  })

  it('treats the same seq with a different payload as out of order', async () => {
    Object.assign(row, { last_command_hash: 'other', last_command_result: '{}' })
    const result = await command_draft(actor, command({ seq: 4, markdown: 'new' }))
    expect(result.receipt).toMatchObject({ ok: false, error: 'command_order' })
  })

  it('asks to review references before saving a draft whose history is unavailable', async () => {
    vi.mocked(replay_locked_references).mockResolvedValueOnce({ markdown: 'new', namespace_revision: 1, title_revision: 7,
      base_namespace_revision: 0, base_title_revision: 7, baseline_unavailable: { namespace: true, title: false }, changes: [], diagnostics: [] })
    const result = await command_draft(actor, command({ markdown: 'new' }))
    expect(result.receipt).toMatchObject({ ok: false, error: 'reference_review_required', review_token: expect.any(String),
      message: '引用历史不可用，请核对引用后再保存草稿' })
    expect(updates()).toHaveLength(0)
  })

  it('preserves the submitted source line endings on ordinary sync', async () => {
    const result = await command_draft(actor, command({ markdown: crlf }))

    expect(result.receipt).toMatchObject({ ok: true, kind: 'sync' })
    expect(updates()).toHaveLength(1)
    expect(updates()[0]![1]).toEqual([crlf, 0, 7, 1, crlf, id])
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
    Object.assign(row, { markdown: crlf, story_id: bound ? story_id : null, published_main_revision: bound ? 2 : null })
    const publish = bound ? mocks.update_story : mocks.create_story
    publish.mockImplementationOnce(async () => {
      main = { markdown: published, revision, namespace_revision }
      return bound ? main : story_id
    })
    const execute = mocks.execute.getMockImplementation()!
    mocks.execute.mockImplementation(async (sql: string, args: unknown[] = []) => {
      if (sql.startsWith('UPDATE content_story_drafts d JOIN content_stories')) {
        expect(args).toEqual([story_id, id])
        expect(sql).toContain('d.markdown = s.markdown')
        expect(sql).toContain('d.story_id = s.id')
        expect(sql).toContain('d.published_main_revision = s.revision')
        expect(sql).toContain('d.namespace_revision = s.namespace_revision')
        expect(sql).toContain('d.draft_revision = d.draft_revision + 1')
        expect(sql).toContain('d.unpublished_changes = 0')
        Object.assign(row, { markdown: main.markdown, namespace_revision: main.namespace_revision, story_id, published_main_revision: main.revision, draft_revision: 5, unpublished_changes: 0 })
        return [{ affectedRows: 1 }]
      }
      return execute(sql, args)
    })

    const result = await command_draft(actor, command({ kind: 'publish', expected_revision: 4 }))

    expect(publish).toHaveBeenCalledOnce()
    expect(publish.mock.calls[0]?.slice(0, 2)).toEqual([bound ? story_id : 1, crlf])
    expect(bound ? mocks.create_story : mocks.update_story).not.toHaveBeenCalled()
    expect(result.receipt).toMatchObject({ kind: 'publish', ok: true, story_id, main_revision: revision })
    expect(result.snapshot).toMatchObject({ markdown: published, story_id, published_main_revision: revision, namespace_revision, draft_revision: 5, unpublished_changes: false })
  })

  it('resets a bound draft to the published story', async () => {
    const result = await command_draft(actor, command({ kind: 'reset', expected_revision: 4 }))
    expect(result.receipt).toMatchObject({ ok: true })
    expect(updates()).toHaveLength(1)
    expect(updates()[0]![0]).toContain('unpublished_changes = 0')
    expect(updates()[0]![1]).toEqual(['main', 2, 1, 7, 1, id])
  })

  it('deletes a bound draft through the story service', async () => {
    const result = await command_draft(actor, command({ kind: 'delete' }))

    expect(result.snapshot).toBeNull()
    expect(result.receipt).toMatchObject({ seq: 5, kind: 'delete', ok: true, story_id: 9 })
    expect(vi.mocked(delete_story)).toHaveBeenCalledWith(9, 1, expect.objectContaining({ title: { revision: 7 } }))
    expect(mocks.refresh).toHaveBeenCalledWith(expect.anything(), [`content_draft:${id}`, 'content_drafts:all'])
    expect(sql_calls().some(sql => sql.includes('SET last_command_seq'))).toBe(false)
  })

  it('deletes an unbound draft row directly', async () => {
    row.story_id = null

    const result = await command_draft(actor, command({ kind: 'delete' }))

    expect(result.snapshot).toBeNull()
    expect(result.receipt).toMatchObject({ seq: 5, kind: 'delete', ok: true, story_id: null })
    expect(vi.mocked(delete_story)).not.toHaveBeenCalled()
    const removal = mocks.execute.mock.calls.find(call => String(call[0]).includes('DELETE FROM content_story_drafts'))
    expect(removal).toBeDefined()
    expect(removal![1]).toEqual([id])
    expect(mocks.refresh).toHaveBeenCalledWith(expect.anything(), [`content_draft:${id}`, 'content_drafts:all'])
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
    const sql = sql_calls().find(query => query.includes('LEFT(markdown, 4096)'))!
    expect(sql).toContain('WHERE (story_id IS NULL OR unpublished_changes = 1) ORDER BY updated_at DESC, id DESC')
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
    await expect(list_drafts(actor)).resolves.toEqual({ items: [], channel: expect.stringMatching(/^content_drafts:/) })
  })
})
