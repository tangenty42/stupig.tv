import type { Connection, RowDataPacket } from 'mysql2/promise'
import { parseArchive } from '@stupig/stml'
import { expect, it, vi } from 'vitest'
import { replace_id_reference_index } from '../id-reference.repository'
import { read_id_references, resolve_entry_references, validate_id_references } from './targets.repository'

it.each(['public', 'managed'] as const)('projects %s policy card metadata for the pinned edition', async (access) => {
  const effective = new Date('2026-12-01T00:00:00Z')
  const execute = vi.fn().mockResolvedValue([[{
    kind: 'legal', id: '7', requested_version: 2, version: 2, effective_at: effective,
    policy_kind: 'sharing', editing: 1, is_current: 0,
  }]])
  const entries = await resolve_entry_references({ execute } as unknown as Connection, [{ scheme: 'legal', id: '7', version: 2, suffix: '' }], access)
  expect(entries.get('legal/7/2')?.policy).toEqual({
    version: 2, current: false, effective_at: effective.toISOString(),
    ... (access === 'managed' ? { kind: 'sharing', editing: true } : {}),
  })
  expect(execute.mock.calls[0]![0].includes('draft_slot')).toBe(access === 'managed')
})

it('indexes explicit latest links without pinning the currently resolved edition', async () => {
  const source = '---\ntitle: 协议\n---\n<content-card src="legal-id://7/latest" /><link-card src="legal-id://7/2">旧版</link-card>'
  const document = parseArchive(source, { kind: 'legal' })
  const row = { kind: 'legal', id: '7', key: 'terms', effective_at: new Date() }
  const execute = vi.fn().mockResolvedValue([[
    { ... row, requested_version: null, version: 4, version_id: '40', is_current: 1 },
    { ... row, requested_version: 2, version: 2, version_id: '20', is_current: 0 },
  ]])
  const c = { execute } as unknown as Connection
  const index = await validate_id_references(c, '1', source, document, { kind: 'legal', phase: 'publish', inventory: [], privateRead: false })
  expect(index.entries.get('legal/7/')?.policy).toMatchObject({ current: true, version: 4 })
  expect(index.signedTargets).toEqual([['7', null], ['7', '20']])
  await replace_id_reference_index(c, '100', index)
  const params = execute.mock.calls.at(- 1)![1]
  expect(params.slice(4, 7)).toEqual(['legal-id://7/latest', '7', null])
  expect(params.slice(15, 18)).toEqual(['legal-id://7/2', '7', '20'])
})

it('indexes only explicit policy editions or latest and still rejects an omitted edition at publication', async () => {
  const c = { execute: vi.fn().mockResolvedValue([[{ kind: 'legal', id: '7', requested_version: null }]]) } as unknown as Connection
  const check = (address: string, publish = false) => {
    const source = `---\ntitle: 测试\n---\n<link-card src="${address}">协议</link-card>`
    return validate_id_references(c, '1', source, parseArchive(source, { kind: 'legal' }), publish
      ? { kind: 'legal', phase: 'publish', privateRead: false, inventory: [] }
      : { kind: 'legal', phase: 'draft', privateRead: false })
  }
  expect((await check('legal-id://7')).references).toHaveLength(0)
  await expect(check('legal-id://7', true)).rejects.toThrow(/^LE06/u)
  expect(c.execute).not.toHaveBeenCalled()
  expect((await check('legal-id://7/latest')).references).toHaveLength(1)
})

it.each([
  ['story', 'legal-id://7'],
  ['story', 'legal-id://7/latest#section'],
  ['story', 'legal-id://7/2'],
  ['story', 'legal://terms/2'],
  ['legal', 'story-id://7?read=1'],
  ['legal', 'story://标题'],
] as const)('omits cross-kind references from %s drafts and rejects %s at its publication address', async (kind, address) => {
  const c = { execute: vi.fn() } as unknown as Connection
  for (const tag of ['link-card', 'content-card']) {
    const source = `---\r\ntitle: 测试\r\n---\r\n<p><${tag} src="${address}">目标</${tag}></p>`
    const document = parseArchive(source, { kind })
    const error = { message: expect.stringMatching(/^E41/u), public_data: { code: 'STML_DIAGNOSTIC', details: { from: source.indexOf(address) } } }
    await expect(validate_id_references(c, '1', source, document, { kind, phase: 'draft', privateRead: false })).resolves.toMatchObject({ references: [] })
    await expect(validate_id_references(c, '1', source, document, kind === 'legal'
      ? { kind, phase: 'publish', inventory: [], privateRead: false }
      : { kind, phase: 'publish', privateRead: false })).rejects.toMatchObject(error)
  }
  expect(c.execute).not.toHaveBeenCalled()
})

