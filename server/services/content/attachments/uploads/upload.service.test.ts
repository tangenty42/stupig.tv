import type { AuthUser } from '@server/types/auth'
import { attachment_access_version } from '@server/services/content-attachments.service'
import { settings } from '@shared/settings'
import { beforeEach, expect, it, vi } from 'vitest'

const boundary = vi.hoisted(() => ({ execute: vi.fn(), sign: vi.fn() }))
vi.mock('@server/lib/db', () => ({ db: { execute: boundary.execute } }))
vi.mock('@server/lib/esa', () => ({ create_esa: () => ({ signed_read_url: boundary.sign }) }))
vi.mock('@server/lib/aliyun-oss', () => ({ create_aliyun_oss: () => {
  throw new Error('Content downloads must use ESA')
} }))

const { sign_attachment_download } = await import('./upload.service')

const ttl = settings.app.content.attachment.download.urlTtlSeconds
const reader = { id: 7, session_id: 9, token_generation_id: 3, username: 'owner', phone: '10000000000',
  avatar_file: null, is_verified: true, is_admin: false, permissions: [{ field: 'story_access', level: 'private_read' }] } as AuthUser
let story_exists: boolean
let rows: Record<string, unknown>[]

function request(file_name: string, role: 'display' | 'original' = 'display', row = rows[0]) {
  const version = row ? attachment_access_version(row as Parameters<typeof attachment_access_version>[0]) : 'a'.repeat(64)
  return { story_id: 1, file_name, id: Number(row?.id ?? 12), version, role }
}

beforeEach(() => {
  vi.clearAllMocks()
  story_exists = true
  rows = []
  boundary.execute.mockImplementation(async (sql: string) => sql.includes('FROM content_stories')
    ? [story_exists ? [{ id: 1 }] : []]
    : [structuredClone(rows)])
  boundary.sign.mockReturnValue('https://signed.example.test/temporary')
})

it.each(['redacted_display', 'fallback', 'other'] as const)('refuses unsupported download role %s before it reads the story', async (role) => {
  // @ts-expect-error A stale caller must not silently get the default attachment.
  await expect(sign_attachment_download(request('a.png', role))).rejects.toMatchObject({ statusCode: 400 })
  expect(boundary.execute).not.toHaveBeenCalled()
  expect(boundary.sign).not.toHaveBeenCalled()
})

it('distinguishes a missing story from a missing attachment', async () => {
  story_exists = false
  await expect(sign_attachment_download(request('a.png'))).rejects.toMatchObject({ statusCode: 404, message: '档案不存在或已被删除' })
  story_exists = true
  await expect(sign_attachment_download(request('a.png'))).rejects.toMatchObject({ statusCode: 404, message: '附件不存在或已变化，请刷新后重试' })
  expect(boundary.sign).not.toHaveBeenCalled()
})

it.each([{ id: 13 }, { object_key: 'content/att/replacement' }, { file_name: 'A.txt' }, { is_private: 1 }])('refuses a stale target before granting download access: %j', async (change) => {
  const row = { id: 12, file_name: 'a.txt', object_key: 'content/att/test', read_revision: 1, is_private: 0 }
  const selected = request(row.file_name, 'display', row)
  rows = [{ ... row, ... change }]
  await expect(sign_attachment_download(selected)).rejects.toMatchObject({ statusCode: 404, message: '附件不存在或已变化，请刷新后重试' })
  expect(boundary.sign).not.toHaveBeenCalled()
})

it.each([
  { file_name: 'docs/report.PDF', download_name: 'report.pdf', is_private: 0, restricted: false },
  { file_name: '报告 (1).pdf', download_name: '报告 (1).pdf', is_private: 0, restricted: false },
  { file_name: '照片.PNG', download_name: '照片.png', is_private: 0, restricted: true },
  { file_name: 'a.png.good', download_name: 'a.png', is_private: 1, restricted: true },
])('checks download access and signs $file_name as $download_name through ESA', async ({ file_name, download_name, is_private, restricted }) => {
  rows = [{ id: 12, story_id: 1, file_name, object_key: 'content/att/test', is_private, read_revision: 1 }]
  if (restricted) {
    await expect(sign_attachment_download(request(file_name))).rejects.toMatchObject({ statusCode: 403 })
    expect(boundary.sign).not.toHaveBeenCalled()
  }
  const viewer = restricted ? { ... reader, is_admin: true, permissions: [] } : null
  expect(await sign_attachment_download(request(file_name), viewer)).toEqual({ url: 'https://signed.example.test/temporary' })
  expect(boundary.sign).toHaveBeenCalledWith('content/att/test', ttl, 'GET', download_name, 'attachment',
    expect.objectContaining({ id: 12, session: viewer?.session_id ?? 0 }))
})

it('signs the processed display object of an image download', async () => {
  rows = [{ id: 12, story_id: 1, file_name: 'photo.png', object_key: 'content/att/raw', version: 'etag', storage_bucket: 'public',
    oss_version_id: 'v1', is_private: 0, read_revision: 1, display_key: 'content/att/photo.webp', fallback_key: 'content/att/photo.jpg' }]
  expect(await sign_attachment_download(request('photo.png'))).toEqual({ url: 'https://signed.example.test/temporary' })
  expect(boundary.sign).toHaveBeenCalledWith('content/att/photo.webp', ttl, 'GET', 'photo.webp', 'attachment',
    expect.objectContaining({ id: 12, session: 0, generation: 0, role: 'display', revision: expect.stringMatching(/^[a-f\d]{64}$/) }))
})

