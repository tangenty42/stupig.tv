import type { AuthUser } from '@server/types/auth'
import { projectAuthoredContentHtml } from '@shared/content-html-view'
import { parseArchive } from '@stupig/stml'
import { beforeEach, expect, it, vi } from 'vitest'
import { editor_reference_targets, reference_editor_input } from './reference-editor.service'
import { entryReferenceKey } from './targets.repository'

const execute = vi.hoisted(() => vi.fn())
vi.mock('@server/lib/db', () => ({ db: { execute } }))
vi.mock('@server/services/content-attachments.service', () => ({ attachment_object_url: vi.fn() }))
beforeEach(() => execute.mockReset().mockResolvedValue([[]]))

const storyEditor = { is_admin: false, permissions: [{ field: 'story_access', level: 'full' }] } as AuthUser
const policyEditor = { ... storyEditor, permissions: [{ field: 'policy_access', level: 'full' }] } satisfies AuthUser
const entryId = '9007199254740993'
const versions = { scheme: 'legal', search: true, name: '', entryId } as const
const request = { scope: null, kind: 'legal', ids: [], names: [versions] } as const

it('lists every effective edition of one policy by exact ID, including older titles', async () => {
  const rows = Array.from({ length: 32 }, (_, i) => ({
    position: 0, kind: 'legal', id: entryId, policy_key: 'privacy', name: i === 0 ? '新版标题' : '旧版标题', version: 32 - i,
    is_current: i === 1 ? 1 : 0,
  }))
  execute.mockResolvedValueOnce([rows])
  const result = await editor_reference_targets(policyEditor, reference_editor_input.parse(request))
  expect(execute).toHaveBeenCalledWith(expect.stringContaining('e.kind=\'legal\''), [entryId])
  const sql = execute.mock.calls[0]![0]
  expect(sql).toContain('e.id=CAST(? AS UNSIGNED)')
  expect(sql).toContain('v.version IS NOT NULL AND v.cancelled_at IS NULL AND v.effective_at<=UTC_TIMESTAMP(6)')
  expect(sql).toContain('ORDER BY cv.effective_at DESC,cv.version DESC LIMIT 1) is_current')
  expect(sql).toMatch(/ORDER BY v\.version DESC$/u)
  expect(sql).not.toContain('ordering<=30')
  expect(result.names[0]).toHaveLength(32)
  expect(result.names[0]?.[0]).toMatchObject({ id: entryId, name: '新版标题', key: 'privacy', version: 32, current: false, url: '/legal/privacy/32' })
  expect(result.names[0]?.filter(target => target.current).map(target => target.version)).toEqual([31])
  expect(result.names[0]?.at(- 1)).toMatchObject({ id: entryId, name: '旧版标题', version: 1, url: '/legal/privacy/1' })
})

it('retains the latest selector and supplies the current edition for policy card previews', async () => {
  const query = { scope: null, kind: 'legal', ids: [{ scheme: 'legal', id: entryId, latest: true }], names: [] }
  execute.mockResolvedValueOnce([[{
    id: entryId, kind: 'legal', key: 'terms', requested_version: null, version: 4, title: '用户协议', is_current: 1, effective_at: new Date(),
  }]])
  const { ids } = await editor_reference_targets(policyEditor, reference_editor_input.parse(query))
  expect(ids).toMatchObject([{ id: entryId, latest: true, name: '用户协议', url: '/legal/terms/latest', policy: { current: true, version: 4 } }])
  expect(ids[0]?.version).toBeUndefined()
  expect(reference_editor_input.safeParse({ ... query, ids: [{ ... query.ids[0], version: 2 }] }).success).toBe(false)
})

it('only accepts unversioned story IDs', () => {
  const ref = { scheme: 'story', id: entryId }
  const check = (id: object) => reference_editor_input.safeParse({ ... request, kind: 'story', ids: [id], names: [] }).success
  expect(check(ref)).toBe(true)
  expect(check({ ... ref, latest: true })).toBe(false)
  expect(check({ ... ref, version: 3 })).toBe(false)
})

