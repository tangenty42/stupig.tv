import type { AuthUser } from '@server/types/auth'
import { private_cover_error_message } from '@shared/content-markdown'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  story: {} as Record<string, unknown>, title_revision: 4, cover_key: 'cover-a',
  execute: vi.fn(), commit: vi.fn(), rollback: vi.fn(), release: vi.fn(),
}))
vi.mock('@server/lib/db', () => ({ db: {
  execute: mocks.execute,
  getConnection: async () => ({ execute: mocks.execute, beginTransaction: vi.fn(), commit: mocks.commit, rollback: mocks.rollback, release: mocks.release }),
} }))
vi.mock('@server/lib/storage', () => ({ delete_object_best_effort: vi.fn() }))
vi.mock('@server/lib/sync', () => ({ publish_refresh: vi.fn(), sync_resource: (type: string, id: number) => `${type}:${id}` }))
vi.mock('./reference-history.service', () => ({
  lock_title_namespace: vi.fn(async () => ({ revision: mocks.title_revision, floor: 0 })),
  replay_locked_references: vi.fn(async (_connection: unknown, _id: number, markdown: string) => ({ markdown, namespace_revision: 3, title_revision: 4, baseline_unavailable: { namespace: false, title: false } })),
  record_title_change: vi.fn(async () => []),
}))
vi.mock('./workspace.repository', () => ({ ensure_workspace_root: vi.fn() }))
vi.mock('./sync-outbox.repository', () => ({ enqueue_content_refresh: vi.fn() }))

const { create_story, get_story_body, list_stories, update_story } = await import('./story.service')

beforeEach(() => {
  vi.clearAllMocks()
  mocks.title_revision = 4
  mocks.cover_key = 'cover-a'
  mocks.story = {
    id: 1, title: 'story', label: 'one two', description: '', cover: 'cover.png', cover_label: '', cover_version: 'etag',
    event_precision: 'day', event_dates: '["2026-10-14"]',
    markdown: 'public\n\n<good>\nsecret\n</good>\n', revision: 9, namespace_revision: 3,
    created_at: '2026-10-14T00:00:00Z', updated_at: '2026-10-14T00:00:00Z',
  }
  mocks.execute.mockImplementation(async (sql: string) => {
    if (sql.includes('content_title_namespace'))
      return [[{ revision: mocks.title_revision, revision_floor: 0 }]]
    if (sql.includes('FROM content_stories'))
      return [[mocks.story].filter(row => row.id)]
    if (sql.includes('FROM content_story_attachments')) {
      return [[{ id: 4, story_id: 1, file_name: 'cover.png', object_key: mocks.cover_key, display_key: mocks.cover_key, fallback_key: 'jpeg',
        image_revision: 1, image_metadata: { width: 60, height: 40 }, lqip: Buffer.from([255, 216, 255, 217]) }]]
    }
    throw new Error(`Unexpected body query: ${sql}`)
  })
})

