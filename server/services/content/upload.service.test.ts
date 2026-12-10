import type { AuthUser } from '@server/types/auth'
import { settings } from '@shared/settings'
import { beforeEach, expect, it, vi } from 'vitest'

const boundary = vi.hoisted(() => ({ execute: vi.fn(), sign: vi.fn() }))
vi.mock('@server/lib/db', () => ({ db: { execute: boundary.execute } }))
vi.mock('@server/lib/esa', () => ({ create_esa: () => ({ signed_read_url: boundary.sign }) }))
vi.mock('@server/lib/aliyun-oss', () => ({ create_aliyun_oss: () => {
  throw new Error('Content downloads must use ESA')
} }))

const { sign_attachment_download } = await import('./upload.service')

const ttl = settings.app.content.download.urlTtlSeconds
const reader = { id: 7, session_id: 9, token_generation_id: 3, username: 'owner', phone: '10000000000',
  avatar_file: null, is_verified: true, is_admin: false, permissions: [{ field: 'content_access', level: 'private_read' }] } as AuthUser
let story_exists: boolean
let rows: Record<string, unknown>[]

beforeEach(() => {
  vi.clearAllMocks()
  story_exists = true
  rows = []
  boundary.execute.mockImplementation(async (sql: string) => sql.includes('FROM content_stories')
    ? [story_exists ? [{ id: 1 }] : []]
    : [structuredClone(rows)])
  boundary.sign.mockReturnValue('https://signed.example.test/temporary')
})

it('refuses a redacted download before it reads the story', async () => {
  await expect(sign_attachment_download(1, 'a.png', null, 'redacted_display')).rejects.toMatchObject({ statusCode: 404, message: '删减版尚未创建或已删除' })
  expect(boundary.execute).not.toHaveBeenCalled()
  expect(boundary.sign).not.toHaveBeenCalled()
})

it('distinguishes a missing story from a missing attachment', async () => {
  story_exists = false
  await expect(sign_attachment_download(1, 'a.png')).rejects.toMatchObject({ statusCode: 404, message: '档案不存在或已被删除' })
  story_exists = true
  await expect(sign_attachment_download(1, 'a.png')).rejects.toMatchObject({ statusCode: 404, message: '附件不存在或已被删除' })
  expect(boundary.sign).not.toHaveBeenCalled()
})

it('signs the processed display object of an image download', async () => {
  rows = [{ id: 12, story_id: 1, file_name: 'photo.png', object_key: 'content/att/raw', version: 'etag', storage_bucket: 'public',
    oss_version_id: 'v1', is_private: 0, read_revision: 1, display_key: 'content/att/photo.webp', fallback_key: 'content/att/photo.jpg' }]
  expect(await sign_attachment_download(1, 'photo.png')).toEqual({ url: 'https://signed.example.test/temporary' })
  expect(boundary.sign).toHaveBeenCalledWith('content/att/photo.webp', ttl, 'GET', 'photo.webp', 'attachment',
    expect.objectContaining({ id: 12, session: 0, generation: 0, role: 'display', revision: expect.stringMatching(/^[a-f\d]{64}$/) }))
})

it('refuses a processed download while the image roles are incomplete', async () => {
  rows = [{ id: 12, story_id: 1, file_name: 'photo.png', object_key: 'content/att/raw', version: 'etag', storage_bucket: 'public',
    oss_version_id: 'v1', is_private: 0, read_revision: 1, display_key: 'content/att/photo.webp' }]
  await expect(sign_attachment_download(1, 'photo.png')).rejects.toMatchObject({ statusCode: 409, message: '图片尚未处理就绪' })
  expect(boundary.sign).not.toHaveBeenCalled()
})

it('signs the original archive for the original role', async () => {
  rows = [{ id: 12, story_id: 1, file_name: 'photo.png', object_key: 'content/att/raw', version: 'etag', storage_bucket: 'public',
    oss_version_id: 'v1', is_private: 0, read_revision: 1, display_key: 'content/att/photo.webp', fallback_key: 'content/att/photo.jpg',
    original_key: 'content/att/original', image_metadata: { original: { name: '未处理.PNG' } } }]
  await sign_attachment_download(1, 'photo.png', reader, 'original')
  expect(boundary.sign).toHaveBeenCalledWith('content/att/original', ttl, 'GET', '未处理.png', 'attachment',
    expect.objectContaining({ id: 12, session: 9, generation: 3, role: 'original' }))
})

it('refuses the original archive without the confidential read permission', async () => {
  rows = [{ id: 12, story_id: 1, file_name: 'photo.png', object_key: 'content/att/raw', version: 'etag', storage_bucket: 'public',
    oss_version_id: 'v1', is_private: 0, read_revision: 1, original_key: 'content/att/original' }]
  await expect(sign_attachment_download(1, 'photo.png', null, 'original')).rejects.toMatchObject({ statusCode: 403, message: '你没有原图的读取权限' })
  expect(boundary.sign).not.toHaveBeenCalled()
})

it('refuses the original archive when the upload kept no original', async () => {
  rows = [{ id: 12, story_id: 1, file_name: 'photo.png', object_key: 'content/att/raw', version: 'etag', storage_bucket: 'public',
    oss_version_id: 'v1', is_private: 0, read_revision: 1, display_key: 'content/att/photo.webp', fallback_key: 'content/att/photo.jpg' }]
  await expect(sign_attachment_download(1, 'photo.png', reader, 'original')).rejects.toMatchObject({ statusCode: 404, message: '原图存档不存在' })
  expect(boundary.sign).not.toHaveBeenCalled()
})

it('signs a confidential attachment for a holder of the confidential read grant', async () => {
  rows = [{ id: 12, story_id: 1, file_name: 'secret.txt', object_key: 'content/att/secret', version: 'etag', storage_bucket: 'private',
    oss_version_id: 'v1', is_private: 1, read_revision: 1 }]
  await sign_attachment_download(1, 'secret.txt', reader)
  expect(boundary.sign).toHaveBeenCalledWith('content/att/secret', ttl, 'GET', 'secret.txt', 'attachment',
    expect.objectContaining({ id: 12, session: 9, generation: 3 }))
})