it.each([
  ['story', 'att-id://2', 'file-card'],
  ['legal', 'att-id://2', 'file-card'],
  ['story', 'story-id://2', 'content-card'],
  ['legal', 'legal-id://2/latest', 'content-card'],
  ['legal', 'legal-id://2/1', 'link-card'],
] as const)('skips only the queried occurrence in %s drafts and rejects it at publication for %s', (kind, base, tag) => {
  const invalid = `${base}?download=1#part`
  const valid = `${base}#part?still-fragment`
  const source = `---\ntitle: 测试\n---\n<${tag} src="${invalid}" /><${tag} src="${valid}" />`
  for (const historicalReferences of [false, true]) {
    const document = parseArchive(source, { kind, lintFormatting: false, historicalReferences })
    expect(read_id_references(source, document, kind, 'draft').map(item => item.occurrence.destination)).toEqual([valid])
    expect(() => read_id_references(source, document, kind, 'publish')).toThrow(expect.objectContaining({
      statusCode: 400, message: expect.stringMatching(/^E42.*查询参数/u),
      public_data: { code: 'STML_DIAGNOSTIC', details: { from: source.indexOf(invalid) } },
    }))
  }
  const historical = parseArchive(source, { kind, historicalReferences: true })
  expect(read_id_references(source, historical, kind, 'restore').map(item => item.occurrence.destination)).toEqual([invalid, valid])
})

it('rejects a queried cover without losing the valid occurrence of the same file', () => {
  const source = '---\ntitle: 测试\ncover: "att-id://3?role=original"\n---\n<image-card src="att-id://3" />'
  const document = parseArchive(source)
  expect(read_id_references(source, document, 'story', 'draft').map(item => item.occurrence.context)).toEqual(['media'])
  expect(() => read_id_references(source, document, 'story')).toThrow(/^E42.*查询参数/u)
})

it('only allows a historic cross-kind link when verifying the published bindings for restoration', () => {
  const source = '---\ntitle: 测试\n---\n<link-card src="legal-id://7/2">协议</link-card>'
  const document = parseArchive(source, { historicalReferences: true })
  expect(read_id_references(source, document, 'story', 'restore')).toMatchObject([{ ref: { scheme: 'legal', id: '7', version: 2 } }])
  expect(read_id_references(source, document, 'story', 'draft')).toEqual([])
  expect(() => read_id_references(source, document, 'story', 'publish')).toThrow(/^E41/u)
  const broken = source.replace('legal-id://7/2', 'legal-id://oops')
  expect(() => read_id_references(broken, parseArchive(broken, { historicalReferences: true }), 'story', 'restore')).toThrow(/^E45/u)
})

it.each(['legal', 'story'] as const)('keeps blank src diagnostics without failing %s draft saves', async (kind) => {
  const c = { execute: vi.fn() } as unknown as Connection
  const source = '---\ntitle: 测试\n---\n<p><image-card src="" /></p>\n\n<file-card src="  " />'
  const document = parseArchive(source, { kind })
  expect(document.diagnostics.some(issue => issue.code === 'E41')).toBe(true)
  const draft = { kind, phase: 'draft', privateRead: false } as const
  const index = await validate_id_references(c, '1', source, document, draft)
  expect(index.references).toHaveLength(0)
  expect(c.execute).not.toHaveBeenCalled()
  const invalid = source.replace('src=""', 'src="att-id://oops"')
  await expect(validate_id_references(c, '1', invalid, parseArchive(invalid, { kind }), draft)).resolves.toMatchObject({ references: [] })
  expect(c.execute).not.toHaveBeenCalled()
  await expect(validate_id_references(c, '1', source, document, kind === 'legal'
    ? { kind, phase: 'publish', inventory: [], privateRead: false }
    : { kind, phase: 'publish', privateRead: false })).rejects.toThrow(/^E45/)
})

it('omits only the protected cover from a draft using the same file in the body', async () => {
  const source = '---\ntitle: 记录\ncover: att-id://7\n---\n<image-card src="att-id://7" />'
  const file = { id: '7', is_folder: 0, is_private: 0, file_name: 'photo.png', mime_type: 'image/png', object_key: 'webp',
    original_key: 'sensitive', display_key: 'webp', fallback_key: 'sensitive' }
  const c = { execute: vi.fn().mockResolvedValue([[file]]) } as unknown as Connection
  const result = await validate_id_references(c, '1', source, parseArchive(source), { kind: 'story', phase: 'draft', privateRead: true })
  expect(result.references).toHaveLength(1)
  expect(c.execute).toHaveBeenCalledWith(expect.stringContaining('a.fallback_key'), expect.any(Array))
})

