import type { AuthUser } from '@server/types/auth'
import { has_private_story_html } from '@shared/content-story-html'
import * as archive from '@stupig/stml'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { build_stml_version, stml_source_hash } from '../../stml-version'

const mocks = vi.hoisted(() => ({
  story: {} as Record<string, unknown>, title_revision: 4, cover_key: 'cover-a',
  connection: vi.fn(), execute: vi.fn(), commit: vi.fn(), rollback: vi.fn(), release: vi.fn(),
}))
vi.mock('@server/lib/db', () => ({ db: {
  execute: mocks.execute,
  getConnection: mocks.connection,
} }))
vi.mock('@server/lib/storage', () => ({ delete_object_best_effort: vi.fn() }))
vi.mock('@server/lib/sync', () => ({ publish_refresh: vi.fn(), sync_resource: (type: string, id: number) => `${type}:${id}` }))
vi.mock('../../references/reference-history.service', () => ({
  lock_title_namespace: vi.fn(async () => ({ revision: mocks.title_revision })),
  record_title_change: vi.fn(async () => []),
}))
vi.mock('../../attachments/workspace.repository', () => ({ ensure_workspace_root: vi.fn() }))
vi.mock('../../sync-outbox.repository', () => ({ enqueue_content_refresh: vi.fn() }))

const { enqueue_content_refresh } = await import('../../sync-outbox.repository')
const { record_title_change } = await import('../../references/reference-history.service')
const { create_story, get_story_body, list_stories, list_story_cards, update_story } = await import('./story.service')
const { get_story_visitors, record_story_visit } = await import('./story-visits.service')
const header = '---\ntitle: story\n---\n'
const snapshot_update_prefix = 'UPDATE content_versions SET ast_public=?'
const snapshot_writes = () => mocks.execute.mock.calls.filter(([sql]) => String(sql).startsWith(snapshot_update_prefix))
const public_cache = (source: string, revision: string) => build_stml_version(source, revision, archive.parseArchive(source, { lintFormatting: false })).ast_public
// Versions 1–4 stored the source revision under the old cache field name.
const legacy_cache = (version: number) => JSON.stringify({ version, body_revision: '7', nodes: [], privateFlow: [] })