it('refuses a processed download while the image roles are incomplete', async () => {
  rows = [{ id: 12, story_id: 1, file_name: 'photo.png', object_key: 'content/att/raw', version: 'etag', storage_bucket: 'public',
    oss_version_id: 'v1', is_private: 0, read_revision: 1, display_key: 'content/att/photo.webp' }]
  await expect(sign_attachment_download(request('photo.png'))).rejects.toMatchObject({ statusCode: 409, message: '图片尚未处理就绪' })
  expect(boundary.sign).not.toHaveBeenCalled()
})

it('signs the original archive for the original role', async () => {
  rows = [{ id: 12, story_id: 1, file_name: 'photo.png', object_key: 'content/att/raw', version: 'etag', storage_bucket: 'public',
    oss_version_id: 'v1', is_private: 0, read_revision: 1, display_key: 'content/att/photo.webp', fallback_key: 'content/att/photo.jpg',
    original_key: 'content/att/original', image_metadata: { original: { name: '未处理.PNG' } } }]
  await sign_attachment_download(request('photo.png', 'original'), reader)
  expect(boundary.sign).toHaveBeenCalledWith('content/att/original', ttl, 'GET', '未处理.png', 'attachment',
    expect.objectContaining({ id: 12, session: 9, generation: 3, role: 'original' }))
})

it('refuses the original archive without the confidential read permission', async () => {
  rows = [{ id: 12, story_id: 1, file_name: 'photo.png', object_key: 'content/att/raw', version: 'etag', storage_bucket: 'public',
    oss_version_id: 'v1', is_private: 0, read_revision: 1, original_key: 'content/att/original' }]
  await expect(sign_attachment_download(request('photo.png', 'original'))).rejects.toMatchObject({ statusCode: 403, message: '你没有原图的读取权限' })
  expect(boundary.sign).not.toHaveBeenCalled()
})

it('refuses the original archive when the upload kept no original', async () => {
  rows = [{ id: 12, story_id: 1, file_name: 'photo.png', object_key: 'content/att/raw', version: 'etag', storage_bucket: 'public',
    oss_version_id: 'v1', is_private: 0, read_revision: 1, display_key: 'content/att/photo.webp', fallback_key: 'content/att/photo.jpg' }]
  await expect(sign_attachment_download(request('photo.png', 'original'), reader)).rejects.toMatchObject({ statusCode: 404, message: '原图存档不存在' })
  expect(boundary.sign).not.toHaveBeenCalled()
})

it('signs a confidential attachment for a holder of the confidential read grant', async () => {
  rows = [{ id: 12, story_id: 1, file_name: 'secret.txt', object_key: 'content/att/secret', version: 'etag', storage_bucket: 'private',
    oss_version_id: 'v1', is_private: 1, read_revision: 1 }]
  await sign_attachment_download(request('secret.txt'), reader)
  expect(boundary.sign).toHaveBeenCalledWith('content/att/secret', ttl, 'GET', 'secret.txt', 'attachment',
    expect.objectContaining({ id: 12, session: 9, generation: 3 }))
})

it('signs frozen downloads with the same ESA endpoint as ordinary downloads', async () => {
  story_exists = false
  rows = [{ id: 42, frozen_at_version: 1, file_name: 'a.txt', storage_provider: 'aliyun', storage_bucket: 'private',
    version: 'fixed', oss_version_id: 'v1', object_key: 'content/att/a', file_size: 5, read_revision: 1, is_private: 0 }]
  const result = await sign_attachment_download(request('v1/a.txt'), { ... reader, is_admin: true })
  expect(result.url).toBe('https://signed.example.test/temporary')
  expect(boundary.sign).toHaveBeenCalledWith('content/att/a', ttl, 'GET', 'a.txt', 'attachment', expect.objectContaining({ id: 42 }))
})

it('requires management access and the exact version path for same-name frozen attachments', async () => {
  story_exists = false
  const original = { id: 42, frozen_at_version: 1, file_name: 'a.txt', storage_provider: 'aliyun', storage_bucket: 'private',
    version: 'fixed', oss_version_id: 'v1', object_key: 'content/att/a', file_size: 5, read_revision: 1, is_private: 0 }
  rows = [original, { ... original, id: 43, frozen_at_version: 2 }]
  const manager = { ... reader, permissions: [{ field: 'policy_access', level: 'full' }] } as AuthUser
  await expect(sign_attachment_download(request('v1/a.txt'), reader)).rejects.toMatchObject({ statusCode: 404 })
  await expect(sign_attachment_download(request('v2/a.txt'), manager)).rejects.toMatchObject({ statusCode: 404 })
  expect(boundary.sign).not.toHaveBeenCalled()
  await sign_attachment_download(request('v2/a.txt', 'display', rows[1]), manager)
  expect(boundary.sign).toHaveBeenCalledWith('content/att/a', ttl, 'GET', 'a.txt', 'attachment', expect.objectContaining({ id: 43 }))
})
