import type { AuthUser } from '@server/types/auth'
import { createHash } from 'node:crypto'
import { decode_esa_read_grant, encode_esa_read_grant } from '@server/lib/esa-access'
import { content_image_formats } from '@shared/content/attachments/image-format'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ row: {} as Record<string, unknown>, sources: new Map<number, Record<string, unknown>>(), sign: vi.fn(), story_exists: true }))
vi.mock('@server/lib/esa', () => ({ create_esa: () => ({ signed_read_url: state.sign }) }))
vi.mock('@server/lib/aliyun-oss', () => ({ create_aliyun_oss: () => {
  throw new Error('Content browser reads must use ESA')
} }))
vi.mock('@server/lib/db', () => ({ db: { execute: async (sql: string, params: unknown[]) => {
  if (sql.includes('AND a.story_id = ?'))
    return [state.sources.has(Number(params[0])) ? [state.sources.get(Number(params[0]))] : []]
  return [state.story_exists ? [{ ... state.row }] : []]
} } }))
const { attachment_read_query, attachment_redirect, image_editor_source } = await import('./attachment-access.service')
const { attachment_access_version } = await import('@server/services/content-attachments.service')
const admin = { id: 7, session_id: 9, token_generation_id: 1, is_admin: true } as AuthUser
function version() {
  return attachment_access_version(state.row as Parameters<typeof attachment_access_version>[0])
}
beforeEach(() => {
  vi.clearAllMocks()
  state.story_exists = true
  state.sources.clear()
  state.row = { owner_kind: 'story', id: 11, read_revision: 1, object_key: 'content/att/key', storage_bucket: 'public', oss_version_id: 'v1', version: 'etag', file_name: 'docs/报告 (1).PDF', is_private: 0 }
  state.sign.mockReturnValue('https://esa.test/temporary')
})
describe('unified attachment reads', () => {
  it('keeps explicit read roles and policy links but refuses unknown or repeated query fields', () => {
    const fixed = { version: version() }
    expect(attachment_read_query.parse(fixed)).toEqual({ ... fixed, role: 'auto' })
    for (const role of ['auto', 'display', 'fallback', 'original'] as const) {
      const query = { ... fixed, role, policy_version: '12' }
      expect(attachment_read_query.parse(query)).toEqual(query)
      const grant = { id: 11, role, revision: fixed.version, session: 0, generation: 0 }
      expect(decode_esa_read_grant(encode_esa_read_grant(grant))).toEqual(grant)
    }
    for (const extra of [{ redacted: 'true' }, { typo: '1' }, { role: 'other' }, { role: ['display', 'original'] },
      { version: '' }, { version: [fixed.version, fixed.version] }, { policy_version: '0' }, { policy_version: ['1', '2'] }])
      expect(attachment_read_query.safeParse({ ... fixed, ... extra }).success).toBe(false)
  })
  it('rejects legacy image roles without signing retained objects or revealing the private owner', async () => {
    Object.assign(state.row, { is_private: 1, file_name: 'secret.png.good', display_key: 'secret.webp', fallback_key: 'secret.jpg', original_key: 'raw', image_revision: 1, link_version_seed: 1 })
    await expect(attachment_redirect(11, version(), null, 'GET', 'auto', 'image/webp')).rejects.toMatchObject({ statusCode: 403 })
    await expect(attachment_redirect(11, version(), null, 'GET', 'original')).rejects.toMatchObject({ statusCode: 403 })
    for (const role of ['redacted', 'redacted_display', 'redacted_fallback'] as const) {
      expect(attachment_read_query.safeParse({ version: version(), role }).success).toBe(false)
      const grant = { id: 11, role, revision: version(), session: 9, generation: 1 }
      expect(() => decode_esa_read_grant(Buffer.from(JSON.stringify(grant)).toString('base64url'))).toThrow()
      // @ts-expect-error A stale caller must not silently get the normal display image.
      await expect(attachment_redirect(11, version(), admin, 'GET', role)).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(state.sign).not.toHaveBeenCalled()
    await attachment_redirect(11, version(), admin, 'GET', 'display')
    expect(state.sign.mock.lastCall?.[0]).toBe('secret.webp')
    const old = version()
    state.row.version = 'new-etag'
    await expect(attachment_redirect(11, old, null, 'GET', 'display')).rejects.toMatchObject({ statusCode: 404 })
  })
  it.each([0, 3])('preserves the fixed link and an outstanding ESA grant with seed %s', async (link_version_seed) => {
    Object.assign(state.row, { link_version_seed, display_key: 'photo.webp', fallback_key: 'photo.jpg', original_key: 'raw' })
    const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
    const previous_version = digest(['etag', 'content/att/key', 'public', 0, 'aliyun', 'v1', ... (link_version_seed ? [String(link_version_seed)] : [])])
    const previous_grant = digest([[11, '1', previous_version, 'raw', 'photo.webp', 'photo.jpg', null, null, null, link_version_seed]])
    expect(version()).toBe(previous_version)
    await attachment_redirect(11, previous_version, null, 'GET', 'display')
    expect(state.sign).toHaveBeenLastCalledWith('photo.webp', expect.any(Number), 'GET', expect.any(String), 'inline', expect.objectContaining({ revision: previous_grant }))
  })
  it('serves a public image original only to 机密可读 or 完全', async () => {
    Object.assign(state.row, { file_name: 'photo.png', display_key: 'photo.webp', fallback_key: 'photo.jpg', original_key: 'raw', image_revision: 1 })
    const user = (permissions: AuthUser['permissions']) => ({ id: 8, session_id: 9, token_generation_id: 1, is_admin: false, permissions }) as AuthUser
    await expect(attachment_redirect(11, version(), null, 'GET', 'original')).rejects.toMatchObject({ statusCode: 403 })
    await expect(attachment_redirect(11, version(), user([]), 'GET', 'original')).rejects.toMatchObject({ statusCode: 403 })
    for (const level of ['private_read', 'full'] as const) {
      await attachment_redirect(11, version(), user([{ field: 'story_access', level }]), 'GET', 'original')
      expect(state.sign.mock.lastCall?.[0]).toBe('raw')
    }
    await attachment_redirect(11, version(), null, 'GET', 'display')
    expect(state.sign.mock.lastCall?.[0]).toBe('photo.webp')
  })
  it('can reissue the same fixed link after legacy receipt metadata is removed', async () => {
    Object.assign(state.row, { file_name: 'photo.png', original_key: 'original', display_key: 'photo.webp', fallback_key: 'photo.jpg',
      image_metadata: { display: { etag: 'stable', sha256: 'old-receipt' } } })
    const fixed = version()
    await attachment_redirect(11, fixed, null, 'GET', 'display')
    const issued = state.sign.mock.lastCall![5]
    state.row.image_metadata = { display: { etag: 'stable' } }
    expect(version()).toBe(fixed)
    await attachment_redirect(11, fixed, null, 'GET', 'display')
    const next = state.sign.mock.lastCall![5]
    expect(next).toEqual({ ... issued, revision: expect.any(String) })
    expect(next.revision).not.toBe(issued.revision)
  })

  it('opens the normal editor with its own original when a historical link seed was retained', async () => {
    Object.assign(state.row, { story_id: 1, file_name: 'photo.png.good', is_private: 1, display_key: 'normal.webp', fallback_key: 'normal.jpg',
      original_key: 'archive', link_version_seed: 1 })
    const normal = await image_editor_source(11, version(), admin)
    expect(normal.original_url).toContain('role=original')
    expect(normal.display_url).toContain('role=display')
    state.row.original_key = null
    const missing = await image_editor_source(11, version(), admin)
    expect(missing.original_url).toBeNull()
    expect(missing.original_reason).toBeTruthy()
    expect(missing.display_url).toContain('role=display')
  })
  it('never follows an ancestor when the attachment has no original', async () => {
    Object.assign(state.row, { story_id: 1, file_name: 'photo_副本.webp', display_key: 'copy.webp', fallback_key: 'copy.jpg', original_key: null,
      image_metadata: { archive_source_id: 22, archive_source_key: 'source-original' } })
    state.sources.set(22, { ... state.row, id: 22, original_key: 'source-original', image_metadata: { original: { name: 'source.PNG' } } })
    await attachment_redirect(11, version(), admin, 'GET', 'display')
    expect(state.sign).toHaveBeenLastCalledWith('copy.webp', expect.any(Number), 'GET', 'photo_副本.webp', 'inline', expect.any(Object))
    const editor = await image_editor_source(11, version(), admin)
    expect(editor.original_url).toBeNull()
    await expect(attachment_redirect(11, version(), admin, 'GET', 'original')).rejects.toMatchObject({ statusCode: 404 })
    expect(state.sign).toHaveBeenCalledOnce()
  })
  it('reads a detached copy archive without looking up a deleted or private source', async () => {
    Object.assign(state.row, { story_id: 1, file_name: 'photo_副本.webp', display_key: 'copy.webp', fallback_key: 'copy.jpg', original_key: 'copy-original',
      image_metadata: { original: { name: 'photo_副本.webp', mime: 'image/webp' }, archive_source_id: null, archive_source_key: null, source_id: null } })
    // No source rows exist. Only the copy itself may authorize these reads.
    await attachment_redirect(11, version(), admin, 'GET', 'original')
    expect(state.sign).toHaveBeenLastCalledWith('copy-original', expect.any(Number), 'GET', 'photo_副本.webp', 'inline', expect.any(Object))
    expect((await image_editor_source(11, version(), admin)).original_url).toContain('role=original')
  })
  it.each(['gif', 'svg'])('protects an unprocessed %s and refuses the image editor', async (extension) => {
    Object.assign(state.row, { file_name: `original.${extension}`, display_key: null, fallback_key: null, original_key: null, image_metadata: null })
    await expect(attachment_redirect(11, version(), null, 'GET', 'auto', 'image/webp,image/*')).rejects.toMatchObject({ statusCode: 403 })
    expect(state.sign).not.toHaveBeenCalled()
    await attachment_redirect(11, version(), admin, 'GET', 'auto', 'image/webp,image/*')
    expect(state.sign).toHaveBeenLastCalledWith('content/att/key', expect.any(Number), 'GET', `original.${extension}`, 'inline', expect.any(Object))
    await expect(image_editor_source(11, version(), admin)).rejects.toMatchObject({ statusCode: 409 })
  })
  it('negotiates JPEG for display, uses explicit WebP for editing and preserves the original download name', async () => {
    Object.assign(state.row, { display_key: 'content/att/a.webp', fallback_key: 'content/att/a.jpg', original_key: 'content/att/raw', image_metadata: { original: { name: '未处理.PNG' } } })
    await attachment_redirect(11, version(), null, 'GET', 'auto', 'image/jpeg,image/*')
    expect(state.sign).toHaveBeenLastCalledWith('content/att/a.jpg', expect.any(Number), 'GET', '报告 (1).jpg', 'inline', expect.objectContaining({ id: 11, revision: expect.stringMatching(/^[a-f\d]{64}$/), session: expect.any(Number) }))
    await attachment_redirect(11, version(), null, 'GET', 'auto', 'image/webp,image/jpeg')
    expect(state.sign).toHaveBeenLastCalledWith('content/att/a.webp', expect.any(Number), 'GET', '报告 (1).webp', 'inline', expect.objectContaining({ id: 11, revision: expect.stringMatching(/^[a-f\d]{64}$/), session: expect.any(Number) }))
    await attachment_redirect(11, version(), null, 'GET', 'display')
    expect(state.sign).toHaveBeenLastCalledWith('content/att/a.webp', expect.any(Number), 'GET', '报告 (1).webp', 'inline', expect.objectContaining({ id: 11, revision: expect.stringMatching(/^[a-f\d]{64}$/), session: expect.any(Number) }))
    await attachment_redirect(11, version(), admin, 'HEAD', 'original')
    expect(state.sign).toHaveBeenLastCalledWith('content/att/raw', expect.any(Number), 'HEAD', '未处理.png', 'inline', expect.objectContaining({ id: 11, revision: expect.stringMatching(/^[a-f\d]{64}$/), session: expect.any(Number) }))
  })

  it('keeps the fallback role and database fields when its physical format changes', async () => {
    const previous = content_image_formats.fallback
    Object.defineProperty(content_image_formats, 'fallback', { value: { extension: 'png', mime: 'image/png' } })
    try {
      Object.assign(state.row, { display_key: 'content/att/display.webp', fallback_key: 'content/att/fallback.png' })
      await attachment_redirect(11, version(), null, 'GET', 'auto', 'image/png,image/*')
      expect(state.sign).toHaveBeenLastCalledWith('content/att/fallback.png', expect.any(Number), 'GET', '报告 (1).png', 'inline', expect.objectContaining({ role: 'fallback' }))
    }
    finally {
      Object.defineProperty(content_image_formats, 'fallback', { value: previous })
    }
  })

  it('uses its own original even if obsolete provenance points elsewhere', async () => {
    Object.assign(state.row, { story_id: 1, original_key: 'content/att/own-original', image_metadata: { archive_source_id: 22, archive_source_key: 'content/att/old-archive' } })
    await attachment_redirect(11, version(), admin, 'GET', 'original')
    expect(state.sign.mock.lastCall?.[0]).toBe('content/att/own-original')
  })

  it.each(['GET', 'HEAD'] as const)('signs %s with the logical filename', async (method) => {
    expect(await attachment_redirect(11, version(), null, method)).toBe('https://esa.test/temporary')
    expect(state.sign).toHaveBeenCalledWith('content/att/key', expect.any(Number), method, '报告 (1).pdf', 'inline', expect.objectContaining({ id: 11, revision: expect.stringMatching(/^[a-f\d]{64}$/), session: expect.any(Number) }))
  })
  it('checks current privacy even with a previously valid version', async () => {
    const old = version()
    state.row.is_private = 1
    await expect(attachment_redirect(11, old, null)).rejects.toMatchObject({ statusCode: 404 })
    await expect(attachment_redirect(11, old, admin)).rejects.toMatchObject({ statusCode: 404 })
    await expect(attachment_redirect(11, version(), null)).rejects.toMatchObject({ statusCode: 403 })
    expect(state.sign).not.toHaveBeenCalled()
    await attachment_redirect(11, version(), admin)
    expect(state.sign).toHaveBeenCalledOnce()
  })
  it('denies an unchanged private attachment URL after the viewer loses read permission', async () => {
    Object.assign(state.row, { is_private: 1, file_name: 'report.txt.good' })
    const fixed_version = version()
    const viewer = { ... admin, is_admin: false, permissions: [{ field: 'story_access', level: 'private_read' }] } satisfies AuthUser
    await expect(attachment_redirect(11, fixed_version, viewer)).resolves.toBe('https://esa.test/temporary')
    await expect(attachment_redirect(11, fixed_version, { ... viewer, permissions: [] })).rejects.toMatchObject({ statusCode: 403 })
    expect(state.sign).toHaveBeenCalledOnce()
  })
  it('answers a wrong version like a missing row, whatever the privacy', async () => {
    for (const is_private of [0, 1]) {
      state.row.is_private = is_private
      await expect(attachment_redirect(11, 'guess', null)).rejects.toMatchObject({ statusCode: 404, message: '附件不存在或已变化，请刷新后重试' })
    }
    state.story_exists = false
    await expect(attachment_redirect(11, 'guess', null)).rejects.toMatchObject({ statusCode: 404, message: '附件不存在或已变化，请刷新后重试' })
    expect(state.sign).not.toHaveBeenCalled()
  })
  it.each(['object_key', 'oss_version_id'])('fences a changed %s even with the same ETag', async (field) => {
    const old = version()
    state.row[field] = 'changed'
    await expect(attachment_redirect(11, old, null)).rejects.toMatchObject({ statusCode: 404 })
    expect(state.sign).not.toHaveBeenCalled()
  })
  it('never signs an orphaned attachment', async () => {
    state.story_exists = false
    await expect(attachment_redirect(11, version(), admin)).rejects.toMatchObject({ statusCode: 404 })
    expect(state.sign).not.toHaveBeenCalled()
  })

  it.each([
    ['a zero session id', 0, 1],
    ['a negative session id', - 1, 1],
    ['a fractional session id', 1.5, 1],
    ['an unsafe session id', Number.MAX_SAFE_INTEGER + 1, 1],
    ['a zero token generation', 9, 0],
    ['a negative token generation', 9, - 1],
    ['a fractional token generation', 9, 1.5],
    ['a missing token generation', 9, undefined],
  ] as const)('refuses to sign a read for %s', async (_label, session_id, token_generation_id) => {
    const viewer = { ... admin, session_id, token_generation_id } as AuthUser
    await expect(attachment_redirect(11, version(), viewer)).rejects.toMatchObject({ statusCode: 403, message: '读取会话无效' })
    expect(state.sign).not.toHaveBeenCalled()
  })

  it('signs a read for a valid session identity', async () => {
    await attachment_redirect(11, version(), admin)
    expect(state.sign).toHaveBeenCalledOnce()
  })
})

it('protects sole image originals including policy files and keeps ordinary files readable', async () => {
  Object.assign(state.row, { file_name: '动画.gif', owner_kind: 'legal', frozen_at_version: 1, storage_provider: 'aliyun', storage_bucket: 'private', file_size: 10 })
  await expect(attachment_redirect(11, version(), null, 'GET', 'auto', '', '10')).rejects.toMatchObject({ statusCode: 403 })
  expect(state.sign).not.toHaveBeenCalled()
  expect(await attachment_redirect(11, version(), admin, 'GET', 'auto')).toBe('https://esa.test/temporary')
  state.row.file_name = '说明.pdf'
  expect(await attachment_redirect(11, version(), null, 'GET', 'auto', '', '10')).toBe('https://esa.test/temporary')
  expect(state.sign).toHaveBeenCalledTimes(2)
})

it('authorizes originals by their own workspace even when the other permission is absent', async () => {
  const editor: AuthUser = { ... admin, is_admin: false, permissions: [{ field: 'policy_access', level: 'full' }] }
  const reader: AuthUser = { ... admin, is_admin: false, permissions: [{ field: 'story_access', level: 'private_read' }] }
  Object.assign(state.row, { owner_kind: 'legal', file_name: 'policy.png', display_key: 'content/att/key',
    fallback_key: 'content/att/fallback', original_key: 'content/att/original' })
  const source = await image_editor_source(11, version(), editor)
  expect(source.original_url).toContain('role=original')
  expect(await attachment_redirect(11, version(), editor, 'GET', 'original')).toBe('https://esa.test/temporary')
  await expect(attachment_redirect(11, version(), reader, 'GET', 'original')).rejects.toMatchObject({ statusCode: 404 })

  state.row.owner_kind = 'story'
  expect(await attachment_redirect(11, version(), reader, 'GET', 'original')).toBe('https://esa.test/temporary')
  await expect(attachment_redirect(11, version(), editor, 'GET', 'original')).rejects.toMatchObject({ statusCode: 403 })
  expect(state.sign).toHaveBeenCalledTimes(2)
})

it('does not negotiate a missing fallback or make a partial image pair public', async () => {
  Object.assign(state.row, { file_name: 'partial.png', display_key: 'content/att/key', fallback_key: null })
  await expect(attachment_redirect(11, version(), null)).rejects.toMatchObject({ statusCode: 403 })
  expect(await attachment_redirect(11, version(), admin)).toBe('https://esa.test/temporary')
  expect(state.sign).toHaveBeenCalledOnce()
})