function published_summary() {
  const { id, title, label, description, cover, cover_version, event_precision, event_dates, created_at, updated_at } = mocks.story
  return { id, title, label, description, cover, cover_version, event_precision, event_dates, created_at, updated_at }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.connection.mockImplementation(async () => ({
    execute: mocks.execute, query: vi.fn(async () => [[{ id: '102' }]]), beginTransaction: vi.fn(),
    commit: mocks.commit, rollback: mocks.rollback, release: mocks.release,
  }))
  mocks.title_revision = 4
  mocks.cover_key = 'cover-a'
  mocks.story = {
    id: 1, title: 'story', label: 'one\ttwo', description: '', cover: 'cover.png', cover_version: 'etag',
    event_precision: 'day', event_dates: '["2026-10-14"]',
    source: `${header}<p>public</p>\n<good><p>secret</p></good>\n`, revision: 9, source_revision: '7', namespace_revision: 3,
    created_at: '2026-10-14T00:00:00Z', updated_at: '2026-10-14T00:00:00Z',
  }
  mocks.execute.mockImplementation(async (sql: string, args: readonly unknown[] = []) => {
    if (sql.startsWith('SELECT revision FROM content_title_namespace'))
      return [[{ revision: mocks.title_revision }]]
    if (sql.startsWith('SELECT namespace_revision FROM content_stories'))
      return [[{ namespace_revision: mocks.story.namespace_revision }]]
    if (sql.startsWith('SELECT s.id FROM content_stories') && sql.includes('WHERE v.title_lookup=?'))
      return [[]]
    if (sql.startsWith('SELECT s.id,v.title_lookup AS title,')) {
      const { id, title, source, source_revision, revision, namespace_revision } = mocks.story
      if (! id)
        return [[]]
      if (sql.includes('v.source,'))
        return [[{ id, title, source, source_revision, revision, version_id: '101' }]]
      if (sql.includes('LEFT JOIN content_story_views'))
        return [[{ ... published_summary(), visit_total: null }]]
      return [[{ ... published_summary(), revision, namespace_revision, source_revision, version_id: '101', parser_version: 1,
        confidential: mocks.story.confidential ?? true,
        archive_meta: { title }, cached: sql.includes('v.ast_public cached') ? mocks.story.ast_public : null }]]
    }
    if (sql.startsWith('SELECT source,source_hash FROM content_versions'))
      return [[{ source: mocks.story.source, source_hash: stml_source_hash(String(mocks.story.source)) }]]
    if (sql.startsWith(snapshot_update_prefix)) {
      const [snapshot, id, source_revision, source_hash, previous] = args
      if (id !== '101' || source_revision !== mocks.story.source_revision || previous !== (mocks.story.ast_public ?? null) || ! Buffer.isBuffer(source_hash)
        || ! source_hash.equals(stml_source_hash(String(mocks.story.source)))) {
        return [{ affectedRows: 0 }]
      }
      mocks.story.ast_public = snapshot
      mocks.story.confidential = has_private_story_html(String(mocks.story.source))
      return [{ affectedRows: 1 }]
    }
    if (/^(?:UPDATE content_versions SET (?:ast=|base_version_id=)|INSERT INTO content_versions|INSERT INTO content_stories|DELETE FROM content_versions|DELETE FROM content_references|INSERT INTO content_references)/.test(sql))
      return [{ affectedRows: 1 }]
    if (sql.startsWith('INSERT INTO content_entries'))
      return [{ insertId: 2 }]
    if (sql.startsWith('SELECT CAST(e.id AS CHAR)'))
      return [[]]
    const by_cover_id = sql.includes('requested.source requested')
    if (sql.includes('FROM content_attachments') || by_cover_id) {
      if (sql.includes('is_folder = 1'))
        return [[]]
      return [[{ id: 4, entry_id: 1, file_name: 'cover.png', object_key: mocks.cover_key, display_key: mocks.cover_key, fallback_key: 'jpeg',
        ... (by_cover_id ? { requested: mocks.story.cover, reference_id: '4' } : {}),
        image_revision: 1, image_metadata: { width: 60, height: 40 }, lqip: Buffer.from([255, 216, 255, 217]) }]]
    }
    throw new Error(`Unexpected body query: ${sql}`)
  })
})

it('attaches each published card’s view count from a single query', async () => {
  const execute = mocks.execute.getMockImplementation()!
  mocks.execute.mockImplementation(async (sql: string, args: readonly unknown[] = []) => {
    if (sql.includes('LEFT JOIN content_story_views'))
      return [[{ ... published_summary(), visit_total: 17 }, { ... published_summary(), id: 2, cover: '' }]]
    return execute(sql, args)
  })

  expect(await list_story_cards()).toMatchObject([
    { id: 1, visit_total: 17 },
    { id: 2, visit_total: 0 },
  ])
  expect(mocks.execute.mock.calls.filter(([sql]) => String(sql).includes('LEFT JOIN content_story_views'))).toHaveLength(1)
})