it.each([['att-id://oops', 'E45'], ['story-id://8', 'E45'], ['att-id://42', 'E46']])('reports a rejected cover at %s inside YAML quotes', async (address, code) => {
  const source = `---\r\ntitle: 测试\r\ncover: "${address}"\r\n---\r\n<p>正文</p>`
  const c = { execute: vi.fn().mockResolvedValue([[]]) } as unknown as Connection
  await expect(validate_id_references(c, '1', source, parseArchive(source), { kind: 'story', phase: 'draft', privateRead: false })).resolves.toMatchObject({ references: [] })
  await expect(validate_id_references(c, '1', source, parseArchive(source), { kind: 'story', phase: 'publish', privateRead: false })).rejects.toMatchObject({
    message: expect.stringContaining(code),
    public_data: { code: 'STML_DIAGNOSTIC', details: { from: source.indexOf(address) } },
  })
})

it.each(['/latest', '/latest?view=all', '/2', '/2#intro', '/latest?view=all#intro'])('rejects versioned story IDs before lookup, including suffix "%s"', async (suffix) => {
  const source = `---\ntitle: 测试\n---\n<link-card src="story-id://123${suffix}">档案</link-card>`
  const c = { execute: vi.fn() } as unknown as Connection
  await expect(validate_id_references(c, '1', source, parseArchive(source), { kind: 'story', phase: 'draft', privateRead: false })).resolves.toMatchObject({ references: [] })
  await expect(validate_id_references(c, '1', source, parseArchive(source), { kind: 'story', phase: 'publish', privateRead: false })).rejects.toMatchObject({
    message: expect.stringMatching(/^E45/u),
    public_data: { code: 'STML_DIAGNOSTIC', details: { from: source.indexOf('story-id://') } },
  })
  expect(c.execute).not.toHaveBeenCalled()
})

it.each(['', '#intro', '#intro?view=all'])('rejects only the exact story identity at publication, including adjacent large IDs with suffix "%s"', async (suffix) => {
  const id = '9007199254740993'
  const source = `---\ntitle: 测试\n---\n<link-card src="story-id://${id}${suffix}"></link-card>`
  const c = { execute: vi.fn().mockResolvedValue([[{ id, kind: 'story', title: '改名' }]]) } as unknown as Connection
  const check = (scope: string, phase: 'draft' | 'publish') => validate_id_references(c, scope, source, parseArchive(source), { kind: 'story', phase, privateRead: false })
  await expect(check(id, 'publish')).rejects.toThrow(/^SE16：不允许自我引用$/)
  expect((await check(id, 'draft')).references).toHaveLength(0)
  expect(c.execute).not.toHaveBeenCalled()
  expect((await check('9007199254740992', 'draft')).references).toHaveLength(1)
  expect((await check('9007199254740992', 'publish')).references).toHaveLength(1)
})

it('preserves valid story draft occurrences and their source ranges when other references fail', async () => {
  const source = [
    '---', 'title: 测试', 'cover: "att-id://4"', '---',
    '<image-card src="att-id://2" />',
    '<image-card src="att-id://3" />',
    '<file-card src="att-id://3" />',
    '<file-card src="att-id://4" />',
    '<file-card src="att-id://5" />',
    '<file-card src="att-id://6" />',
    '<image-card src="att-id://7" />',
    '<file-card src="att-id://7" />',
    '<file-card src="att://文件" />',
    '<file-card src="att-id://" />',
    '<content-card src="legal-id://8/2" />',
    '<link-card src="story-id://1">自己</link-card>',
    '<link-card src="story-id://9/latest">档案</link-card>',
    '<link-card src="story-id://10">不存在</link-card>',
    '<good><link-card src="story-id://9#intro">正文</link-card></good>',
  ].join('\r\n')
  const execute = vi.fn()
    .mockResolvedValueOnce([[{ id: '9', kind: 'story' }]])
    .mockResolvedValueOnce([[
      { id: '2', file_name: '图片.png', object_key: 'image' },
      { id: '3', file_name: '文件.pdf', object_key: 'file' },
      { id: '4', file_name: '私密.png', object_key: 'private', is_private: 1 },
      { id: '5', file_name: '上传中.png', object_key: null },
      { id: '7', file_name: '目录', is_folder: 1 },
    ]])
  const c = { execute } as unknown as Connection
  const index = await validate_id_references(c, '1', source, parseArchive(source, { lintFormatting: false }), {
    kind: 'story', phase: 'draft', privateRead: false,
  })
  expect(execute).toHaveBeenCalledTimes(2)
  expect(index.references.map(({ occurrence }) => source.slice(occurrence.from, occurrence.to)))
    .toEqual(['att-id://2', 'att-id://3', 'att-id://7', 'story-id://9#intro'])
  await replace_id_reference_index(c, '100', index)
  const values = execute.mock.calls.at(- 1)![1]
  expect(values).toHaveLength(44)
  expect(values.slice(26, 33)).toEqual(['att-id://7', null, null, '7', '目录', 'directory', false])
  expect(values.slice(37)).toEqual(['story-id://9#intro', '9', null, null, null, 'link', true])
})