it.each(['story', 'legal'] as const)('only queries %s entries and attachments and preserves positions in a mixed batch', async (kind) => {
  const other = kind === 'story' ? 'legal' : 'story'
  const ids = [{ scheme: other, id: entryId }, { scheme: kind, id: entryId }]
  const names = [{ scheme: other, name: '其他' }, { scheme: kind, name: kind === 'legal' ? 'terms' : '标题' }, { scheme: other, name: '', search: true }, { scheme: 'att', name: '图', search: true }]
  const input = reference_editor_input.parse({ ... request, kind, ids, names })
  execute.mockResolvedValueOnce([[{ id: entryId, kind, title: '标题', requested_version: null }]])
    .mockResolvedValueOnce([[
      { position: 1, kind, id: entryId, name: '标题', version: null },
      { position: 3, kind: 'att', id: '21', name: '图.png', version: null },
    ]])
  const result = await editor_reference_targets(kind === 'story' ? storyEditor : policyEditor, input)
  expect(JSON.parse(execute.mock.calls[0]![1][0])).toEqual([{ ... ids[1], suffix: '' }])
  expect(JSON.parse(execute.mock.calls[1]![1][0])).toEqual([{ ... names[1], index: 1 }, { ... names[3], index: 3 }])
  expect(result.ids).toMatchObject([null, { scheme: kind, id: entryId }])
  expect(result.names).toMatchObject([[], [{ scheme: kind, id: entryId }], [], [{ scheme: 'att', id: '21' }]])
  if (kind === 'story') {
    expect(result.ids[1]?.url).toBe(`/story/${entryId}`)
    expect(result.names[1]?.[0]?.url).toBe(`/story/${entryId}`)
  }
})

it('does not look up policy IDs or editions in a story editor', async () => {
  const input = reference_editor_input.parse({ ... request, kind: 'story', ids: [{ scheme: 'legal', id: entryId, latest: true }] })
  await expect(editor_reference_targets(storyEditor, input)).resolves.toEqual({ ids: [null], names: [[]] })
  expect(execute).not.toHaveBeenCalled()
})

it('matches exact policy keys across titles and keeps latest distinct from numbered editions and fuzzy results', async () => {
  const names = [
    { scheme: 'legal', name: '新版', search: true },
    { scheme: 'legal', name: 'privacy', latest: true },
    { scheme: 'legal', name: 'privacy', version: 2 },
    { scheme: 'legal', name: '新版标题', latest: true },
  ]
  const input = reference_editor_input.parse({ ... request, names })
  const row = { kind: 'legal', id: entryId, policy_key: 'privacy', name: '新版标题' }
  execute.mockResolvedValueOnce([[
    { ... row, position: 0, version: 4 },
    { ... row, position: 1, version: null },
    { ... row, position: 2, name: '旧版标题', version: 2 },
  ]])
  const edition = { kind: 'legal', id: entryId, key: 'privacy', policy_kind: 'notice', effective_at: new Date() }
  execute.mockResolvedValueOnce([[
    { ... edition, title: '旧版标题', version: 2, requested_version: 2, is_current: 0, description: '旧版内容' },
    { ... edition, title: '新版标题', version: 4, requested_version: null, is_current: 1, description: '当前内容' },
  ]])
  const result = await editor_reference_targets(policyEditor, input)
  const [sql, params] = execute.mock.calls[0]!
  expect(JSON.parse(params[0])).toEqual(names.map((item, index) => ({ ... item, index })))
  expect(sql).toContain('LOCATE(r.name,v.title_lookup)')
  expect(sql).toContain('LOCATE(r.name,CONVERT(e.`key` USING utf8mb4)')
  expect(sql).toContain('CAST(r.name AS BINARY)=e.`key`')
  expect(sql).toContain('e.kind=\'story\' AND r.name=v.title_lookup')
  expect(sql).toContain('v.version=r.wanted OR (r.wanted IS NULL AND v.id=')
  expect(sql).toContain('IF(e.kind=\'legal\' AND r.fuzzy=1,v.version,r.wanted)')
  expect(sql).toContain('ordering<=30')
  expect(result.names).toMatchObject([
    [{ id: entryId, name: '新版标题', version: 4, url: '/legal/privacy/4' }],
    [{ id: entryId, name: '新版标题', key: 'privacy', latest: true, url: '/legal/privacy/latest', description: '当前内容', policy: { current: true, version: 4 } }],
    [{ id: entryId, name: '旧版标题', key: 'privacy', version: 2, url: '/legal/privacy/2', description: '旧版内容', policy: { current: false, version: 2 } }],
    [],
  ])
  expect(result.names[1]?.[0]?.version).toBeUndefined()
  expect(result.names[2]?.[0]?.latest).toBeUndefined()

  const source = `---\ntitle: Test\n---\n<content-card src="legal-id://${entryId}/latest" /><content-card src="legal-id://${entryId}/2" />`
  const entryTargets = new Map(result.names.slice(1, 3).flat().map(target => [entryReferenceKey(target), {
    id: target.id, key: target.key ?? null, title: target.name, description: target.description, policy: target.policy,
  }]))
  const preview = projectAuthoredContentHtml(parseArchive(source, { kind: 'legal' }), source, { entryTargets, canReadPrivate: false })
  expect(preview?.nodes).toMatchObject([
    { resource: { status: 'ready', url: '/legal/privacy/latest', legal: { version: 4 } } },
    { resource: { status: 'ready', url: '/legal/privacy/2', legal: { version: 2 } } },
  ])
})