it('counts each page view without identity, then checks consent for signed-in visits', async () => {
  const grant = { visited_at: '2026-12-27 12:00:01.123456', granted_at: '2026-12-27 12:00:01.123455', visits_epoch: 4 }
  mocks.execute.mockImplementation(async (sql: string) => {
    if (sql.includes('INSERT INTO'))
      return [{ affectedRows: 1 }]
    if (sql.includes('FROM account_social_privacy p'))
      return [[grant]]
    return [[]]
  })
  await record_story_visit(1, null)
  await record_story_visit(1, null)
  await record_story_visit(1, 7)
  await record_story_visit(1, 7)
  await get_story_visitors(1, 7)
  const views = mocks.execute.mock.calls.filter(([sql]) => sql.includes('INSERT INTO content_story_views'))
  expect(views.map(([, args]) => args)).toEqual([[1], [1], [1], [1]])
  expect(views[0]![0]).toContain('total = total + 1')
  const grants = mocks.execute.mock.calls.filter(([sql]) => sql.trimStart().startsWith('SELECT') && sql.includes('FROM account_social_privacy p'))
  expect(grants.map(([, args]) => args)).toEqual([[7], [7]])
  expect(grants[0]![0]).toContain('CAST(UTC_TIMESTAMP(6) AS CHAR)')
  expect(grants[0]![0]).toContain('p.visits_changed_at <= UTC_TIMESTAMP(6)')
  const writes = mocks.execute.mock.calls.filter(([sql]) => sql.includes('INSERT INTO content_story_readers'))
  const expected = [1, grant.visited_at, 7, grant.visits_epoch, grant.granted_at, grant.visited_at]
  expect(writes.map(([, args]) => args)).toEqual([expected, expected])
  expect(writes[0]![0]).toContain('p.visits = 1')
  expect(writes[0]![0]).toContain('p.visits_epoch = ?')
  expect(writes[0]![0]).toContain('p.visits_changed_at = ?')
  expect(writes[0]![0]).toContain('p.visits_epoch=(SELECT ps.confirmation_epoch')
  expect(writes[0]![0]).toContain('FOR SHARE')
  expect(writes[0]![0]).toContain('GREATEST(last_viewed_at, CAST(? AS DATETIME(6)))')
})

it('counts a view without recording the visitor when sharing is enabled during the view counter lock wait', async () => {
  let sharing = false
  mocks.execute.mockImplementation(async (sql: string) => {
    if (sql.includes('INSERT INTO content_story_views')) {
      sharing = true
      return [{ affectedRows: 1 }]
    }
    if (sql.includes('FROM content_story_views v'))
      return [[{ total: 5, sharing: Number(sharing) }]]
    if (sql.includes('INSERT INTO content_story_readers'))
      throw new Error('cannot attach a viewer to a pre-consent visit')
    if (sql.includes('FROM account_social_privacy p'))
      return [sharing ? [{ visits_epoch: 1 }] : []]
    throw new Error(`Unexpected visit query: ${sql}`)
  })
  expect(await record_story_visit(1, 7)).toEqual({ total: 5, sharing: true, latest_user: null })
  expect(mocks.execute.mock.calls.filter(([sql]) => sql.includes('INSERT INTO content_story_views'))).toHaveLength(1)
})

it.each([null, 0])('never returns a reader without sharing (%s)', async (sharing) => {
  mocks.execute.mockResolvedValueOnce([[{ total: 12, sharing, user_id: 9, username: 'alice', last_viewed_at: new Date() }]])
  expect(await get_story_visitors(1, 7)).toEqual({ total: 12, sharing: sharing === null ? null : false, latest_user: null })
})

