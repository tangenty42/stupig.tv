import type { AuthUser } from '@server/types/auth'
import { private_cover_error_message } from '@shared/content-markdown'
import * as archive from '@stupig/stml'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { serializePublicContentHtmlBody } from './public-html-body'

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

const { create_story, get_story_body, list_stories, list_story_cards, update_story } = await import('./story.service')
const { record_story_visit } = await import('./story-visits.service')
const { replay_locked_references } = await import('./reference-history.service')
const header = '---\ntitle: story\n---\n'
const snapshot_update_prefix = 'UPDATE content_stories SET public_html_body = ?'
const snapshot_writes = () => mocks.execute.mock.calls.filter(([sql]) => String(sql).startsWith(snapshot_update_prefix))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.title_revision = 4
  mocks.cover_key = 'cover-a'
  mocks.story = {
    id: 1, title: 'story', label: 'one\ttwo', description: '', cover: 'cover.png', cover_label: '', cover_version: 'etag',
    event_precision: 'day', event_dates: '["2026-10-14"]',
    markdown: `${header}<p>public</p>\n<good><p>secret</p></good>\n`, revision: 9, body_revision: '7', namespace_revision: 3,
    created_at: '2026-10-14T00:00:00Z', updated_at: '2026-10-14T00:00:00Z',
  }
  mocks.execute.mockImplementation(async (sql: string, args: readonly unknown[] = []) => {
    if (sql.includes('content_title_namespace'))
      return [[{ revision: mocks.title_revision, revision_floor: 0 }]]
    if (sql.includes('FROM content_stories'))
      return [[{ ... mocks.story }].filter(row => row.id)]
    if (sql.startsWith(snapshot_update_prefix)) {
      const [snapshot, id, body_revision, previous] = args
      if (id !== mocks.story.id || body_revision !== mocks.story.body_revision || previous !== (mocks.story.public_html_body ?? null))
        return [{ affectedRows: 0 }]
      mocks.story.public_html_body = snapshot
      return [{ affectedRows: 1 }]
    }
    if (sql.includes('FROM content_story_attachments')) {
      if (sql.includes('is_folder = 1'))
        return [[]]
      return [[{ id: 4, story_id: 1, file_name: 'cover.png', object_key: mocks.cover_key, display_key: mocks.cover_key, fallback_key: 'jpeg',
        image_revision: 1, image_metadata: { width: 60, height: 40 }, lqip: Buffer.from([255, 216, 255, 217]) }]]
    }
    throw new Error(`Unexpected body query: ${sql}`)
  })
})

it('attaches each published card’s visitor count from a single grouped query', async () => {
  const execute = mocks.execute.getMockImplementation()!
  mocks.execute.mockImplementation(async (sql: string, args: readonly unknown[] = []) => {
    if (sql.includes('FROM content_story_visits'))
      return [[{ story_id: 1, total: 17 }]]
    if (sql.includes('FROM content_stories'))
      return [[mocks.story, { ... mocks.story, id: 2, cover: '' }]]
    return execute(sql, args)
  })

  expect(await list_story_cards()).toMatchObject([
    { id: 1, visit_total: 17 },
    { id: 2, visit_total: 0 },
  ])
  expect(mocks.execute.mock.calls.filter(([sql]) => String(sql).includes('FROM content_story_visits'))).toHaveLength(1)
})