it.each([
  ['story', ''],
  ['legal', 'current/'],
  ['legal', 'v4/'],
] as const)('uses the exact NFC lowercase attachment key in %s %s without narrowing a fuzzy search', async (kind, prefix) => {
  const names = [
    { scheme: 'att', name: `${prefix}resume.pdf` },
    { scheme: 'att', name: `${prefix}RE\u0301SUME\u0301.PDF` },
    { scheme: 'att', name: 'resume', search: true },
  ]
  const row = { kind: 'att', id: '42', name: `${prefix}résumé.pdf`, version: null, object_key: 'file', mime_type: 'application/pdf' }
  execute.mockResolvedValueOnce([[{ kind }]]).mockResolvedValueOnce([[0, 1, 2].map(position => ({ ... row, position }))])
  const input = reference_editor_input.parse({ scope: '7', ids: [], kind, names })
  const result = await editor_reference_targets(kind === 'story' ? storyEditor : policyEditor, input)
  expect(result.names).toMatchObject([[], [{ id: '42', name: row.name }], [{ id: '42', name: row.name }]])
})

it('never infers an image from a folder name when looking up either its ID or its path', async () => {
  const folder = { id: '2', file_name: '目录.png', is_folder: 1, mime_type: null, object_key: null }
  execute.mockResolvedValueOnce([[{ kind: 'story' }]]).mockResolvedValueOnce([[folder]])
    .mockResolvedValueOnce([[{ ... folder, kind: 'att', name: folder.file_name, folder: 1, position: 0, version: null }]])
  const input = reference_editor_input.parse({ scope: '7', kind: 'story',
    ids: [{ scheme: 'att', id: folder.id }], names: [{ scheme: 'att', name: folder.file_name }] })
  const result = await editor_reference_targets(storyEditor, input)
  const expected = { id: folder.id, name: folder.file_name, folder: true, image: false }
  expect(result).toMatchObject({ ids: [expected], names: [[expected]] })
})

it('marks original-only attachments identically by ID and name without exposing storage keys', async () => {
  const files = [
    { id: '2', file_name: 'only.png', object_key: 'original', original_key: 'original' },
    { id: '3', file_name: 'pair.png', object_key: 'webp', original_key: 'original', display_key: 'webp', fallback_key: 'jpeg' },
    { id: '4', file_name: 'fallback.png', object_key: 'webp', original_key: 'original', display_key: 'webp', fallback_key: 'original' },
  ].map(file => ({ ... file, mime_type: 'image/png' }))
  const ids = files.map(({ id }) => ({ scheme: 'att', id }))
  const names = files.map(({ file_name }) => ({ scheme: 'att', name: file_name }))
  execute.mockResolvedValueOnce([[{ kind: 'story' }]]).mockResolvedValueOnce([files])
    .mockResolvedValueOnce([files.map((file, position) => ({ ... file, position, kind: 'att', name: file.file_name, version: null, image: 1 }))])
  const result = await editor_reference_targets(storyEditor, reference_editor_input.parse({ scope: '7', kind: 'story', ids, names }))
  for (const targets of [result.ids, result.names.flat()]) {
    expect(targets.map(file => file?.originalOnly)).toEqual([true, undefined, true])
    for (const file of targets)
      expect(Object.keys(file!).filter(key => key.endsWith('_key'))).toEqual([])
  }
})

it('only accepts latest for exact policy key lookups without a version number', () => {
  const term = { scheme: 'legal', name: 'terms', latest: true }
  for (const item of [{ ... term, scheme: 'story' }, { ... term, scheme: 'att' }, { ... term, version: 1 }, { ... term, search: true }, { ... versions, latest: true }])
    expect(reference_editor_input.safeParse({ ... request, names: [item] }).success).toBe(false)
})

it('requires a single legal entry ID for edition lists', () => {
  for (const names of [[versions, versions], [{ ... versions, entryId: '01' }], [{ ... versions, scheme: 'story' }],
    [{ ... versions, search: false }], [{ ... versions, version: 3 }], [{ ... versions, name: '标题' }]]) {
    expect(reference_editor_input.safeParse({ ... request, names }).success).toBe(false)
  }
})

it('checks editor access and workspace kind before listing editions', async () => {
  const input = reference_editor_input.parse(request)
  await expect(editor_reference_targets(storyEditor, input)).rejects.toMatchObject({ statusCode: 403 })
  expect(execute).not.toHaveBeenCalled()
  execute.mockResolvedValueOnce([[{ kind: 'story' }]])
  await expect(editor_reference_targets(policyEditor, { ... input, scope: '42' })).rejects.toMatchObject({ statusCode: 404 })
  expect(execute).toHaveBeenCalledOnce()
})
