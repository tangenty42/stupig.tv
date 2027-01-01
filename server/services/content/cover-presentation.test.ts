import { projectContentHtml } from '@shared/content-html-view'
import { parseArchive } from '@stupig/stml'
import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ execute: vi.fn() }))
vi.mock('@server/lib/db', () => ({ db: { execute: mocks.execute } }))
const { attachment_cover_url, list_cover_presentations, list_scope_attachments } = await import('../content-attachments.service')
const base = { id: 4, entry_id: 1, file_name: 'cover.png', object_key: 'normal-webp', version: 'v1', storage_bucket: 'public',
  is_private: 0, display_key: 'normal-webp', fallback_key: 'normal-jpeg', image_revision: 2,
  image_metadata: { width: 120, height: 80 }, lqip: Buffer.from([255, 216, 255, 217]) } as Parameters<typeof attachment_cover_url>[1][number]
beforeEach(() => vi.resetAllMocks())

it('returns public cover dimensions, bounded LQIP and a URL using the historical link seed', async () => {
  const cover = { ... base, link_version_seed: 3 }
  mocks.execute.mockImplementation(async (sql: string) => [[sql.includes('link_version_seed') ? cover : base]])
  const result = (await list_cover_presentations([{ story_id: 1, file_name: 'cover.png' }])).get('1:cover.png')!
  expect(result.url).toBe(attachment_cover_url('cover.png', [cover]))
  expect(result.url).not.toBe(attachment_cover_url('cover.png', [base]))
  expect(result.image).toMatchObject({ width: 120, height: 80, revision: 2, lqip: 'data:image/jpeg;base64,/9j/2Q==' })
  expect(JSON.stringify(result)).not.toContain('normal-webp')
  expect(mocks.execute).toHaveBeenCalledTimes(2)
})

it('resolves case and Unicode variants after fetching the story scope', async () => {
  mocks.execute.mockResolvedValue([[{ ... base, file_name: 'Docs/É.png' }]])
  const result = await list_cover_presentations([{ story_id: 1, file_name: 'docs/E\u0301.PNG' }])
  expect(result.get('1:docs/E\u0301.PNG')?.url).toMatch(/^\/api\/links\/attachments\/4\?/)
  expect(mocks.execute.mock.calls[0]![1]).toEqual([1])
})

it('shows the public 删减版 for a private cover and omits a private cover without one', async () => {
  const private_row = { ... base, file_name: 'cover.png.good', is_private: 1 }
  const twin = { ... base, id: 9, file_name: 'cover.png', image_metadata: { width: 40, height: 30 }, lqip: Buffer.from([255, 216, 0, 255, 217]) }
  mocks.execute.mockResolvedValueOnce([[private_row, twin]]).mockResolvedValueOnce([[private_row, twin]])
    .mockResolvedValueOnce([[private_row]]).mockResolvedValueOnce([[private_row]])
  const result = (await list_cover_presentations([{ story_id: 1, file_name: 'cover.png.good' }])).get('1:cover.png.good')!
  expect(result.url).toMatch(/^\/api\/links\/attachments\/9\?/)
  expect(result.image).toEqual({ revision: 2, width: 40, height: 30, lqip: 'data:image/jpeg;base64,/9gA/9k=', has_original: false })
  expect(await list_cover_presentations([{ story_id: 1, file_name: 'cover.png.good' }])).toEqual(new Map())
})

it.each(['gif', 'svg', 'png'])('keeps protected %s originals out of public covers, draft previews and redactions', async (ext) => {
  const public_file = { ... base, file_name: `cover.${ext}`, requested: 'att-id://4', display_key: null, fallback_key: null, image_revision: 0, image_metadata: null, lqip: null }
  const owner = { ... base, id: 9, file_name: `cover.${ext}.good`, requested: 'att-id://9', is_private: 1 }
  const rows = [public_file, owner]
  mocks.execute.mockResolvedValue([rows])
  expect(attachment_cover_url(owner.file_name, rows)).toBeNull()
  expect(await list_cover_presentations(rows.flatMap(row => [row.file_name, row.requested].map(file_name => ({ story_id: 1, file_name }))))).toEqual(new Map())

  const document = parseArchive('---\ntitle: 档案\n---\n<image-card src="att-id://4" /><file-card src="att-id://9" />')
  const guest = await list_scope_attachments(1)
  expect(guest.find(file => file.id === 4)).toMatchObject({ url: null, original_only: true })
  expect(guest.find(file => file.id === 9)?.redacted_url).toBeUndefined()
  const authorized = await list_scope_attachments(1, undefined, { private_readable: true, original_readable: true })
  expect(authorized.find(file => file.id === 4)?.url).toMatch(/^\/api\/links\/attachments\/4\?/)
  for (const attachments of [guest, authorized]) {
    const view = projectContentHtml(document, { canReadPrivate: false, attachments })
    expect(view?.nodes).toMatchObject([{ resource: { status: 'denied', reason: 'original_denied' } }, { resource: { status: 'denied' } }])
    expect(JSON.stringify(view)).not.toContain('/api/links/attachments/')
  }
  expect(projectContentHtml(document, { canReadPrivate: true, attachments: authorized })?.nodes[0]).toMatchObject({ resource: { status: 'ready' } })
})

it('requires independent display and fallback pixels, without banning ordinary files', async () => {
  mocks.execute.mockResolvedValue([[
    { ... base, original_key: base.fallback_key },
    { ... base, id: 5, file_name: 'notes.txt', display_key: null, fallback_key: null },
    { ... base, id: 6, file_name: 'photo.webp', image_metadata: null },
  ]])
  const files = await list_scope_attachments(1)
  expect(files.find(file => file.id === 4)?.url).toBeNull()
  expect(files.find(file => file.id === 5)?.url).toBeTruthy()
  expect(files.find(file => file.id === 6)?.url).toBeTruthy()
})

it.each([
  { private_name: 'cover.png.good', public_name: 'other.png', private_folder: false },
  { private_name: 'a.good/cover.png', public_name: 'a.good/cover.png.png', private_folder: true },
])('uses only the file named without `.good` in the same folder: %j', async ({ private_name, public_name }) => {
  const public_row = { ... base, id: 9, file_name: public_name }
  const private_row = { ... base, file_name: private_name, is_private: 1 }
  const rows = [private_row, public_row]
  mocks.execute.mockResolvedValue([rows])
  expect(attachment_cover_url(private_row.file_name, rows)).toBeNull()
  expect(await list_cover_presentations([{ story_id: 1, file_name: private_row.file_name }])).toEqual(new Map())
  expect(attachment_cover_url(public_row.file_name, rows)).toMatch(/^\/api\/links\/attachments\/9\?/)
})

it('follows a 删减版 inside a private folder and drops it when the 删减版 is removed', async () => {
  const twin = { ... base, id: 9, file_name: 'a.good/cover.png' }
  const private_row = { ... base, file_name: 'a.good/cover.png.good', is_private: 1 }
  expect(attachment_cover_url(private_row.file_name, [private_row, twin])).toMatch(/^\/api\/links\/attachments\/9\?/)
  expect(attachment_cover_url(private_row.file_name, [private_row])).toBeNull()
})