it('reuses per-device and per-account visitor keys and skips privileged readers', async () => {
  const device = 'aabbccdd-0000-4000-8000-000000000001'
  const other = 'aabbccdd-0000-4000-8000-000000000002'
  const reader = { id: 7 } as AuthUser
  const seen = new Set<string>()
  mocks.execute.mockImplementation(async (sql: string, args: unknown[]) => {
    if (sql.includes('UPDATE content_story_visits'))
      return [{ affectedRows: Number(seen.has(String(args[1]))) }]
    if (sql.includes('INSERT INTO content_story_visits')) {
      seen.add(String(args[0]))
      return [{ affectedRows: 1 }]
    }
    return [[]]
  })
  await record_story_visit(1, null, device, 'source')
  await record_story_visit(1, null, device.toUpperCase(), 'source')
  await record_story_visit(1, null, other, 'source')
  await record_story_visit(1, reader, device, null)
  await record_story_visit(1, reader, other, null)
  await record_story_visit(1, null, 'invalid', 'source')
  await record_story_visit(1, { ... reader, is_admin: true }, device, null)
  await record_story_visit(1, { ... reader, permissions: [{ field: 'content_access', level: 'full' }] }, device, null)

  const writes = mocks.execute.mock.calls.filter(([sql]) => sql.includes('INSERT INTO content_story_visits'))
  expect(writes.map(([, args]) => args[1])).toEqual([1, 1, 7, 7])
  const updates = mocks.execute.mock.calls.filter(([sql]) => sql.includes('UPDATE content_story_visits'))
  expect(updates[0]![1][1]).toEqual(updates[1]![1][1])
  const keys = writes.map(([, args]) => args[0].toString('hex'))
  expect(keys[2]).toBe(keys[3])
  expect(new Set(keys).size).toBe(3)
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
    mocks.story.cover_label = '旧封面说明'
    const [summary] = await list_stories()
    const body = await get_story_body(1, null)
    expect(summary?.cover_image).toMatchObject({ width: 60, height: 40, lqip: 'data:image/jpeg;base64,/9j/2Q==' })
    expect(body?.cover_image).toEqual(summary?.cover_image)
    expect(body?.cover_url).toBe(summary?.cover_url)
    expect(summary?.cover_label).toBeNull()
    expect(body?.cover_label).toBeNull()
    expect(mocks.execute.mock.calls.some(([sql]) => /\bcover_label\b/.test(String(sql)))).toBe(false)
  })
  it('returns only the body projection and a scoped cover lookup, without attachment keys or task resources', async () => {
    mocks.story.public_html_body = serializePublicContentHtmlBody(String(mocks.story.markdown), '7')
    const body = await get_story_body(1, null)
    expect(body).toMatchObject({ id: 1, revision: 9, namespace_revision: 3, title_revision: 4, viewer_key: 'anon:false', private_readable: false, has_private: true })
    expect(body?.html?.nodes).toContainEqual({ type: 'redacted', placement: 'block' })
    expect(JSON.stringify(body)).not.toContain('secret')
    for (const field of ['markdown', 'attachments', 'folders', 'tasks', 'operation_lock', 'encryption_key'])
      expect(body).not.toHaveProperty(field)
    expect(mocks.execute.mock.calls.every(([sql]) => String(sql).startsWith('SELECT'))).toBe(true)
    expect(mocks.execute.mock.calls.some(([sql]) => /content_tasks|SELECT[^F]*encryption_key/.test(String(sql)))).toBe(false)
    const cover_queries = mocks.execute.mock.calls.filter(([sql]) => String(sql).includes('content_story_attachments'))
    expect(cover_queries).toHaveLength(4)
    expect(cover_queries[0]?.[1]).toEqual([1])
    expect(cover_queries[1]?.[1]).toEqual([4])
    expect(mocks.commit).toHaveBeenCalledOnce()
    expect(mocks.release).toHaveBeenCalledOnce()
  })

  it('checks server viewer identity even when the caller supplies an authorized body hash', async () => {
    const admin = await get_story_body(1, { id: 7, is_admin: true } as AuthUser)
    expect(JSON.stringify(admin?.html)).toContain('secret')
    expect(admin).not.toHaveProperty('markdown')
    expect(await get_story_body(1, { id: 7, is_admin: true } as AuthUser, admin!.representation_version)).toBeNull()
    expect(snapshot_writes()).toHaveLength(0)
    const guest = await get_story_body(1, null, admin!.representation_version)
    expect(guest).not.toBeNull()
    expect(JSON.stringify(guest)).not.toContain('secret')
    expect(guest?.representation_version).not.toBe(admin?.representation_version)
  })

  it('fills a missing public body, then uses it without reparsing and resolves current attachments', async () => {
    const source = `${header}开始 <carousel><good id="机密属性"><p>机密正文</p></good><image-card src="att://cover.png" /></carousel> 结束`
    mocks.story.markdown = source
    const uncached = await get_story_body(1, null)
    const snapshot = mocks.story.public_html_body
    expect(snapshot).not.toMatch(/机密属性|机密正文/u)
    expect(JSON.parse(String(snapshot))).toMatchObject({ version: 6, body_revision: '7' })
    expect(snapshot_writes()).toEqual([[expect.stringContaining('updated_at = updated_at'), [snapshot, 1, '7', null]]])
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
  ])('rechecks source accepted by schema %i even with a matching body revision', async (version, body) => {
    mocks.story.markdown = header + body
    mocks.story.public_html_body = JSON.stringify({ version, body_revision: '7', nodes: [], privateFlow: [] })

    expect((await get_story_body(1, null))?.html).toBeNull()
    expect(snapshot_writes()).toHaveLength(0)
  })

  it('rebuilds a version 3 snapshot with the authored quote and reuses the repaired body', async () => {
    mocks.story.markdown = `${header}<blockquote var="tip" title="自定义"><p>说明</p></blockquote>`
    const previous = JSON.stringify({ version: 3, body_revision: '7', nodes: [], privateFlow: [] })
    mocks.story.public_html_body = previous

    const body = await get_story_body(1, null)

    expect(body?.html?.nodes[0]).toMatchObject({
      tag: 'blockquote',
      attrs: { var: 'tip', title: '自定义' },
      children: [{ tag: 'p', children: [{ type: 'text', text: '说明' }] }],
    })
    expect(await get_story_body(1, null)).toEqual(body)
    expect(snapshot_writes()).toEqual([[expect.any(String), [mocks.story.public_html_body, 1, '7', previous]]])
    expect(JSON.parse(String(mocks.story.public_html_body))).toMatchObject({ version: 6, body_revision: '7' })
  })

  it('rebuilds version 4 snapshots with card-only attachment references', async () => {
    mocks.story.markdown = `${header}<a href="att://cover.png">附件</a><file-card src="att://cover.png" />`
    const previous = JSON.stringify({ version: 4, body_revision: '7', nodes: [], privateFlow: [] })
    mocks.story.public_html_body = previous

    const body = await get_story_body(1, null)
    expect(body?.html?.nodes).toMatchObject([
      { tag: 'a', resource: { status: 'invalid' }, children: [{ text: '附件' }] },
      { tag: 'file-card', resource: { status: 'ready' } },
    ])
    const cached = await get_story_body(1, null)
    expect(cached).toEqual(body)
    expect(snapshot_writes()).toEqual([[expect.any(String), [mocks.story.public_html_body, 1, '7', previous]]])
  })

  it('repairs a stored public body from a prior body revision', async () => {
    const previous = serializePublicContentHtmlBody(`${header}<p>旧公开正文</p>`, '7')
    mocks.story.public_html_body = previous
    mocks.story.markdown = `${header}<good><p>旧公开正文</p></good>`
    mocks.story.body_revision = '8'
    const body = await get_story_body(1, null)
    expect(body).toMatchObject({ revision: 9, has_private: true, html: { nodes: [{ type: 'redacted', placement: 'block' }] } })
    expect(JSON.stringify(body)).not.toContain('旧公开正文')
    expect(snapshot_writes()).toEqual([[expect.any(String), [mocks.story.public_html_body, 1, '8', previous]]])
    expect(JSON.parse(String(mocks.story.public_html_body))).toMatchObject({ body_revision: '8' })
    expect(mocks.story.public_html_body).not.toContain('旧公开正文')
  })

  it('leaves the public body missing when the source changes after the read commits', async () => {
    mocks.commit.mockImplementationOnce(async () => {
      mocks.story.markdown = `${header}<p>较新的正文</p>`
      mocks.story.body_revision = '8'
    })

    const body = await get_story_body(1, null)

    expect(JSON.stringify(body)).toContain('public')
    expect(snapshot_writes()).toEqual([[
      expect.stringContaining('WHERE id = ? AND body_revision = CAST(? AS UNSIGNED)'),
      [expect.any(String), 1, '7', null],
    ]])
    expect(mocks.story.public_html_body).toBeUndefined()
  })

  it('preserves a public body filled by a competing read after commit', async () => {
    const snapshot = ` ${serializePublicContentHtmlBody(String(mocks.story.markdown), '7')}`
    mocks.commit.mockImplementationOnce(async () => {
      mocks.story.public_html_body = snapshot
    })

    await get_story_body(1, null)

    expect(snapshot_writes()).toEqual([[
      expect.stringContaining('CAST(public_html_body AS BINARY) <=> CAST(? AS BINARY)'),
      [expect.any(String), 1, '7', null],
    ]])
    expect(mocks.story.public_html_body).toBe(snapshot)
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
    expect(mocks.story.public_html_body).toBeUndefined()
  })

  it('suppresses the whole public projection when a private opening tag is unmatched even with a lint directive', async () => {
    mocks.story.markdown = `${header}<!-- suppress: E24 E28 -->\n<p>公开前文</p>\n<good>\nPRIVATE_FIRST_LINE\n\nPRIVATE_LAST_LINE`

    const viewer = await get_story_body(1, null)

    expect(viewer).toMatchObject({ has_private: true, private_readable: false, html: null, referenced_attachments: null })
    expect(JSON.stringify(viewer)).not.toContain('PRIVATE_')
    expect(snapshot_writes()).toHaveLength(0)
  })

  it('keeps a published body readable while disabling old relative and HTTP URLs', async () => {
    mocks.story.markdown = `${header}<p><a href="/previous-page">站内链接</a> <img src="http://example.test/old.png"></p>`
    const viewer = await get_story_body(1, null)
    expect(viewer?.html?.nodes[0]).toMatchObject({ tag: 'p', children: [
      { tag: 'a', resource: { status: 'invalid' }, children: [{ text: '站内链接' }] },
      { type: 'text', text: ' ' },
      { tag: 'img', resource: { status: 'invalid' } },
    ] })
  })

  it('detects two mechanical body changes within the same second and cover replacement with the same etag', async () => {
    const body = await get_story_body(1, null)
    mocks.story.markdown = `${header}<p>public changed</p>\n<good><p>secret</p></good>\n`
    mocks.story.body_revision = '8'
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
  const markdown = '---\ntitle: new-story # suppress: E24 E28\n---\n\n<good>\nPRIVATE_TEXT\n'
  const error = { statusCode: 400, message: expect.stringContaining('good') }

  await expect(create_story(7, markdown)).rejects.toMatchObject(error)
  await expect(update_story(1, markdown, 9)).rejects.toMatchObject(error)

  expect(mocks.execute.mock.calls.some(([sql]) => /^(?:INSERT INTO|UPDATE) content_stories\b/.test(sql))).toBe(false)
  expect(mocks.commit).not.toHaveBeenCalled()
  expect(mocks.rollback).toHaveBeenCalledTimes(2)
})