it('accepts authorised private attachments in a story draft body but never as cover', async () => {
  const source = '---\ntitle: 测试\ncover: att-id://2\n---\n<image-card src="att-id://2" /><link-card src="att-id://3">目录</link-card>'
  const execute = vi.fn().mockResolvedValue([[
    { id: '2', file_name: '私密.png', object_key: 'image', is_private: 1 },
    { id: '3', file_name: '目录', is_folder: 1 },
  ]])
  const index = await validate_id_references({ execute } as unknown as Connection, '1', source, parseArchive(source), {
    kind: 'story', phase: 'draft', privateRead: true,
  })
  expect(index.references.map(({ occurrence }) => occurrence.context)).toEqual(['media', 'link'])
})

it('indexes available policy editions independently and retains the dynamic latest binding', async () => {
  const source = ['7/2', '7/3', '7/latest', '7/', '7', '8/latest'].map(id => `<content-card src="legal-id://${id}" />`).join('\n')
  const execute = vi.fn().mockResolvedValue([[
    { kind: 'legal', id: '7', requested_version: 2, version_id: '20' },
    { kind: 'legal', id: '7', requested_version: null, version_id: '40' },
  ]])
  const c = { execute } as unknown as Connection
  const document = parseArchive(source, { kind: 'legal' })
  const index = await validate_id_references(c, '1', source, document, { kind: 'legal', phase: 'draft', privateRead: false })
  await replace_id_reference_index(c, '100', index)
  const values = execute.mock.calls.at(- 1)![1]
  expect(values).toHaveLength(22)
  expect(values.slice(4, 7)).toEqual(['legal-id://7/2', '7', '20'])
  expect(values.slice(15, 18)).toEqual(['legal-id://7/latest', '7', null])
})

it.each([
  ['cover: "att-id://4', '<image-card src="att-id://2" />'],
  ['cover: att-id://4\ncover: att-id://2', ''],
  ['title: 标题', '<image-card src="att-id://2" src="att-id://4" />'],
  ['title: 标题', '<image-card src="att-id://2" /><file-card src="att-id://4'],
  ['title: 标题', '<image-card src="story-id://4" /><iframe-card src="att-id://4" /><file-card src="att-id://2" />'],
])('does not index addresses recovered from broken attributes or YAML in %s %s', (header, body) => {
  const source = `---\n${header}\n---\n${body}`
  const references = read_id_references(source, parseArchive(source, { lintFormatting: false }), 'story', 'draft')
  expect(references.map(({ ref }) => ref.id)).toEqual(['2'])
})