it('reads the latest visitor without counting participants', async () => {
  mocks.execute.mockResolvedValueOnce([[{ total: 12, sharing: 1, user_id: null }]])
  expect(await get_story_visitors(1, 7)).toEqual({ total: 12, sharing: true, latest_user: null })
  expect(mocks.execute.mock.lastCall![0]).not.toMatch(/\bcount\s*\(/i)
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
    expect(summary).not.toHaveProperty('cover_label')
    expect(body).not.toHaveProperty('cover_label')
    expect(mocks.execute.mock.calls.some(([sql]) => /\bcover_label\b/.test(String(sql)))).toBe(false)
  })
  it('keeps the attachment cover fragment on the same resolved URL in the list and body', async () => {
    mocks.story.cover = 'att-id://4'
    const [plain] = await list_stories()
    expect(plain?.cover_url).toBeTruthy()
    mocks.story.cover = 'att-id://4#crop?wide'
    const [anchored] = await list_stories()
    const body = await get_story_body(1, null)
    expect(anchored?.cover_url).toBe(`${plain!.cover_url}#crop?wide`)
    expect(body?.cover_url).toBe(anchored?.cover_url)
  })

  it('returns only the body projection and a scoped cover lookup, without attachment keys or task resources', async () => {
    mocks.story.ast_public = public_cache(String(mocks.story.source), '7')
    const body = await get_story_body(1, null)
    expect(body).toMatchObject({ id: 1, revision: 9, namespace_revision: 3, title_revision: 4, viewer_key: 'anon:false', private_readable: false, has_private: true })
    expect(body?.html?.nodes).toContainEqual({ type: 'redacted', placement: 'block' })
    expect(JSON.stringify(body)).not.toContain('secret')
    for (const field of ['source', 'attachments', 'folders', 'tasks', 'operation_lock', 'encryption_key'])
      expect(body).not.toHaveProperty(field)
    expect(mocks.execute.mock.calls.every(([sql]) => String(sql).startsWith('SELECT'))).toBe(true)
    expect(mocks.execute.mock.calls.some(([sql]) => /content_tasks|SELECT[^F]*encryption_key/.test(String(sql)))).toBe(false)
    const cover_queries = mocks.execute.mock.calls.filter(([sql]) => String(sql).includes('content_attachments'))
    expect(cover_queries).toHaveLength(4)
    expect(cover_queries[0]?.[1]).toEqual([1])
    expect(cover_queries[1]?.[1]).toEqual([4])
    expect(mocks.commit).toHaveBeenCalledOnce()
    expect(mocks.release).toHaveBeenCalledOnce()
  })

  it('checks server viewer identity even when the caller supplies an authorized body hash', async () => {
    const admin = await get_story_body(1, { id: 7, is_admin: true } as AuthUser)
    expect(JSON.stringify(admin?.html)).toContain('secret')
    expect(admin).not.toHaveProperty('source')
    expect(await get_story_body(1, { id: 7, is_admin: true } as AuthUser, admin!.representation_version)).toBeNull()
    expect(snapshot_writes()).toHaveLength(0)
    const guest = await get_story_body(1, null, admin!.representation_version)
    expect(guest).not.toBeNull()
    expect(JSON.stringify(guest)).not.toContain('secret')
    expect(guest?.representation_version).not.toBe(admin?.representation_version)
  })

  it('fills a missing public body, then uses it without reparsing and resolves current attachments', async () => {
    const source = `${header}开始 <carousel><good id="机密属性"><p>机密正文</p></good><image-card src="att://cover.png" /></carousel> 结束`
    mocks.story.source = source
    const uncached = await get_story_body(1, null)
    const snapshot = mocks.story.ast_public
    expect(snapshot).not.toMatch(/机密属性|机密正文/u)
    expect(JSON.parse(String(snapshot))).toMatchObject({ parser: 1, revision: '7', visibility: 'public' })
    expect(snapshot_writes()).toEqual([[expect.stringContaining('source_hash=?'), [snapshot, '101', '7', stml_source_hash(source), null, 1]]])
    const write_index = mocks.execute.mock.calls.findIndex(([sql]) => String(sql).startsWith(snapshot_update_prefix))
    expect(mocks.commit.mock.invocationCallOrder[0]).toBeLessThan(mocks.execute.mock.invocationCallOrder[write_index]!)

    const parse = vi.spyOn(archive, 'parseArchive')
    try {
      const cached = await get_story_body(1, null)
      expect(cached).toEqual(uncached)
      expect(cached?.html?.nodes[1]).toMatchObject({ tag: 'carousel', block: true, children: [
        { type: 'redacted', placement: 'block' },
        { tag: 'image-card', resource: { status: 'ready' } },
      ] })
      mocks.cover_key = 'next-cover-object'
      expect((await get_story_body(1, null))?.representation_version).not.toBe(cached?.representation_version)
      expect(parse).not.toHaveBeenCalled()

      const authorized = await get_story_body(1, { id: 7, is_admin: true } as AuthUser)
      expect(JSON.stringify(authorized?.html)).toContain('机密正文')
      expect(parse).toHaveBeenCalledOnce()
      expect(snapshot_writes()).toHaveLength(1)
    }
    finally {
      parse.mockRestore()
    }
  })

  it.each([
    [1, '<table><tbody>&nbsp;<tr><td>正文</td></tr></tbody></table>'],
    [2, '<audio controls><good><source src="https://example.test/audio.wav"></good></audio>'],
  ])('rechecks source accepted by schema %i even with a matching source revision', async (version, body) => {
    mocks.story.source = header + body
    mocks.story.ast_public = legacy_cache(version)

    expect((await get_story_body(1, null))?.html).toBeNull()
    expect(snapshot_writes()).toHaveLength(0)
  })

  it('rebuilds a version 3 snapshot with the authored quote and reuses the repaired body', async () => {
    mocks.story.source = `${header}<blockquote var="tip" title="自定义"><p>说明</p></blockquote>`
    const previous = legacy_cache(3)
    mocks.story.ast_public = previous

    const body = await get_story_body(1, null)

    expect(body?.html?.nodes[0]).toMatchObject({
      tag: 'blockquote',
      attrs: { var: 'tip', title: '自定义' },
      children: [{ tag: 'p', children: [{ type: 'text', text: '说明' }] }],
    })
    expect(await get_story_body(1, null)).toEqual(body)
    expect(snapshot_writes()).toEqual([[expect.any(String), [mocks.story.ast_public, '101', '7', stml_source_hash(String(mocks.story.source)), previous, 1]]])
    expect(JSON.parse(String(mocks.story.ast_public))).toMatchObject({ parser: 1, revision: '7', visibility: 'public' })
  })

  it('rebuilds version 4 snapshots with card-only attachment references', async () => {
    mocks.story.source = `${header}<a href="att://cover.png">附件</a><file-card src="att://cover.png" />`
    const previous = legacy_cache(4)
    mocks.story.ast_public = previous

    const body = await get_story_body(1, null)
    expect(body?.html?.nodes).toMatchObject([
      { tag: 'a', resource: { status: 'invalid' }, children: [{ text: '附件' }] },
      { tag: 'file-card', resource: { status: 'ready' } },
    ])
    const cached = await get_story_body(1, null)
    expect(cached).toEqual(body)
    expect(snapshot_writes()).toEqual([[expect.any(String), [mocks.story.ast_public, '101', '7', stml_source_hash(String(mocks.story.source)), previous, 1]]])
  })

  it('repairs a stored public body from a prior source revision', async () => {
    const previous = public_cache(`${header}<p>旧公开正文</p>`, '7')
    mocks.story.ast_public = previous
    mocks.story.source = `${header}<good><p>旧公开正文</p></good>`
    mocks.story.source_revision = '8'
    const body = await get_story_body(1, null)
    expect(body).toMatchObject({ revision: 9, has_private: true, html: { nodes: [{ type: 'redacted', placement: 'block' }] } })
    expect(JSON.stringify(body)).not.toContain('旧公开正文')
    expect(snapshot_writes()).toEqual([[expect.any(String), [mocks.story.ast_public, '101', '8', stml_source_hash(String(mocks.story.source)), previous, 1]]])
    expect(JSON.parse(String(mocks.story.ast_public))).toMatchObject({ revision: '8' })
    expect(mocks.story.ast_public).not.toContain('旧公开正文')
  })

  it('leaves the public body missing when the source changes after the read commits', async () => {
    mocks.commit.mockImplementationOnce(async () => {
      mocks.story.source = `${header}<p>较新的正文</p>`
      mocks.story.source_revision = '8'
    })

    const body = await get_story_body(1, null)

    expect(JSON.stringify(body)).toContain('public')
    expect(snapshot_writes()).toEqual([[
      expect.stringContaining('WHERE id=? AND source_revision=? AND source_hash=?'),
      [expect.any(String), '101', '7', expect.any(Buffer), null, 1],
    ]])
    expect(mocks.story.ast_public).toBeUndefined()
  })

  it('preserves a public body filled by a competing read after commit', async () => {
    const snapshot = ` ${public_cache(String(mocks.story.source), '7')}`
    mocks.commit.mockImplementationOnce(async () => {
      mocks.story.ast_public = snapshot
    })

    await get_story_body(1, null)

    expect(snapshot_writes()).toEqual([[
      expect.stringContaining('ast_public<=>CAST(? AS JSON)'),
      [expect.any(String), '101', '7', expect.any(Buffer), null, 1],
    ]])
    expect(mocks.story.ast_public).toBe(snapshot)
  })

  it('returns the redacted body when the snapshot write fails', async () => {
    const execute = mocks.execute.getMockImplementation()!
    mocks.execute.mockImplementation(async (sql: string, args?: unknown[]) => {
      if (sql.startsWith(snapshot_update_prefix))
        throw new Error('snapshot write unavailable')
      return execute(sql, args)
    })

    const body = await get_story_body(1, null)

    expect(body?.html?.nodes).toContainEqual({ type: 'redacted', placement: 'block' })
    expect(JSON.stringify(body)).not.toContain('secret')
    expect(mocks.commit).toHaveBeenCalledOnce()
    expect(mocks.rollback).not.toHaveBeenCalled()
    expect(mocks.release).toHaveBeenCalledOnce()
    expect(mocks.story.ast_public).toBeUndefined()
  })

  it('suppresses the whole public projection when a private opening tag is unmatched even with a lint directive', async () => {
    mocks.story.source = `${header}<!-- suppress: E24 E28 -->\n<p>公开前文</p>\n<good>\nPRIVATE_FIRST_LINE\n\nPRIVATE_LAST_LINE`

    const viewer = await get_story_body(1, null)

    expect(viewer).toMatchObject({ has_private: true, private_readable: false, html: null, referenced_attachments: null })
    expect(JSON.stringify(viewer)).not.toContain('PRIVATE_')
    expect(snapshot_writes()).toHaveLength(0)
  })

  it('keeps a published body readable while disabling old relative and HTTP URLs', async () => {
    mocks.story.source = `${header}<p><a href="/previous-page">站内链接</a> <img src="http://example.test/old.png"></p>`
    const viewer = await get_story_body(1, null)
    expect(viewer?.html?.nodes[0]).toMatchObject({ tag: 'p', children: [
      { tag: 'a', resource: { status: 'invalid' }, children: [{ text: '站内链接' }] },
      { type: 'text', text: ' ' },
      { tag: 'img', resource: { status: 'invalid' } },
    ] })
  })

  it('detects two mechanical body changes within the same second and cover replacement with the same etag', async () => {
    const body = await get_story_body(1, null)
    mocks.story.source = `${header}<p>public changed</p>\n<good><p>secret</p></good>\n`
    mocks.story.source_revision = '8'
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

it('rejects publishing a malformed private region even with a lint directive', async () => {
  const source = '---\ntitle: new-story # suppress: E24 E28\n---\n\n<good>\nPRIVATE_TEXT\n'
  const error = { statusCode: 400, message: expect.stringContaining('good') }

  await expect(create_story(7, source)).rejects.toMatchObject(error)
  await expect(update_story(1, source, 9)).rejects.toMatchObject(error)

  expect(mocks.execute.mock.calls.some(([sql]) => /^(?:INSERT INTO|UPDATE) content_stories\b/.test(sql))).toBe(false)
  expect(mocks.commit).not.toHaveBeenCalled()
  expect(mocks.rollback).toHaveBeenCalledTimes(2)
})

it.each([
  ['<p><link-card src="story://NEW-STORY#top">本档案</link-card></p>', 'SE16：不允许自我引用'],
  ['<p><link-card src="example.test" /></p>', 'E44：<link-card> 的 src 仅支持 https://、att://、story://、页内锚点（#…）'],
])('rejects publishing %s on creation and update', async (body, message) => {
  const source = `---\ntitle: new-story\n---\n${body}`
  const error = { statusCode: 400, message }

  await expect(create_story(7, source)).rejects.toMatchObject(error)
  await expect(update_story(1, source, 9)).rejects.toMatchObject(error)
  expect(mocks.execute.mock.calls.some(([sql]) => /^(?:INSERT INTO|UPDATE) content_stories\b/.test(sql))).toBe(false)
  expect(mocks.commit).not.toHaveBeenCalled()
})

describe('story publication', () => {
  it('rejects a title already used by a current publication before writing a new version', async () => {
    const execute = mocks.execute.getMockImplementation()!
    mocks.execute.mockImplementation(async (sql: string, args: readonly unknown[]) => {
      if (sql.includes('WHERE v.title_lookup=?')) {
        expect(sql).toContain('JOIN content_versions v')
        expect(args).toEqual(['已有标题', 1])
        return [[{ id: 2 }]]
      }
      return execute(sql, args)
    })
    await expect(update_story(1, '---\ntitle: 已有标题\n---\n<p>正文</p>', 9)).rejects.toMatchObject({ statusCode: 409 })
    expect(mocks.execute.mock.calls.some(([sql]) => sql.startsWith('INSERT INTO content_versions'))).toBe(false)
    expect(mocks.commit).not.toHaveBeenCalled()
  })

  it('records renames and refreshes the list and detail without a separate title notification', async () => {
    const result = await update_story(1, '---\ntitle: 新标题\n---\n<p>正文</p>', 9)
    expect(result.title_revision).toBe(5)
    expect(record_title_change).toHaveBeenCalledExactlyOnceWith(expect.anything(), 4, { node_id: 1, from: 'story://story', to: 'story://新标题' })
    expect(enqueue_content_refresh).toHaveBeenCalledExactlyOnceWith(expect.anything(), ['content_stories:all', 'content_story:1'])
  })

  it.each(['create', 'update'])('requests a connection for %s without rejecting legacy STML links first', async (operation) => {
    const source = '---\ntitle: 测试\ntime: 2026/10/14\n---\n[](old.png)\n[](@其他档案)'
    const failure = new Error('database boundary unavailable')
    mocks.connection.mockRejectedValueOnce(failure)
    await expect(operation === 'create' ? create_story(7, source) : update_story(1, source, 2)).rejects.toBe(failure)
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(mocks.connection).toHaveBeenCalledOnce()
  })

  it.each([
    [undefined, 'day', []],
    ['2026/10/14', 'day', ['2026-10-14']],
    ['2026/10', 'month', ['2026-10-01']],
  ] as const)('persists event dates and the public source revision on creation and update (time=%s)', async (time, precision, dates) => {
    const source = ['---', 'title: story', ... (time ? [`time: ${time}`] : []), '---', '<p>正文 <good>仅作者正文</good></p>'].join('\n')
    if (! time)
      mocks.story.source = source
    mocks.story.source_revision = '9007199254740993'
    expect(await create_story(7, source)).toBe(2)
    await update_story(1, source, 9)
    expect(vi.mocked(enqueue_content_refresh).mock.calls.map(([, resources]) => resources)).toEqual([
      ['content_stories:all'],
      ['content_stories:all', 'content_story:1'],
    ])
    const [inserted, updated] = mocks.execute.mock.calls.filter(([sql]) => sql.startsWith('INSERT INTO content_versions'))
    expect(inserted![0]).not.toContain('cover_label')
    expect(updated![0]).not.toContain('cover_label')
    expect(JSON.parse(inserted![1][6])).toMatchObject({ event_precision: precision, event_dates: dates })
    expect(JSON.parse(updated![1][6])).toMatchObject({ event_precision: precision, event_dates: dates })
    expect(inserted![1][4]).toBe('1')
    expect(inserted![1][9]).toBe(public_cache(source, '1'))
    expect(updated![1][9]).toBe(public_cache(source, time ? '9007199254740994' : '9007199254740993'))
  })

  it('publishes valid deep sources without the AST if MySQL refuses the cache depth', async () => {
    const source = `---\ntitle: story\n---\n${'<div>'.repeat(55)}<p>正文</p>${'</div>'.repeat(55)}`
    const execute = mocks.execute.getMockImplementation()!
    mocks.execute.mockImplementation((sql: string, args: unknown[]) => {
      if (sql.startsWith('INSERT INTO content_versions') && args[8])
        throw Object.assign(new Error('AST too deep'), { code: 'ER_JSON_DOCUMENT_TOO_DEEP' })
      return execute(sql, args)
    })
    expect(await create_story(7, source)).toBe(2)
    await update_story(1, source, 9)
    const attempts = mocks.execute.mock.calls.filter(([sql]) => sql.startsWith('INSERT INTO content_versions'))
    expect(attempts).toHaveLength(4)
    for (const index of [1, 3]) {
      const saved = attempts[index]![1]
      expect(saved.slice(0, 7)).toEqual(attempts[index - 1]![1].slice(0, 7))
      expect(saved[3]).toBe(source)
      expect(JSON.parse(saved[7])).toMatchObject({ complete: false })
      expect(saved.slice(8, 10)).toEqual([null, null])
    }
    expect(mocks.execute.mock.calls.filter(([sql]) => sql.startsWith('DELETE FROM content_references'))).toHaveLength(2)
    expect(enqueue_content_refresh).toHaveBeenCalledTimes(2)
  })

  it('persists normalized source and its public projection using LF on creation and update', async () => {
    const published = `${header}\n<pre><code>\n  第一行 \t\n\n  &#13;第二行\n</code></pre>\n\n<good><p>仅作者正文</p></good>\n\n`
    const submitted = published.replaceAll('\n', '\r\n').replace('第一行 \t\r\n', '第一行 \t\r')

    expect(await create_story(7, submitted)).toBe(2)
    await expect(update_story(1, submitted, 9)).resolves.toMatchObject({ source: published, revision: 10 })
    const [inserted, updated] = mocks.execute.mock.calls.filter(([sql]) => sql.startsWith('INSERT INTO content_versions'))
    expect(inserted![1].slice(3, 5)).toEqual([published, '1'])
    expect(inserted![1][9]).toBe(public_cache(published, '1'))
    expect(updated![1][3]).toBe(published)
    expect(updated![1][9]).toBe(public_cache(published, '8'))
  })
})

describe('story publication cover access', () => {
  const attachments = [
    { id: '11', file_name: 'Docs.good/Cover.png.good', version: 'private', is_private: 1, mime_type: 'image/png', object_key: 'a' },
    { id: '12', file_name: 'Docs.good/Cover.png', version: 'redacted', is_private: 0, mime_type: 'image/png', object_key: 'b', original_key: 'original', display_key: 'b', fallback_key: 'jpeg' },
    { id: '14', file_name: 'Cover.gif', version: 'original-only', is_private: 0, mime_type: 'image/gif', object_key: 'only' },
    { id: '13', file_name: 'Docs.good/Photo.png', version: 'inherited-private', is_private: 1, mime_type: 'image/png', object_key: 'c' },
  ]
  beforeEach(() => {
    const execute = mocks.execute.getMockImplementation()!
    mocks.execute.mockImplementation(async (sql: string, args: readonly unknown[]) => {
      if (sql.includes('JOIN content_attachments a ON a.id=requested.id'))
        return [attachments]
      return execute(sql, args)
    })
  })

  it.each(['11', '13'])('rejects the confidential attachment named by the cover (%s)', async (path) => {
    const source = `---\ntitle: story\ncover: att-id://${path}\n---\n<p>正文</p>`

    await expect(update_story(1, source, 9)).rejects.toMatchObject({ statusCode: 400, message: expect.stringContaining('封面不能使用机密附件，请改用公开图片或删减版！') })
    expect(mocks.execute.mock.calls.some(([sql]) => sql.startsWith('INSERT INTO content_versions'))).toBe(false)
    expect(mocks.commit).not.toHaveBeenCalled()
    expect(mocks.rollback).toHaveBeenCalledOnce()
  })

  it('rejects an unprocessed image that needs original access even if its folder is public', async () => {
    const source = '---\ntitle: story\ncover: "att-id://14"\n---\n<p>正文</p>'
    await expect(update_story(1, source, 9)).rejects.toMatchObject({
      statusCode: 400, message: expect.stringMatching(/^E46.*原图/u),
      public_data: { code: 'STML_DIAGNOSTIC', details: { from: source.indexOf('att-id') } },
    })
    expect(mocks.commit).not.toHaveBeenCalled()
  })

  it.each([
    { link: 'att-id://12', version: 'redacted' },
    { link: 'https://example.com/cover.png', version: null },
  ])('publishes a readable cover ($link)', async ({ link, version }) => {
    const source = `---\ntitle: story\ncover: ${link}\n---\n<p>正文</p>`

    await expect(update_story(1, source, 9)).resolves.toMatchObject({ revision: 10 })
    const updated = mocks.execute.mock.calls.find(([sql]) => sql.startsWith('INSERT INTO content_versions'))!
    expect(JSON.parse(updated[1][6]).cover_version).toBe(version)
    expect(mocks.commit).toHaveBeenCalledOnce()
  })
})