describe('independent viewer-specific story body', () => {
  it.each(['[]', []])('returns undated public summaries and bodies without inventing an event date (%s)', async (event_dates) => {
    mocks.story.event_dates = event_dates
    const [summary] = await list_stories()
    const body = await get_story_body(1, null)
    expect(summary).toMatchObject({ event_precision: 'day', event_dates: [] })
    expect(body).toMatchObject({ event_precision: 'day', event_dates: [] })
  })

  it('includes the same public cover dimensions and LQIP in the homepage list and story body', async () => {
    const [summary] = await list_stories()
    const body = await get_story_body(1, null)
    expect(summary?.cover_image).toMatchObject({ width: 60, height: 40, lqip: 'data:image/jpeg;base64,/9j/2Q==' })
    expect(body?.cover_image).toEqual(summary?.cover_image)
    expect(body?.cover_url).toBe(summary?.cover_url)
  })
  it('returns only the body projection and a scoped cover lookup, without attachment keys or task resources', async () => {
    const body = await get_story_body(1, null)
    expect(body).toMatchObject({ id: 1, revision: 9, namespace_revision: 3, title_revision: 4, viewer_key: 'anon:false', private_readable: false, has_private: true })
    expect(body?.markdown).not.toContain('secret')
    for (const field of ['attachments', 'folders', 'tasks', 'operation_lock', 'encryption_key'])
      expect(body).not.toHaveProperty(field)
    expect(mocks.execute.mock.calls.every(([sql]) => String(sql).startsWith('SELECT'))).toBe(true)
    expect(mocks.execute.mock.calls.some(([sql]) => /content_tasks|SELECT[^F]*encryption_key/.test(String(sql)))).toBe(false)
    const cover_queries = mocks.execute.mock.calls.filter(([sql]) => String(sql).includes('content_story_attachments'))
    expect(cover_queries).toHaveLength(2)
    expect(cover_queries[0]?.[1]).toEqual([1])
    expect(cover_queries[1]?.[1]).toEqual([4])
    expect(mocks.commit).toHaveBeenCalledOnce()
    expect(mocks.release).toHaveBeenCalledOnce()
  })

  it('checks server viewer identity even when the caller supplies an authorized body hash', async () => {
    const admin = await get_story_body(1, { id: 7, is_admin: true } as AuthUser)
    expect(admin?.markdown).toContain('secret')
    expect(await get_story_body(1, { id: 7, is_admin: true } as AuthUser, admin!.representation_version)).toBeNull()
    const guest = await get_story_body(1, null, admin!.representation_version)
    expect(guest).not.toBeNull()
    expect(guest?.markdown).not.toContain('secret')
    expect(guest?.representation_version).not.toBe(admin?.representation_version)
  })

  it('redacts the remaining private region in a legacy body with an unmatched opening tag', async () => {
    mocks.story.markdown = '公开前文\n\n<good>\nPRIVATE_FIRST_LINE\n\nPRIVATE_LAST_LINE'

    const viewer = await get_story_body(1, null)

    expect(viewer).toMatchObject({ has_private: true, private_readable: false })
    expect(viewer?.markdown).toContain('公开前文')
    expect(viewer?.markdown).toContain('你无权查看此处的机密内容')
    expect(viewer?.markdown).not.toContain('PRIVATE_FIRST_LINE')
    expect(viewer?.markdown).not.toContain('PRIVATE_LAST_LINE')
  })

  it('detects two mechanical body changes within the same second and cover replacement with the same etag', async () => {
    const body = await get_story_body(1, null)
    mocks.story.markdown = 'public changed\n\n<good>\nsecret\n</good>\n'
    const changed = await get_story_body(1, null, body!.representation_version)
    expect(changed?.updated_at).toBe(body?.updated_at)
    expect(changed?.revision).toBe(body?.revision)
    expect(changed?.representation_version).not.toBe(body?.representation_version)
    mocks.cover_key = 'cover-b'
    const cover = await get_story_body(1, null, changed!.representation_version)
    expect(cover?.cover_version).toBe(changed?.cover_version)
    expect(cover?.cover_url).not.toBe(changed?.cover_url)
  })

  it('keeps unrelated namespace and title changes out of body freshness', async () => {
    const body = await get_story_body(1, null)
    mocks.story.namespace_revision = 12
    mocks.title_revision = 20
    expect(await get_story_body(1, null, body!.representation_version)).toBeNull()
    const fresh = await get_story_body(1, null)
    expect(fresh).toMatchObject({ namespace_revision: 12, title_revision: 20, representation_version: body!.representation_version })
  })

  it('rolls back and releases a missing story', async () => {
    mocks.story = {}
    await expect(get_story_body(1, null)).rejects.toMatchObject({ statusCode: 404 })
    expect(mocks.commit).not.toHaveBeenCalled()
    expect(mocks.rollback).toHaveBeenCalledOnce()
    expect(mocks.release).toHaveBeenCalledOnce()
  })
})