it('checks the UTF-8 byte limit of each indexed address independently', () => {
  const address = `story-id://2#${'图'.repeat(21_840)}ab`
  expect(Buffer.byteLength(address)).toBe(65_535)
  const source = `<link-card src="${address}z">过长</link-card><link-card src="${address}">刚好</link-card>`
  const document = parseArchive(source, { lintFormatting: false })
  expect(read_id_references(source, document, 'story', 'draft').map(({ occurrence }) => occurrence.destination)).toEqual([address])
  expect(() => read_id_references(source, document, 'story', 'publish')).toThrow(/^E45.*请缩短 # 锚点/u)
})

it('propagates a failed lookup even alongside a broken draft reference', async () => {
  const source = '<file-card src="att-id://" /><file-card src="att-id://2" />'
  const error = new Error('lookup failed')
  const c = { execute: vi.fn().mockRejectedValue(error) } as unknown as Connection
  await expect(validate_id_references(c, '1', source, parseArchive(source), { kind: 'story', phase: 'draft', privateRead: true })).rejects.toBe(error)
})

it.each(['publish', 'restore'] as const)('still rejects unavailable entries during strict %s validation', async (phase) => {
  const source = '<content-card src="story-id://9" />'
  const c = { execute: vi.fn().mockResolvedValue([[]]) } as unknown as Connection
  await expect(validate_id_references(c, '1', source, parseArchive(source), { kind: 'story', phase, privateRead: false })).rejects.toThrow(/^E47/u)
})

it('signs only descendants of the bound folder even when successive trees have the same paths', async () => {
  const folder = { id: '42', parent_id: '1', is_folder: 1, file_name: '目录' }
  const child = { id: '43', parent_id: '42', is_folder: 0, file_name: '目录/a', object_key: 'old', version: 'etag', storage_provider: 'aliyun', storage_bucket: 'private', oss_version_id: 'v1', file_size: 4 }
  const c = { execute: vi.fn().mockResolvedValue([[folder]]) } as unknown as Connection
  const source = `---\ntitle: 条款\n---\n<file-card src="att-id://42" />`
  const check = async (items: object[]) => (await validate_id_references(c, '1', source, parseArchive(source, { kind: 'legal' }), {
    kind: 'legal', phase: 'publish', privateRead: false, inventory: items as RowDataPacket[],
  })).signedTargets
  await expect(check([folder, { ... child, oss_version_id: null }])).rejects.toMatchObject({
    message: 'LE15：引用目录含有尚未就绪的附件',
    public_data: { code: 'STML_DIAGNOSTIC', details: { from: source.indexOf('att-id://') } },
  })
  const baseline = await check([folder, child])
  expect(JSON.stringify(baseline)).toContain('old')
  expect(await check([folder, child, { ... folder, id: '44' }, { ... child, id: '45', parent_id: '44', object_key: 'new' }])).toEqual(baseline)
})

it('signs the transformed image and its fallback without any byte digest', async () => {
  const display = { key: 'content/att/d.webp', size: 9, version_id: 'v1', etag: 'etag' }
  const fallback = { ... display, key: 'content/att/f.jpg', version_id: 'jpeg' }
  const file = {
    id: '64', file_name: 'a.png', object_key: display.key, display_key: display.key, fallback_key: fallback.key,
    mime_type: 'image/webp', storage_provider: 'aliyun', storage_bucket: 'private', version: display.etag,
    oss_version_id: display.version_id, file_size: display.size, image_metadata: { display, fallback },
  }
  const source = '<image-card src="att-id://64" />'
  const c = { execute: vi.fn().mockResolvedValue([[file]]) } as unknown as Connection
  const check = async (changes: object) => (await validate_id_references(c, '1', source, parseArchive(source, { kind: 'legal' }), {
    kind: 'legal', phase: 'publish', privateRead: false, inventory: [{ ... file, ... changes }] as RowDataPacket[],
  })).signedTargets
  const baseline = await check({})
  expect(JSON.stringify(baseline)).toContain('jpeg')
  expect(await check({ image_metadata: { display, fallback: { ... fallback, version_id: 'jpeg2' } } })).not.toEqual(baseline)
  for (const changes of [{ oss_version_id: null }, { file_size: 1 }, { version: 'other' }, { storage_provider: 'legacy' }, { image_metadata: { display } }])
    await expect(check(changes)).rejects.toThrow('LE15：引用的附件尚未就绪')
})

it('omits a labelled folder from a policy draft index and rejects it at publication', async () => {
  const c = { execute: vi.fn().mockResolvedValue([[{ id: '42', is_folder: 1, file_name: '目录' }]]) } as unknown as Connection
  const check = (caption: string, strict: boolean) => {
    const source = `---\ntitle: 条款\n---\n<link-card src="att-id://42">${caption}</link-card>`
    return validate_id_references(c, '1', source, parseArchive(source, { kind: 'legal' }), strict
      ? { kind: 'legal', phase: 'publish', privateRead: false, inventory: [] }
      : { kind: 'legal', phase: 'draft', privateRead: false })
  }
  expect((await check('文本', false)).references).toHaveLength(0)
  expect((await check('', false)).references).toHaveLength(1)
  await expect(check('文本', true)).rejects.toThrow(/^LE14：目录请使用 file-card/)
  expect((await check('', true)).signedTargets).toEqual([['42', '目录', []]])
})

it('rejects legal publication without an attachment snapshot before resolving targets', async () => {
  const c = { execute: vi.fn() } as unknown as Connection
  const source = '---\ntitle: 条款\n---\n<p>正文</p>'
  // @ts-expect-error A legal publication always signs an explicit inventory, even when empty.
  await expect(validate_id_references(c, '1', source, parseArchive(source, { kind: 'legal' }), { kind: 'legal', phase: 'publish', privateRead: false })).rejects.toThrow(/附件快照/)
  expect(c.execute).not.toHaveBeenCalled()
})