it.each([
  ['<p><link-card src="content://NEW-STORY#top">本档案</link-card></p>', '不允许自我引用'],
  ['<p><link-card src="example.test" /></p>', '<link-card> 的 src 仅支持 https://、att://、content://、页内锚点（#…）'],
])('rejects publishing %s on creation and update', async (body, message) => {
  const source = `---\ntitle: new-story\n---\n${body}`
  const error = { statusCode: 400, message }

  await expect(create_story(7, source)).rejects.toMatchObject(error)
  await expect(update_story(1, source, 9)).rejects.toMatchObject(error)
  expect(mocks.execute.mock.calls.some(([sql]) => /^(?:INSERT INTO|UPDATE) content_stories\b/.test(sql))).toBe(false)
  expect(mocks.commit).not.toHaveBeenCalled()
})

describe('story publication', () => {
  beforeEach(() => {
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
  })

  it.each([
    [undefined, 'day', []],
    ['2026/10/14', 'day', ['2026-10-14']],
    ['2026/10', 'month', ['2026-10-01']],
  ] as const)('persists event dates and the public body revision on creation and update (time=%s)', async (time, precision, dates) => {
    const markdown = ['---', 'title: story', ... (time ? [`time: ${time}`] : []), '---', '<p>正文 <good>仅作者正文</good></p>'].join('\n')
    if (! time)
      mocks.story.markdown = markdown
    mocks.story.body_revision = '9007199254740993'
    expect(await create_story(7, markdown)).toBe(2)
    await update_story(1, markdown, 9)
    const inserted = mocks.execute.mock.calls.find(([sql]) => sql.startsWith('INSERT INTO content_stories'))!
    const updated = mocks.execute.mock.calls.find(([sql]) => sql.startsWith('UPDATE content_stories'))!
    expect(inserted[0]).not.toContain('cover_label')
    expect(updated[0]).not.toContain('cover_label')
    expect(inserted[1].slice(4, 6)).toEqual([precision, JSON.stringify(dates)])
    expect(updated[1].slice(5, 7)).toEqual([precision, JSON.stringify(dates)])
    expect(inserted[1].slice(7, 9)).toEqual(['1', serializePublicContentHtmlBody(markdown, '1')])
    expect(updated[1][8]).toBe(serializePublicContentHtmlBody(markdown, time ? '9007199254740994' : '9007199254740993'))
  })

  it('persists replayed source and its public projection using LF on creation and update', async () => {
    const submitted = '---\r\ntitle: story\r\n---\r\n\r\n<p>引用重放前</p>\r\n\r\n'
    const published = `${header}\n<pre><code>\n  第一行 \t\n\n  &#13;第二行\n</code></pre>\n\n<good><p>仅作者正文</p></good>\n\n`
    const replay = {
      markdown: published.replaceAll('\n', '\r\n').replace('第一行 \t\r\n', '第一行 \t\r'),
      namespace_revision: 3,
      title_revision: 4,
      base_namespace_revision: 3,
      base_title_revision: 4,
      baseline_unavailable: { namespace: false, title: false },
      changes: [],
      diagnostics: [],
    }
    vi.mocked(replay_locked_references).mockResolvedValueOnce(replay).mockResolvedValueOnce(replay)

    expect(await create_story(7, submitted)).toBe(2)
    await expect(update_story(1, submitted, 9)).resolves.toMatchObject({ markdown: published, revision: 10 })

    expect(vi.mocked(replay_locked_references).mock.calls.map(([, , markdown]) => markdown)).toEqual([submitted, submitted])
    const inserted = mocks.execute.mock.calls.find(([sql]) => sql.startsWith('INSERT INTO content_stories'))!
    const updated = mocks.execute.mock.calls.find(([sql]) => sql.startsWith('UPDATE content_stories'))!
    expect(inserted[1].slice(6, 9)).toEqual([published, '1', serializePublicContentHtmlBody(published, '1')])
    expect(updated[1].slice(7, 9)).toEqual([published, serializePublicContentHtmlBody(published, '8')])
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
    const markdown = `---\ntitle: story\ncover: att://${path}\n---\n<p>正文</p>`

    await expect(update_story(1, markdown, 9)).rejects.toMatchObject({ statusCode: 400, message: private_cover_error_message })
    expect(mocks.execute.mock.calls.some(([sql]) => sql.startsWith('UPDATE content_stories'))).toBe(false)
    expect(mocks.commit).not.toHaveBeenCalled()
    expect(mocks.rollback).toHaveBeenCalledOnce()
  })

  it.each([
    { link: 'att://docs.good/cover.png', version: 'redacted' },
    { link: 'https://example.com/cover.png', version: null },
  ])('publishes a readable cover ($link)', async ({ link, version }) => {
    const markdown = `---\ntitle: story\ncover: ${link}\n---\n<p>正文</p>`

    await expect(update_story(1, markdown, 9)).resolves.toMatchObject({ revision: 10 })
    const updated = mocks.execute.mock.calls.find(([sql]) => sql.startsWith('UPDATE content_stories'))!
    expect(updated[1][4]).toBe(version)
    expect(mocks.commit).toHaveBeenCalledOnce()
  })
})