it('rejects publishing a malformed private region on creation and update', async () => {
  const markdown = '---\ntitle: new-story\n---\n\n<good>\nPRIVATE_TEXT\n'
  const error = { statusCode: 400, message: expect.stringContaining('good') }

  await expect(create_story(7, markdown, true)).rejects.toMatchObject(error)
  await expect(update_story(1, markdown, 9, true)).rejects.toMatchObject(error)

  expect(mocks.execute.mock.calls.some(([sql]) => /^(?:INSERT INTO|UPDATE) content_stories\b/.test(sql))).toBe(false)
  expect(mocks.commit).not.toHaveBeenCalled()
  expect(mocks.rollback).toHaveBeenCalledTimes(2)
})

describe('story publication event dates', () => {
  it.each([
    [undefined, 'day', []],
    ['2026/10/14', 'day', ['2026-10-14']],
    ['2026/10', 'month', ['2026-10-01']],
  ] as const)('persists the event date array on creation and update (time=%s)', async (time, precision, dates) => {
    const execute = mocks.execute.getMockImplementation()!
    mocks.execute.mockImplementation(async (sql: string) => {
      if (sql.startsWith('SELECT id, title FROM content_stories') || sql.startsWith('SELECT id FROM content_stories WHERE title'))
        return [[]]
      if (sql.startsWith('INSERT INTO content_stories'))
        return [{ insertId: 2 }]
      if (sql.startsWith('UPDATE content_stories'))
        return [{ affectedRows: 1 }]
      return execute(sql)
    })
    const markdown = ['---', 'title: story', ... (time ? [`time: ${time}`] : []), '---', '正文'].join('\n')
    expect(await create_story(7, markdown, true)).toBe(2)
    await update_story(1, markdown, 9, true)
    const inserted = mocks.execute.mock.calls.find(([sql]) => sql.startsWith('INSERT INTO content_stories'))!
    const updated = mocks.execute.mock.calls.find(([sql]) => sql.startsWith('UPDATE content_stories'))!
    expect(inserted[1].slice(5, 7)).toEqual([precision, JSON.stringify(dates)])
    expect(updated[1].slice(6, 8)).toEqual([precision, JSON.stringify(dates)])
  })
})

describe('story publication cover access', () => {
  const attachments = [
    { file_name: 'Docs.good/Cover.png.good', version: 'private', is_private: 1 },
    { file_name: 'Docs.good/Cover.png', version: 'redacted', is_private: 0 },
    { file_name: 'Docs.good/Photo.png', version: 'inherited-private', is_private: 1 },
  ]
  beforeEach(() => {
    const execute = mocks.execute.getMockImplementation()!
    mocks.execute.mockImplementation(async (sql: string) => {
      if (sql.startsWith('SELECT id, title FROM content_stories') || sql.startsWith('SELECT id FROM content_stories WHERE title'))
        return [[]]
      if (sql.startsWith('SELECT file_name, version, is_private FROM content_story_attachments'))
        return [attachments]
      if (sql.startsWith('UPDATE content_stories'))
        return [{ affectedRows: 1 }]
      return execute(sql)
    })
  })

  it.each(['DOCS.GOOD/COVER.PNG.GOOD', 'docs.good/photo.png'])('rejects the confidential attachment named by the cover (%s)', async (path) => {
    const markdown = `---\ntitle: story\ncover: ![封面](att://${path})\n---\n正文`

    await expect(update_story(1, markdown, 9, true)).rejects.toMatchObject({ statusCode: 400, message: private_cover_error_message })
    expect(mocks.execute.mock.calls.some(([sql]) => sql.startsWith('UPDATE content_stories'))).toBe(false)
    expect(mocks.commit).not.toHaveBeenCalled()
    expect(mocks.rollback).toHaveBeenCalledOnce()
  })

  it.each([
    { link: 'att://docs.good/cover.png', version: 'redacted' },
    { link: 'https://example.com/cover.png', version: null },
  ])('publishes a readable cover ($link)', async ({ link, version }) => {
    const markdown = `---\ntitle: story\ncover: ![封面](${link})\n---\n正文`

    await expect(update_story(1, markdown, 9, true)).resolves.toMatchObject({ revision: 10 })
    const updated = mocks.execute.mock.calls.find(([sql]) => sql.startsWith('UPDATE content_stories'))!
    expect(updated[1][5]).toBe(version)
    expect(mocks.commit).toHaveBeenCalledOnce()
  })
})
