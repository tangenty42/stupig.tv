import type { ErrorPolicy } from '@shared/content-workspace'
import type { UploadBatch } from '@shared/content/attachments/upload'
import type { WorkspaceRow } from '../workspace.repository'
import type { UploadRow } from './upload-session.repository'
import { ApiError } from '@server/errors/ApiError'
import { apply_resolution_choices, error_policy_schema } from '@shared/content-workspace'
import { upload_batch_schema, upload_content_mime } from '@shared/content/attachments/upload'
import { settings } from '@shared/settings'
import { beforeEach, expect, it, vi } from 'vitest'

const boundary = vi.hoisted(() => ({ execute: vi.fn(), query: vi.fn(), commit: vi.fn(), rollback: vi.fn(), publish: vi.fn(), storage: vi.fn() }))
const preload_fixture = vi.hoisted(() => ({ enabled: false }))
vi.mock('@server/lib/db', () => ({ db: { execute: boundary.execute, getConnection: async () => ({
  execute: boundary.execute, query: boundary.query, beginTransaction: vi.fn(), commit: boundary.commit, rollback: boundary.rollback, release: vi.fn(),
}) } }))
vi.mock('@server/lib/sync', () => ({ publish_refresh: boundary.publish, sync_resource: (type: string, id: unknown) => `${type}:${id}` }))
vi.mock('@server/lib/aliyun-oss', () => ({ create_aliyun_oss: boundary.storage }))
vi.mock('@config/loader', () => ({ runtime_config: () => ({ aliyun: { oss: { bucket: 'test', endpoint: 'https://example.test', region: 'test' },
  esa: { baseUrl: 'https://edge.example.test' }, esaPurge: { siteId: '123' } }, app: {
  contentPreload: { get enabled() { return preload_fixture.enabled }, maxObjectBytes: 1000 },
  contentImages: { enabled: true, leaseSeconds: 60, heartbeatSeconds: 10, scanLimit: 10, concurrency: 1 },
} }) }))

// Exercise admission/publication through the real API and receipt/namespace services.
// Only SQL, storage and sync boundaries are substituted; no cloud data is touched.
const { begin_upload_batch, adopt_upload_session, list_upload_sessions, operate_upload_session, sweep_content_images } = await import('./upload-api.service')
const { node_version } = await import('../workspace.repository')
let rows: WorkspaceRow[]
let story: { cover: string, cover_version: string | null, source: string, namespace_revision: number, source_revision: string }
let session: UploadRow
let admin: boolean
let receipts: Map<string, { fingerprint: string, result: string }>
const session_id = 'a'.repeat(32)
const resources = () => boundary.publish.mock.calls.map(([event]) => event.resource).sort()

/** Approves the listed privacy effects like 「继续」 and resubmits as a new request. */
async function admitted(input: UploadBatch) {
  try {
    return await begin_upload_batch(7, input)
  }
  catch (error) {
    if (! (error instanceof ApiError) || error.public_data?.code !== 'PRIVACY_CONFIRMATION')
      throw error
    boundary.execute.mockClear()
    return begin_upload_batch(7, { ... input, request_id: crypto.randomUUID(), privacy_digest: error.public_data.details.digest })
  }
}

it('rejects image byte budgets at admission even when the browser gate is bypassed', async () => {
  await expect(begin_upload_batch(7, upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(),
    entries: [{ path: 'oversized.png', original_name: 'oversized.png', content_type: 'image/png', size: 20971521 }],
  }))).rejects.toMatchObject({ statusCode: 409, public_data: { code: 'BATCH_REJECTED', details: { items: [expect.objectContaining({ code: 'INVALID_IMAGE_SIZE' })] } } })
  expect(boundary.execute.mock.calls.some(([sql]) => String(sql).startsWith('INSERT INTO content_transfer_sessions'))).toBe(false)
})

it.each([
  { reason: 'an empty file', size: 0 },
  { reason: 'a file above the upload size limit', size: settings.app.content.attachment.upload.maxSizeMb * 1024 ** 2 + 1 },
])('rejects $reason at admission even when the browser gate is bypassed', async ({ size }) => {
  await expect(begin_upload_batch(7, upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(),
    entries: [{ path: 'oversized.bin', original_name: 'oversized.bin', size }],
  }))).rejects.toMatchObject({ statusCode: 409, public_data: { code: 'BATCH_REJECTED', details: { items: [expect.objectContaining({ code: 'INVALID_SIZE' })] } } })
  expect(boundary.execute.mock.calls.some(([sql]) => String(sql).startsWith('INSERT INTO content_transfer_sessions'))).toBe(false)
})

beforeEach(() => {
  preload_fixture.enabled = false
  vi.clearAllMocks()
  admin = true
  // Delivery is tested by the dispatcher; these are committed notification duties.
  let pending: object[] = []
  boundary.commit.mockImplementation(async () => {
    pending.forEach(event => boundary.publish(event))
    pending = []
  })
  boundary.rollback.mockImplementation(async () => {
    pending = []
  })
  receipts = new Map()
  let saved: { rows: WorkspaceRow[], story: typeof story, session: UploadRow } | undefined
  boundary.query.mockImplementation(async (sql: string) => {
    if (sql === 'SAVEPOINT workspace_effects')
      saved = structuredClone({ rows, story, session })
    if (sql === 'ROLLBACK TO SAVEPOINT workspace_effects')
      ({ rows, story, session } = structuredClone(saved!))
  })
  const root = { id: 1, story_id: 1, parent_id: 0, name: '', name_key: '', file_name: '', is_folder: 1, node_revision: 1,
    object_key: null, version: '', is_private: 0, storage_bucket: 'private', file_size: 0, mime_type: null, oss_version_id: null }
  rows = [root, { ... root, id: 2, parent_id: 1, name: 'existing.txt', name_key: 'existing.txt', file_name: 'existing.txt', is_folder: 0,
    object_key: 'old-key', version: 'v1', file_size: 10 }] as WorkspaceRow[]
  story = { cover: '', cover_version: null, source: 'unchanged', namespace_revision: 1, source_revision: '1' }
  session = { id: session_id, actor_id: 7, scope_id: 1, status: 'verifying', remaining_seconds: 3600, expected_size: 10,
    active_attempt_id: 'b'.repeat(32), revision: 1, execution_epoch: 1, busy: 0,
    result: { key: 'new-key', etag: 'v2', oss_version_id: 'oss-v2', size: 10 },
    intent: { scope_id: 1, operation: 'upload', target_path: 'new.txt', target_name: 'new.txt', target_parent_id: 1,
      target_location: 'aliyun', target_access: 'public', expected_size: 10, purpose: 'create' },
  } as UploadRow
  boundary.execute.mockImplementation(async (sql: string, args: unknown[] = []) => {
    if (sql.includes('FROM content_story_drafts'))
      return [[]]
    if (sql.startsWith('INSERT INTO content_sync_outbox'))
      pending.push(JSON.parse(String(args[2])))
    if (sql.includes('FROM content_object_retirements') || sql.includes('FROM content_upload_images'))
      return [[]]
    if (sql.includes('FROM users'))
      return [[{ id: 7, is_admin: admin, is_banned: 0, permissions: admin ? [] : [{ field: 'story_access', level: 'private_read' }] }]]
    if (sql.includes('FROM content_command_receipts'))
      return [receipts.has(String(args[1])) ? [receipts.get(String(args[1]))] : []]
    if (sql.startsWith('INSERT INTO content_command_receipts'))
      receipts.set(String(args[1]), { fingerprint: String(args[3]), result: String(args[4]) })
    if (sql.startsWith('SELECT DISTINCT attachment_id,context')) {
      const id = /^att-id:\/\/(\d+)$/u.exec(story.cover)?.[1]
      return [id ? [{ attachment_id: id, context: 'cover' }] : []]
    }
    if (sql.includes('FROM content_stories'))
      return [[{ id: 1, version_id: '101', ... story }]]
    if (sql.startsWith('SELECT kind FROM content_entries'))
      return [[{ kind: 'story' }]]
    if (sql.includes('FROM content_attachments')) {
      if (sql.includes('parent_id = ? AND name_key = ?'))
        return [structuredClone(rows.filter(row => row.parent_id === args[1] && row.name_key === args[2]))]
      if (sql.includes('AND id = ?'))
        return [structuredClone(rows.filter(row => row.id === args[1]))]
      if (sql.includes('is_folder = 0'))
        return [structuredClone(rows.filter(row => ! row.is_folder))]
      return [structuredClone(rows)]
    }
    if (sql.startsWith('INSERT INTO content_attachments')) {
      const id = rows.length + 1
      rows.push({ ... root, id, parent_id: Number(args[1]), name: String(args[2]), name_key: String(args[3]), file_name: String(args[4]),
        ... (sql.includes('object_key')
          ? { is_folder: 0, object_key: String(args[5]), mime_type: String(args[6]), file_size: Number(args[7]),
              version: String(args[8]), oss_version_id: String(args[9]), is_private: Number(args[10]) }
          : { is_private: Number(args[5] ?? 0) }) } as WorkspaceRow)
      return [{ insertId: id, affectedRows: 1 }]
    }
    if (sql.startsWith('UPDATE content_attachments SET parent_id')) {
      Object.assign(rows.find(row => row.id === args[10])!, { parent_id: args[0], name: args[1], name_key: args[2], file_name: args[3],
        object_key: args[4], mime_type: args[5], file_size: args[6], version: args[7], oss_version_id: args[8], is_private: args[9], node_revision: 2,
        original_key: null, display_key: null, fallback_key: null, image_metadata: null, lqip: null })
    }
    if (sql.startsWith('UPDATE content_versions SET source='))
      Object.assign(story, { source: args[0], cover: args.at(- 4), cover_version: args.at(- 3) })
    if (sql.startsWith('UPDATE content_versions SET metadata='))
      Object.assign(story, { cover: args[0], cover_version: args[1] })
    if (sql.startsWith('UPDATE content_stories SET namespace_revision'))
      story.namespace_revision ++
    if (sql.startsWith('INSERT INTO content_transfer_sessions')) {
      session = { ... session, id: String(args[0]), fingerprint: String(args[3]), intent: JSON.parse(String(args[6])), result: null, status: 'queued', active_attempt_id: null }
    }
    if (sql.startsWith('UPDATE content_transfer_sessions SET status'))
      Object.assign(session, { status: 'completed', result: JSON.parse(String(args[0])) })
    if (sql.includes('FROM content_transfer_sessions')) {
      if (sql.includes('expires_at > CURRENT_TIMESTAMP') || (sql.includes('expires_at <= CURRENT_TIMESTAMP') && ! sql.includes('AS expired')))
        return [[]]
      return [[structuredClone(session)]]
    }
    if (sql.includes('FROM content_transfer_attempts'))
      return [[{ id: session.active_attempt_id, target_key: 'new-key', cleanup_required: 0, upload_id: 'multipart', part_size: 262144 }]]
    if (sql.includes('FROM content_transfer_parts'))
      return [[]]
    return [{ affectedRows: 1 }]
  })
})

it('enqueues a published raw GIF through the real upload adopter without warming a staging input', async () => {
  preload_fixture.enabled = true
  const result = await begin_upload_batch(7, upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(),
    entries: [{ path: 'raw.gif', size: 10 }] }))
  session.status = 'verifying'
  session.result = { key: 'content/att/raw-gif', etag: 'etag', oss_version_id: 'oss-version', size: 10 }
  const published = await adopt_upload_session(result.accepted[0]!.session_id, 7)
  const queued = boundary.execute.mock.calls.filter(([sql]) => sql.startsWith('INSERT IGNORE INTO content_preload_jobs'))
  expect(queued).toHaveLength(1)
  expect(queued[0]![1].slice(1)).toEqual([1, published.attachment_id, 'content/att/raw-gif'])
})

it.each([
  ['Photo.PNG.good', undefined, 'Photo.png.good', 'image/png', true],
  ['IMG_0001.HEIC.good', undefined, 'IMG_0001.heic.good', 'image/heic', true],
  ['Animation.GIF.GOOD', undefined, 'Animation.gif.good', 'image/gif', false],
  ['photos.good/sub/Vector.SVG', 'photos.good', 'photos.good/sub/Vector.svg', 'image/svg+xml', false],
  ['photos/nested.good/Scan.TIFF', 'photos', 'photos/nested.good/Scan.tiff', 'image/tiff', false],
])('admits the direct or inherited declaration on %s without duplicating the marker', async (path, selection_root, expected, mime, processed) => {
  const result = await admitted(upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(),
    entries: [{ path, selection_root, original_name: path.split('/').at(- 1), size: 10 }] }))
  expect(result.accepted).toMatchObject([{ path: expected }])
  expect(session.intent).toMatchObject({ target_path: expected, target_access: 'private', mime_type: mime })
  expect(Boolean(session.intent.image)).toBe(processed)
  if (selection_root) {
    const private_folders = rows.filter(row => row.is_folder && row.file_name.includes('.good'))
    expect(private_folders.length).toBeGreaterThan(0)
    expect(private_folders.every(row => Boolean(row.is_private))).toBe(true)
  }
  if (processed)
    return
  session.status = 'verifying'
  session.result = { key: 'raw-private-bytes', etag: 'etag', oss_version_id: 'oss-version', size: 10 }
  const published = await adopt_upload_session(result.accepted[0]!.session_id, 7)
  expect(published.attachment).toMatchObject({ file_name: expected, is_private: true, mime_type: mime })
  expect(rows.find(row => row.id === published.attachment_id)).toMatchObject({ is_private: 1, object_key: 'raw-private-bytes' })
})

it.each([false, true])('keeps mixed upload access separate for multi-file and folder selection (folder=%s)', async (folder) => {
  const paths = folder
    ? ['album/public.txt', 'album/private.good/sub/a.txt', 'album/private.good/sub/b.txt', 'album/solo.txt.good']
    : ['public.txt', 'solo.txt.good', 'second.GIF.good']
  const result = await admitted(upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(), entries: paths.map(path => ({
    path, ... (folder ? { selection_root: 'album' } : {}), size: 10,
  })) }))
  const intents = boundary.execute.mock.calls.filter(([sql]) => sql.startsWith('INSERT INTO content_transfer_sessions')).map(([, args]) => JSON.parse(String(args[6])))
  expect(intents.map(intent => [intent.target_path, intent.target_access])).toEqual(paths.map((path, index) => [path.replace('.GIF', '.gif'), index ? 'private' : 'public']))
  expect(result.accepted).toHaveLength(paths.length)
})

it.each(['solo.txt.good', 'private.good/sub/a.txt'])('rejects %s from a read-only holder before accepting any transfer', async (path) => {
  admin = false
  await expect(begin_upload_batch(7, upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(), entries: [{ path, size: 10 }] })))
    .rejects.toMatchObject({ statusCode: 403 })
  expect(boundary.execute.mock.calls.some(([sql]) => sql.startsWith('INSERT INTO content_transfer_sessions'))).toBe(false)
})

it('merges a folder upload into an existing same-named folder and keeps its private declaration', async () => {
  rows.push({ ... rows[0]!, id: 3, parent_id: 1, name: 'photos.good', name_key: 'photos.good', file_name: 'photos.good', is_private: 1 })
  const result = await admitted(upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(),
    entries: [{ path: 'photos.good/a.txt', selection_root: 'photos.good', size: 10 }] }))
  expect(result.accepted.map(item => item.path)).toEqual(['photos.good/a.txt'])
  expect(session.intent).toMatchObject({ target_parent_id: 3, target_access: 'private' })
  expect(rows.filter(row => row.is_folder && row.name_key === 'photos.good')).toHaveLength(1)
})

it.each([
  ['renamed', 3, 'moved'],
  ['recreated', 4, 'docs'],
  ['missing ID', 3, 'docs'],
] as const)('rejects the entire batch before creating any folders when the destination is %s', async (scenario, id, name) => {
  rows.push({ ... rows[0]!, id, parent_id: 1, name, name_key: name, file_name: name })
  const entries = [
    { path: 'other/new.txt', selection_root: 'other', size: 10 },
    { path: 'docs/album/new.txt', selection_root: 'docs/album', size: 10, ... (scenario === 'missing ID' ? {} : { destination_id: 3 }) },
  ]
  const input = upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(), entries })
  await expect(begin_upload_batch(7, input)).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('附件目录') })
  expect(boundary.execute.mock.calls.some(([sql]) => /^INSERT INTO content_(?:attachments|transfer_sessions)/.test(sql))).toBe(false)
  expect(boundary.publish).not.toHaveBeenCalled()
})

it('creates only the local subtree under the selected directory and replays its receipt after a rename', async () => {
  const folder = { ... rows[0]!, id: 3, parent_id: 1, name: 'docs', name_key: 'docs', file_name: 'docs' }
  rows.push(folder, { ... folder, id: 4, parent_id: 3, name: 'album', name_key: 'album', file_name: 'docs/album' })
  const input = upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(),
    entries: [{ path: 'docs/album/new/a.txt', selection_root: 'docs/album', destination_id: 3, size: 10 }] })
  const result = await begin_upload_batch(7, input)
  expect(rows.at(- 1)).toMatchObject({ parent_id: 4, file_name: 'docs/album/new' })
  expect(session.intent).toMatchObject({ target_parent_id: 5, target_path: 'docs/album/new/a.txt' })
  for (const row of rows)
    row.file_name = row.file_name.replace(/^docs/, 'moved')
  Object.assign(folder, { name: 'moved', name_key: 'moved' })
  rows.push({ ... folder, id: 6, name: 'docs', name_key: 'docs', file_name: 'docs' })
  const replay = await begin_upload_batch(7, input)
  expect(replay.accepted).toEqual(result.accepted)
  await expect(begin_upload_batch(7, { ... input, entries: [{ ... input.entries[0]!, destination_id: 6 }] })).rejects.toMatchObject({ statusCode: 409 })
  await expect(begin_upload_batch(7, { ... input, request_id: crypto.randomUUID() })).rejects.toMatchObject({ statusCode: 409 })
  expect(boundary.execute.mock.calls.filter(([sql]) => sql.startsWith('INSERT INTO content_transfer_sessions'))).toHaveLength(1)
})

it.each(['replace', 'copy'] as const)('refuses %s after a parent rename even though the source version is unchanged', async (mode) => {
  const source = rows[1]!
  Object.assign(source, { parent_id: 3, file_name: 'docs/existing.txt', display_key: 'image.webp', image_revision: 1 })
  const version = node_version(rows, source)
  rows.push({ ... rows[0]!, id: 3, parent_id: 1, name: 'moved', name_key: 'moved', file_name: 'moved' },
    { ... rows[0]!, id: 4, parent_id: 1, name: 'docs', name_key: 'docs', file_name: 'docs' })
  source.file_name = 'moved/existing.txt'
  expect(node_version(rows, source)).toBe(version)
  for (const destination_id of [3, 4]) {
    const input = upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(), entries: [{
      destination_id, path: 'docs/new.webp', size: 10, source: { id: source.id, version },
      ... (mode === 'copy' ? { image_mode: 'copy' } : { purpose: 'replace' }),
    }] })
    await expect(begin_upload_batch(7, input)).rejects.toMatchObject({ statusCode: 409 })
  }
  expect(boundary.execute.mock.calls.some(([sql]) => sql.startsWith('INSERT INTO content_transfer_sessions'))).toBe(false)
})

it('binds the legal generation and an ordinary folder named current independently', async () => {
  const root = rows[0]!
  const docs = { ... root, id: 3, parent_id: 2, name: 'current', name_key: 'current', file_name: 'current' }
  rows = [root, { ... root, id: 2, parent_id: 1, name_key: '/-3' }, docs, { ... docs, id: 4, parent_id: 1, frozen_at_version: 1 }]
  const execute = boundary.execute.getMockImplementation()!
  boundary.execute.mockImplementation(async (sql: string, args: unknown[] = []) => {
    if (sql.includes('FROM content_stories'))
      return [[]]
    if (sql.includes('JOIN content_legal_workspaces'))
      return [[{ namespace_revision: 2 }]]
    if (sql.startsWith('SELECT version FROM content_versions'))
      return [[{ version: 1 }]]
    return execute(sql, args)
  })
  const submit = (path: string, destination_id?: number, current_id = - 3) => begin_upload_batch(7, upload_batch_schema.parse({
    scope_id: 1, request_id: crypto.randomUUID(), current_id, entries: [{ path, destination_id, size: 10 }],
  }))
  await expect(submit('current/current/old.txt', 3, - 1)).rejects.toMatchObject({ statusCode: 409 })
  await expect(submit('current/current/frozen.txt', 4)).rejects.toMatchObject({ statusCode: 409 })
  await expect(submit('current/current/missing.txt')).rejects.toMatchObject({ statusCode: 409 })
  await submit('current/top.txt')
  expect(session.intent).toMatchObject({ current_id: - 3, target_parent_id: 2, target_path: 'top.txt' })
  await submit('current/current/child.txt', 3)
  expect(session.intent).toMatchObject({ current_id: - 3, target_parent_id: 3, target_path: 'current/child.txt' })
})

it.each([false, true])('keeps the selected directory spelling when sanitizing a local name (folder=%s)', async (folder) => {
  rows.push({ ... rows[0]!, id: 3, parent_id: 1, name: 'docs.GOOD', name_key: 'docs.good', file_name: 'docs.GOOD', is_private: 1 })
  const selection_root = folder ? 'docs.GOOD/album' : undefined
  const path = folder ? 'docs.GOOD/album/bad?.txt' : 'docs.GOOD/bad?.txt'
  const result = await admitted(upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(), on_error: { invalid_name: 'sanitize' },
    entries: [{ path, destination_id: 3, selection_root, size: 10 }] }))
  expect(result.accepted).toMatchObject([{ path: path.replace('?', '_') }])
  expect(session.intent).toMatchObject({ target_parent_id: folder ? 4 : 3, target_access: 'private' })
})

it('still raises a name conflict when the folder root is taken by a file', async () => {
  const error = await begin_upload_batch(7, upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(),
    entries: [{ path: 'existing.txt/new.txt', selection_root: 'existing.txt', size: 10 }] })).catch(error => error)
  expect(error.public_data.details.items).toEqual([expect.objectContaining({ category: 'name_conflict' })])
  expect(boundary.execute.mock.calls.some(([sql]) => sql.startsWith('INSERT INTO content_transfer_sessions'))).toBe(false)
})

it('reports every faulty file of a folder upload without its unaffected siblings', async () => {
  const entries = ['ok.txt', 'A.txt', 'a.txt', 'bad:name.txt'].map(name => ({ path: `album/${name}`, selection_root: 'album', size: 10 }))
  const error = await begin_upload_batch(7, upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(), entries })).catch(error => error)
  const details = error.public_data.details
  expect(details.items.map((item: { target: string, category: string, group: string }) => [item.target, item.category, item.group]))
    .toEqual([['album/a.txt', 'name_conflict', 'album'], ['album/bad:name.txt', 'invalid_name', 'album']])
  // A member file is renumbered on its own; an invalid name has nothing to number.
  expect(details.items.map((item: { category: string, allowed: string[] }) => [item.category, item.allowed.includes('suffix')]))
    .toEqual([['name_conflict', true], ['invalid_name', false]])
  expect(details).not.toHaveProperty('group_targets')
  expect(boundary.execute.mock.calls.some(([sql]) => sql.startsWith('INSERT INTO content_transfer_sessions'))).toBe(false)
})

it('renumbers only the colliding member of a folder merged into an existing same-named folder', async () => {
  rows.push({ ... rows[0]!, id: 3, parent_id: 1, name: 'album', name_key: 'album', file_name: 'album' },
    { ... rows[1]!, id: 4, parent_id: 3, name: 'a.txt', name_key: 'a.txt', file_name: 'album/a.txt' })
  const batch = upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(), on_error: { by_item: {} },
    entries: ['a.txt', 'b.txt'].map(name => ({ path: `album/${name}`, selection_root: 'album', size: 10 })) })
  const error = await begin_upload_batch(7, batch).catch(error => error)
  const issues = error.public_data.details.items
  expect(issues).toEqual([expect.objectContaining({ target: 'album/a.txt', category: 'name_conflict', group: 'album', item: 0 })])
  expect(issues[0].allowed).toEqual(['fail', 'skip', 'suffix'])
  batch.on_error = apply_resolution_choices(batch.on_error, issues, error_policy_schema.parse({ name_conflict: 'suffix' }))
  batch.request_id = crypto.randomUUID()
  const result = await admitted(batch)
  expect(result.accepted.map(entry => entry.path)).toEqual(['album/a_1.txt', 'album/b.txt'])
  expect(session.intent).toMatchObject({ target_path: 'album/b.txt', target_parent_id: 3 })
})

it('finishes a sanitized collision without applying a sibling’s suffix choice to it', async () => {
  rows.push({ ... rows[0]!, id: 3, parent_id: 1, name: 'album', name_key: 'album', file_name: 'album' },
    { ... rows[1]!, id: 4, parent_id: 3, name: 'bad_.txt', name_key: 'bad_.txt', file_name: 'album/bad_.txt' })
  const batch = upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(), on_error: { by_item: {} },
    entries: [{ path: 'album/bad?.txt', selection_root: 'album', size: 10 }, { path: 'existing.txt', size: 10 }] })
  const retry = async (choices: Partial<ErrorPolicy>) => {
    const error = await begin_upload_batch(7, batch).catch(error => error)
    expect(error.public_data.code).toBe('BATCH_REJECTED')
    const issues = error.public_data.details.items
    batch.on_error = apply_resolution_choices(batch.on_error, issues, error_policy_schema.parse(choices))
    batch.request_id = crypto.randomUUID()
    return issues
  }
  expect(await retry({ invalid_name: 'sanitize', name_conflict: 'suffix' })).toMatchObject([
    { target: 'album/bad?.txt', category: 'invalid_name' }, { target: 'existing.txt', category: 'name_conflict' },
  ])
  expect(await retry({ name_conflict: 'suffix' })).toMatchObject([{ target: 'album/bad_.txt', category: 'name_conflict', item: 0 }])
  const result = await begin_upload_batch(7, batch)
  expect(result.accepted.map(entry => entry.path)).toEqual(['album/bad__1.txt', 'existing_1.txt'])
})

it('skips the whole folder only when every problem is set to skip', async () => {
  const entries = ['A.txt', 'a.txt', 'bad:name.txt'].map(name => ({ path: `album/${name}`, selection_root: 'album', size: 10 }))
  const partial = upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(), on_error: { name_conflict: 'skip' }, entries })
  await expect(begin_upload_batch(7, partial)).rejects.toMatchObject({ public_data: { code: 'BATCH_REJECTED' } })
  const result = await begin_upload_batch(7, upload_batch_schema.parse({ ... partial, request_id: crypto.randomUUID(), on_error: { name_conflict: 'skip', invalid_name: 'skip' } }))
  expect(result.accepted).toEqual([])
  expect(result.skipped.map(item => item.target)).toEqual(['album'])
})

it.each([true, false])('rechecks permission after sanitizing a name into an ACL declaration (permission=%s)', async (allowed) => {
  admin = allowed
  const input = upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(), on_error: { invalid_name: 'sanitize' },
    entries: [{ path: 'secret.good.', size: 10 }] })
  if (! allowed) {
    await expect(begin_upload_batch(7, input)).rejects.toMatchObject({ statusCode: 403 })
    expect(boundary.execute.mock.calls.some(([sql]) => sql.startsWith('INSERT INTO content_transfer_sessions'))).toBe(false)
  }
  else {
    await admitted(input)
    expect(session.intent).toMatchObject({ target_path: 'secret.good', target_access: 'private' })
  }
})

it('refuses publication if a parent acquired private access after admission', async () => {
  rows.push({ ... rows[0]!, id: 3, parent_id: 1, name: 'private.good', name_key: 'private.good', file_name: 'private.good' })
  session.intent.target_parent_id = 3
  session.intent.target_path = 'formerly-public/new.txt'
  await expect(adopt_upload_session(session_id, 7)).rejects.toMatchObject({ statusCode: 409 })
  expect(rows.some(row => row.object_key === 'new-key')).toBe(false)
})

it.each(['keep', 'discard'] as const)('rejects obsolete %s choices before admitting a replacement', async (choice) => {
  Object.assign(rows[1]!, { display_key: 'source.webp', fallback_key: 'source.jpg', image_revision: 1, link_version_seed: 1 })
  const input = upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(), entries: [{
    path: 'existing.txt', purpose: 'replace', source: { id: 2, version: node_version(rows, rows[1]!) },
    original_name: 'replacement.gif', content_type: 'image/gif', size: 10,
  }] })
  expect(upload_batch_schema.safeParse({ ... input, on_error: { ... input.on_error, redacted: choice } }).success).toBe(false)
  expect(upload_batch_schema.safeParse({ ... input, entries: [{ ... input.entries[0], replacement: input.entries[0]!.source }] }).success).toBe(false)
  await begin_upload_batch(7, input)
  expect(session.intent).not.toHaveProperty('redacted_policy')
})

it.each([
  ['Animation.GIF', 'image/gif', 'public'],
  ['Vector.SVG', 'image/svg+xml', 'public'],
  ['Icon.ICO', '', 'public'],
  ['Scan.TIFF', 'image/tiff', 'public'],
  ['Picture.weird', 'image/x-other', 'public'],
  ['Secret.GIF', 'image/gif', 'private'],
])('admits and publishes %s as unchanged original bytes without an image job', async (original, mime, access) => {
  const result = await admitted(upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(),
    entries: [{ path: original, original_name: original, content_type: mime, access, size: 10 }] }))
  expect(session.intent.image).toBeUndefined()
  expect(session.intent).not.toHaveProperty('sha256')
  session.status = 'verifying'
  session.result = { key: 'original-bytes', etag: 'original-etag', oss_version_id: 'original-version', size: 10 }
  const published = await adopt_upload_session(result.accepted[0]!.session_id, 7)
  expect(published).toHaveProperty('workspace.namespace_revision', story.namespace_revision)
  expect(published).toHaveProperty('workspace.viewer_key', '7:true')
  expect(published.workspace.nodes?.find(node => node.id === published.attachment_id)?.attachment).toEqual(published.attachment)
  expect(published.attachment).toMatchObject({ mime_type: mime || 'image/x-icon', is_image: true, is_private: access === 'private', file_size: 10 })
  expect(published.attachment?.image).toBeUndefined()
  expect(rows.find(row => row.id === published.attachment_id)?.object_key).toBe('original-bytes')
  expect(boundary.execute.mock.calls.some(([sql]) => sql.startsWith('INSERT IGNORE INTO content_image_jobs'))).toBe(false)
})

it.each([
  ['image/jpeg', 'Selected.GIF', 'image/gif'],
  ['image/gif', 'Selected.PNG', 'image/png'],
  ['', 'Selected.WebP', 'image/webp'],
  ['', 'Selected.PNG', 'image/png'],
])('uses the selected %s file rather than a replacement target suffix', async (declared, original, expected) => {
  const result = await begin_upload_batch(7, upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(),
    entries: [{ path: 'Retained.GIF', original_name: original, content_type: declared, size: 10 }] }))
  const mime = declared || expected
  expect(result.accepted).toHaveLength(1)
  expect(session.intent.mime_type).toBe(mime)
  // Explicit MIME wins; the retained logical name is never another signal.
  expect(!! session.intent.image).toBe(mime !== 'image/gif')
})

it.each([
  ['copy.jpg', 'INVALID_IMAGE_COPY_NAME'], ['copy', 'INVALID_IMAGE_COPY_NAME'],
  ['.webp', 'INVALID_NAME'], ['copy.svg', 'INVALID_IMAGE_COPY_NAME'],
])('rejects an edited copy target without a fixed WebP extension: %s', async (path, code) => {
  Object.assign(rows[1]!, { display_key: 'source.webp', fallback_key: 'source.jpg', image_revision: 1 })
  const source = { id: 2, version: node_version(rows, rows[1]!) }
  await expect(begin_upload_batch(7, upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(),
    entries: [{ path, original_name: 'edited.png', content_type: 'image/png', image_mode: 'copy', source, size: 10 }] })))
    .rejects.toMatchObject({ statusCode: 409, public_data: { details: { items: [expect.objectContaining({ code })] } } })
  expect(boundary.execute.mock.calls.some(([sql]) => sql.startsWith('INSERT INTO content_transfer_sessions'))).toBe(false)
})

it('admits an edited WebP copy while retaining PNG as its temporary pixel input', async () => {
  Object.assign(rows[1]!, { display_key: 'source.webp', fallback_key: 'source.jpg', image_revision: 1 })
  const source = { id: 2, version: node_version(rows, rows[1]!) }
  const result = await begin_upload_batch(7, upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(),
    entries: [{ path: '副本.WebP', original_name: 'edited.png', content_type: 'image/png', image_mode: 'copy', source, size: 10 }] }))
  expect(result.accepted[0]?.path).toBe('副本.webp')
  expect(result.sessions[0]).not.toHaveProperty('image_overwrite')
  expect(session.intent.image).toMatchObject({ mode: 'copy', original_mime: 'image/png', original_name: 'edited.png' })
})

it.each([
  ['Photo.JPG.GOOD', 'Photo.JPG.GOOD', true],
  ['Photo.JPG.GOOD', 'photo.jpg', true],
  ['Photo.JPG', 'photo.jpg', false],
  ['vault.good/Photo.PNG', 'vault.good/photo.png', true],
  ['vault.good/Photo.PNG', 'vault.good/Photo.PNG', false],
  ['legacy.jpg', 'legacy.jpg', true],
])('keeps overwrite source %s exactly when the request names %s (private=%s)', async (source_path, request_path, is_private) => {
  const source_name = source_path.split('/').at(- 1)!
  Object.assign(rows[1]!, { name: source_name, name_key: source_name.toLowerCase(), file_name: source_path, is_private: Number(is_private),
    display_key: 'source.webp', fallback_key: 'source.jpg', original_key: 'original-key', image_revision: 1 })
  if (source_path.includes('/')) {
    rows.push({ ... rows[0]!, id: 3, parent_id: 1, name: 'vault.good', name_key: 'vault.good', file_name: 'vault.good', is_private: 1 })
    rows[1]!.parent_id = 3
  }
  if (source_path.toLowerCase().endsWith('.good') || ! is_private) {
    const twin_path = source_path.toLowerCase().endsWith('.good') ? source_path.slice(0, - 5) : `${source_path}.good`
    const twin_name = twin_path.split('/').at(- 1)!
    rows.push({ ... rows[1]!, id: 4, name: twin_name, name_key: twin_name.toLowerCase(), file_name: twin_path, is_private: is_private ? 0 : 1 })
  }
  const before = structuredClone(rows)
  const source = { id: 2, version: node_version(rows, rows[1]!) }
  const result = await begin_upload_batch(7, upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(),
    on_error: { name_conflict: 'suffix', reserved: 'suffix', invalid_name: 'sanitize' },
    entries: [{ path: request_path, destination_id: rows[1]!.parent_id, purpose: 'replace', image_mode: 'overwrite', source, access: is_private ? 'public' : 'private',
      original_name: 'edited.png', content_type: 'image/png', size: 10 }] }))
  expect(result.accepted).toMatchObject([{ path: source_path }])
  expect(result.sessions[0]).toHaveProperty('image_overwrite', true)
  expect(result.renamed).toEqual([])
  expect(session.intent).toMatchObject({ target_path: source_path, target_name: source_name, target_parent_id: rows[1]!.parent_id,
    target_access: is_private ? 'private' : 'public', image: { mode: 'overwrite', source: { id: 2, is_private } } })
  expect(rows).toEqual(before)
})

it('rejects an overwrite rename even when automatic name resolution was selected', async () => {
  Object.assign(rows[1]!, { display_key: 'source.webp', image_revision: 1 })
  await expect(begin_upload_batch(7, upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(),
    on_error: { name_conflict: 'suffix', invalid_name: 'sanitize' },
    entries: [{ path: 'renamed.jpg', purpose: 'replace', image_mode: 'overwrite',
      source: { id: 2, version: node_version(rows, rows[1]!) }, original_name: 'edited.png', size: 10 }] })))
    .rejects.toMatchObject({ public_data: { code: 'BATCH_REJECTED', details: { items: [expect.objectContaining({ code: 'INVALID_IMAGE_EDIT' })] } } })
  expect(boundary.execute.mock.calls.some(([sql]) => sql.startsWith('INSERT INTO content_transfer_sessions'))).toBe(false)
})

it('keeps a reserved overwrite target fixed instead of adding an automatic suffix', async () => {
  Object.assign(rows[1]!, { display_key: 'source.webp', image_revision: 1 })
  const execute = boundary.execute.getMockImplementation()!
  boundary.execute.mockImplementation(async (sql: string, args: unknown[] = []) => {
    if (sql.includes('FROM content_transfer_sessions') && sql.includes('expires_at > CURRENT_TIMESTAMP'))
      return [[{ id: 'foreign', target_path: 'existing.txt', source_attachment_id: null, intent: { purpose: 'create' } }]]
    return execute(sql, args)
  })
  await expect(begin_upload_batch(7, upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(), on_error: { reserved: 'suffix' },
    entries: [{ path: 'existing.txt', purpose: 'replace', image_mode: 'overwrite', source: { id: 2, version: node_version(rows, rows[1]!) }, original_name: 'edited.png', size: 10 }] })))
    .rejects.toMatchObject({ public_data: { code: 'BATCH_REJECTED', details: { items: [expect.objectContaining({ code: 'UPLOAD_RESERVED', target: 'existing.txt', allowed: ['fail', 'skip'] })] } } })
  expect(boundary.execute.mock.calls.some(([sql]) => sql.startsWith('INSERT INTO content_transfer_sessions'))).toBe(false)
})

it('inherits private access when a public 删减版 is copied beside itself in a private folder', async () => {
  rows.push({ ... rows[0]!, id: 3, parent_id: 1, name: 'vault.good', name_key: 'vault.good', file_name: 'vault.good', is_private: 1 })
  Object.assign(rows[1]!, { parent_id: 3, name: 'photo.jpg', name_key: 'photo.jpg', file_name: 'vault.good/photo.jpg', is_private: 0,
    display_key: 'source.webp', image_revision: 1 })
  rows.push({ ... rows[1]!, id: 4, name: 'photo.jpg.good', name_key: 'photo.jpg.good', file_name: 'vault.good/photo.jpg.good', is_private: 1 })
  const result = await begin_upload_batch(7, upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(), entries: [{
    path: 'vault.good/copy.webp', destination_id: 3, original_name: 'edited.png', content_type: 'image/png', image_mode: 'copy',
    source: { id: 2, version: node_version(rows, rows[1]!) }, size: 10,
  }] }))
  expect(result.accepted).toMatchObject([{ path: 'vault.good/copy.webp' }])
  expect(result.sessions[0]).toHaveProperty('image_save_as', true)
  expect(session.intent).toMatchObject({ target_access: 'private', image: { mode: 'copy', source: { is_private: false } } })
  expect(session.intent.image).not.toHaveProperty('redaction')
})

it('confirms a private replacement becoming another file’s public 删减版 before adopting it', async () => {
  Object.assign(rows[1]!, { name: 'a.txt.good', name_key: 'a.txt.good', file_name: 'a.txt.good', is_private: 1 })
  rows.push({ ... rows[1]!, id: 3, name: 'b.txt.good', name_key: 'b.txt.good', file_name: 'b.txt.good', object_key: 'other' })
  const source = { id: 2, version: node_version(rows, rows[1]!) }
  const input = upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(), entries: [{
    path: 'b.txt', purpose: 'replace', original_name: 'b.txt', content_type: 'text/plain', source, size: 10,
  }] })
  const error = await begin_upload_batch(7, input).catch(error => error)
  expect(error.public_data).toMatchObject({ code: 'PRIVACY_CONFIRMATION', details: { total: 1, changes: [
    { path: 'b.txt', from: { private: true, redaction: false }, to: { private: false, redaction: true } },
  ] } })
  const accepted = await begin_upload_batch(7, { ... input, request_id: crypto.randomUUID(), privacy_digest: error.public_data.details.digest })
  expect(session.intent).toMatchObject({ target_path: 'b.txt', target_access: 'public' })
  session.status = 'verifying'
  session.result = { key: 'replacement-txt', etag: 'v2', oss_version_id: 'oss-v2', size: 10 }
  const published = await adopt_upload_session(accepted.accepted[0]!.session_id, 7)
  expect(published.attachment).toMatchObject({ file_name: 'b.txt', is_private: false })
})

it('keeps a private replacement private when its old name is the only matching redaction source', async () => {
  Object.assign(rows[1]!, { name: 'photo.gif.good', name_key: 'photo.gif.good', file_name: 'photo.gif.good', is_private: 1 })
  const source = { id: 2, version: node_version(rows, rows[1]!) }
  const result = await begin_upload_batch(7, upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(), entries: [{
    path: 'photo.gif', purpose: 'replace', original_name: 'selected.gif', content_type: 'image/gif', source, size: 10,
  }] }))
  expect(result.accepted).toMatchObject([{ path: 'photo.gif.good' }])
  expect(result.sessions[0]).not.toHaveProperty('image_overwrite')
  expect(session.intent).toMatchObject({ target_path: 'photo.gif.good', target_access: 'private' })
  session.status = 'verifying'
  session.result = { key: 'replacement-gif', etag: 'v2', oss_version_id: 'oss-v2', size: 10 }
  const published = await adopt_upload_session(result.accepted[0]!.session_id, 7)
  expect(published.attachment).toMatchObject({ file_name: 'photo.gif.good', is_private: true })
  expect(rows.find(row => row.id === published.attachment_id)?.object_key).toBe('replacement-gif')
})

it('admits a public 删减版 named after its private source, keeping the source extension', async () => {
  Object.assign(rows[1]!, { name: 'photo.jpg.good', name_key: 'photo.jpg.good', file_name: 'photo.jpg.good', is_private: 1, display_key: 'source.webp', fallback_key: 'source.jpg', image_revision: 1 })
  const source = { id: 2, version: node_version(rows, rows[1]!) }
  const input = upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(),
    entries: [{ path: 'photo.jpg', original_name: 'edited.png', content_type: 'image/png', image_mode: 'copy', source, size: 10 }] })
  const error = await begin_upload_batch(7, input).catch(error => error)
  expect(error.public_data).toMatchObject({ code: 'PRIVACY_CONFIRMATION', details: { total: 1, changes: [
    { path: 'photo.jpg', is_folder: false, from: { private: false, redaction: false }, to: { private: false, redaction: true } },
  ] } })
  expect(boundary.execute.mock.calls.some(([sql]) => sql.startsWith('INSERT INTO content_transfer_sessions'))).toBe(true)
  expect(rows).toHaveLength(2)
  await expect(begin_upload_batch(7, { ... input, request_id: crypto.randomUUID(), privacy_digest: 'f'.repeat(64) }))
    .rejects.toMatchObject({ public_data: { code: 'PRIVACY_CONFIRMATION' } })
  const result = await begin_upload_batch(7, { ... input, request_id: crypto.randomUUID(), privacy_digest: error.public_data.details.digest })
  expect(result.accepted[0]?.path).toBe('photo.jpg')
  expect(session.intent).toMatchObject({ target_access: 'public', image: { mode: 'copy', redaction: true } })
})

function explicit_redaction_entry() {
  rows.push({ ... rows[0]!, id: 3, parent_id: 1, name: 'vault.good', name_key: 'vault.good', file_name: 'vault.good', is_private: 1 })
  Object.assign(rows[1]!, { parent_id: 3, name: 'photo.jpg.good', name_key: 'photo.jpg.good', file_name: 'vault.good/photo.jpg.good',
    is_private: 1, display_key: 'source.webp', fallback_key: 'source.jpg', original_key: 'original-key', image_revision: 1 })
  return {
    path: 'vault.good/photo.jpg', destination_id: 3, original_name: 'edited.png', content_type: 'image/png', image_mode: 'copy',
    save_as_redaction: true, source: { id: 2, version: node_version(rows, rows[1]!) }, size: 10,
  }
}

it('admits an explicit 删减版 inside a private folder without a second confirmation', async () => {
  const entry = explicit_redaction_entry()
  const original = structuredClone(rows)
  const result = await begin_upload_batch(7, upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(), entries: [entry] }))

  expect(result.accepted).toMatchObject([{ path: entry.path }])
  expect(result.sessions[0]).toHaveProperty('image_save_as', true)
  expect(session.intent).toMatchObject({ target_path: entry.path, target_name: 'photo.jpg', target_parent_id: 3,
    target_access: 'public', purpose: 'create', image: { mode: 'copy', redaction: true, source: { id: 2, is_private: true } } })
  expect(session.intent).not.toHaveProperty('replacement')
  expect(rows).toEqual(original)
})

it('still confirms unrelated privacy changes in a batch with an explicit 删减版', async () => {
  const entry = explicit_redaction_entry()
  const other = { ... rows[1]!, id: 4, name: 'other.webp.good', name_key: 'other.webp.good', file_name: 'vault.good/other.webp.good' }
  rows.push(other)
  const input = upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(), entries: [
    entry,
    { path: 'vault.good/other.webp', destination_id: 3, original_name: 'edited.png', content_type: 'image/png', image_mode: 'copy',
      source: { id: other.id, version: node_version(rows, other) }, size: 10 },
    { path: 'notes.txt.good', size: 10 },
  ] })
  const error = await begin_upload_batch(7, input).catch(error => error)
  expect(error.public_data).toMatchObject({ code: 'PRIVACY_CONFIRMATION', details: { total: 2, changes: [
    { path: 'notes.txt.good', is_folder: false, from: { private: false, redaction: false }, to: { private: true, redaction: false } },
    { path: 'vault.good/other.webp', is_folder: false, from: { private: true, redaction: false }, to: { private: false, redaction: true } },
  ] } })
  expect(boundary.publish).not.toHaveBeenCalled()
  const result = await begin_upload_batch(7, { ... input, request_id: crypto.randomUUID(), privacy_digest: error.public_data.details.digest })
  expect(result.accepted.map(item => item.path)).toEqual(['vault.good/photo.jpg', 'vault.good/other.webp', 'notes.txt.good'])
})

it.each(['vault.good/other.webp', 'vault.good/arbitrary.webp'])('rejects an explicit 删减版 at a different target: %s', async (path) => {
  const entry = explicit_redaction_entry()
  rows.push({ ... rows[1]!, id: 4, name: 'other.webp.good', name_key: 'other.webp.good', file_name: 'vault.good/other.webp.good' })
  await expect(begin_upload_batch(7, upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(), entries: [{ ... entry, path }] })))
    .rejects.toMatchObject({ statusCode: 409, public_data: { code: 'BATCH_REJECTED', details: { items: [expect.objectContaining({ code: 'INVALID_REDACTION' })] } } })
  expect(boundary.execute.mock.calls.some(([sql]) => sql.startsWith('INSERT INTO content_transfer_sessions'))).toBe(false)
})

it.each([false, true])('recomputes privacy after numbering an explicit 删减版 (numbered path has a private peer: %s)', async (has_peer) => {
  const entry = explicit_redaction_entry()
  rows.push({ ... rows[1]!, id: 4, name: 'photo.jpg', name_key: 'photo.jpg', file_name: entry.path, is_private: 0 })
  if (has_peer)
    rows.push({ ... rows[1]!, id: 5, name: 'photo_1.jpg.good', name_key: 'photo_1.jpg.good', file_name: 'vault.good/photo_1.jpg.good' })
  const input = upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(), entries: [entry] })
  await expect(begin_upload_batch(7, input)).rejects.toMatchObject({
    public_data: { code: 'BATCH_REJECTED', details: { items: [expect.objectContaining({ code: 'NAME_TAKEN' })] } },
  })

  const numbered = { ... input, request_id: crypto.randomUUID(), on_error: { ... input.on_error, name_conflict: 'suffix' as const } }
  if (has_peer) {
    await expect(begin_upload_batch(7, numbered)).rejects.toMatchObject({
      public_data: { code: 'PRIVACY_CONFIRMATION', details: { total: 1, changes: [
        { path: 'vault.good/photo_1.jpg', is_folder: false, from: { private: true, redaction: false }, to: { private: false, redaction: true } },
      ] } },
    })
  }
  else {
    const result = await begin_upload_batch(7, numbered)
    expect(result.accepted).toMatchObject([{ path: 'vault.good/photo_1.jpg' }])
    expect(result.renamed).toMatchObject([{ from: entry.path, to: 'vault.good/photo_1.jpg', via: 'suffix' }])
    expect(session.intent).toMatchObject({ target_access: 'private', image: { mode: 'copy', source: { id: 2, is_private: true } } })
    expect(session.intent.image).not.toHaveProperty('redaction')
  }
})

it('normalizes the selected MIME and falls back to its original extension for invalid or generic declarations', () => {
  expect(upload_content_mime({ path: 'kept.jpg', original_name: 'new.SVG', content_type: 'IMAGE/SVG+XML; charset=utf-8' })).toBe('image/svg+xml')
  expect(upload_content_mime({ path: 'kept.jpg', original_name: 'new.GIF', content_type: 'application/octet-stream' })).toBe('image/gif')
  expect(upload_content_mime({ path: 'kept.jpg', original_name: 'new.GIF', content_type: 'image/png\r\nX-Fake: yes' })).toBe('image/gif')
})

it.each([undefined, 'redacted'] as const)('refuses fresh legacy redaction admission with image mode %s', async (image_mode) => {
  Object.assign(rows[1]!, { name: 'Kept.jpg.good', file_name: 'Kept.jpg.good', name_key: 'kept.jpg.good', is_private: 1, mime_type: 'image/jpeg', image_revision: 1, display_key: 'private-webp' })
  const source = { id: 2, version: node_version(rows, rows[1]!) }
  expect(upload_batch_schema.safeParse({ scope_id: 1, request_id: crypto.randomUUID(),
    entries: [{ path: 'Kept.jpg', original_name: 'edited.png', content_type: 'image/png', purpose: 'redact', image_mode, source, size: 10 }] }).success).toBe(false)
  expect(boundary.execute.mock.calls.some(([sql]) => sql.startsWith('INSERT INTO content_transfer_sessions'))).toBe(false)
})

it.each([
  ['Existing.GIF', 'image/gif'],
  ['Selected.GIF', 'image/gif'],
  ['Existing.SVG', 'image/svg+xml'],
])('replaces a processed image at %s using the selected file MIME %s without reencoding', async (path, mime) => {
  Object.assign(rows[1]!, { name: 'Existing.JPG', name_key: 'existing.jpg', file_name: 'Existing.JPG', mime_type: 'image/webp',
    object_key: 'old-webp', display_key: 'old-webp', fallback_key: 'old-jpeg', original_key: 'old-original', image_revision: 1, image_metadata: { width: 10, height: 10 } })
  const source = { id: 2, version: node_version(rows, rows[1]!) }
  const original = mime === 'image/gif' ? 'Selected.GIF' : 'Selected.SVG'
  const result = await begin_upload_batch(7, upload_batch_schema.parse({ scope_id: 1, request_id: crypto.randomUUID(),
    entries: [{ path, original_name: original, content_type: mime, purpose: 'replace', source, size: 10 }] }))
  expect(session.intent.image).toBeUndefined()
  session.status = 'verifying'
  session.result = { key: 'raw-selected-file', etag: 'raw-etag', oss_version_id: 'raw-version', size: 10 }
  const published = await adopt_upload_session(result.accepted[0]!.session_id, 7)
  expect(published.attachment_id).toBe(2)
  expect(published.attachment).toMatchObject({ file_name: path.replace(/\.[^.]+$/, extension => extension.toLowerCase()), mime_type: mime, is_image: true })
  expect(published.attachment?.image).toBeUndefined()
  expect(rows[1]).toMatchObject({ object_key: 'raw-selected-file', display_key: null, fallback_key: null, original_key: null, image_metadata: null })
  const retired = boundary.execute.mock.calls.filter(([sql]) => sql.startsWith('INSERT IGNORE INTO content_object_retirements')).map(([, args]) => args[0])
  expect(retired).toEqual(expect.arrayContaining(['old-webp', 'old-jpeg', 'old-original']))
})

it.each([false, true])('publishes exactly the affected projections and replays the durable receipt (cover=%s)', async (cover) => {
  if (cover) {
    story.cover = 'att-id://2'
    story.cover_version = 'v1'
    session.intent = { ... session.intent, purpose: 'replace', target_path: 'existing.txt', target_name: 'existing.txt', source: { id: 2, version: node_version(rows, rows[1]!) } }
  }
  const result = await adopt_upload_session(session_id, 7)
  const expected = ['content_attachments:1', `content_upload_session:${session_id}`, 'content_uploads:1', ... (cover ? ['content_stories:all', 'content_story:1'] : [])].sort()
  expect(resources()).toEqual(expected)
  expect(result.attachment_id).toBe(cover ? 2 : 3)
  expect(result).not.toHaveProperty('refresh')
  expect(session.result).toMatchObject({ attachment_id: result.attachment_id, object_key: 'new-key', version: 'v2',
    refresh: { attachments: true, ... (cover ? { story: true, stories: true } : {}) } })
  const receipt = structuredClone(session.result)
  const adoption_write = boundary.execute.mock.calls.findIndex(([sql]) => sql.startsWith('UPDATE content_transfer_sessions SET status'))
  const adoption_commit = boundary.commit.mock.invocationCallOrder.find(order => order > boundary.execute.mock.invocationCallOrder[adoption_write]!)
  expect(adoption_commit).toBeLessThan(boundary.publish.mock.invocationCallOrder[0]!)
  const writes = boundary.execute.mock.calls.filter(([sql]) => sql.startsWith('INSERT INTO content_attachments') || sql.startsWith('UPDATE content_attachments')).length
  boundary.publish.mockClear()
  expect((await adopt_upload_session(session_id, 7)).attachment_id).toBe(result.attachment_id)
  expect(session.result).toEqual(receipt)
  expect(resources()).toEqual(expected)
  expect(boundary.execute.mock.calls.filter(([sql]) => sql.startsWith('INSERT INTO content_attachments') || sql.startsWith('UPDATE content_attachments'))).toHaveLength(writes)
  expect(boundary.storage.mock.results.every(result => result.value === undefined)).toBe(true)
})

it('replays publication with the current namespace after a later deletion', async () => {
  const first = await adopt_upload_session(session_id, 7)
  rows = rows.filter(row => Number(row.id) !== first.attachment_id)
  story.namespace_revision ++
  const replay = await adopt_upload_session(session_id, 7)
  expect(replay.attachment_id).toBe(first.attachment_id)
  expect(replay.attachment).toBeNull()
  expect(replay.workspace.namespace_revision).toBe(story.namespace_revision)
  expect(replay.workspace.nodes?.some(node => node.id === first.attachment_id)).toBe(false)
})

it('returns authorized reservation summaries through the real list API without foreign upload sessions', async () => {
  const original = boundary.execute.getMockImplementation()!
  boundary.execute.mockImplementation(async (sql: string, args: unknown[] = []) => {
    if (sql.startsWith('SELECT id FROM content_transfer_sessions'))
      return [[]]
    if (sql.startsWith('SELECT id, target_parent_id')) {
      return [[{ id: 'foreign', target_parent_id: 1, target_path: 'remote.txt', source_attachment_id: 2, replacement_attachment_id: null,
        actor_id: 99, active_attempt_id: 'secret-attempt', expected_size: 100 }]]
    }
    return original(sql, args)
  })
  expect(await list_upload_sessions(1, 7)).toEqual({ sessions: [], reservations: [{ id: 'foreign', path: 'remote.txt', parent_id: 1, source_id: 2 }] })
})

it('rejects retired intent before replaying a completed upload', async () => {
  session.status = 'completed'
  Object.assign(session.intent, { purpose: 'redact', redacted_policy: 'keep' })
  session.result = { attachment_id: 2, object_key: 'old-key', version: 'v1', refresh: { attachments: true } }
  await expect(operate_upload_session('get', session_id, 7)).rejects.toMatchObject({ statusCode: 409 })
  await expect(adopt_upload_session(session_id, 7)).rejects.toMatchObject({ statusCode: 409 })
  expect(resources()).toEqual([])
})

it('reads and replays an expired completed upload with a current receipt', async () => {
  session.status = 'completed'
  session.remaining_seconds = 0
  session.result = { attachment_id: 2, object_key: 'old-key', version: 'v1', refresh: { attachments: true } }
  await expect(operate_upload_session('get', session_id, 7)).resolves.toMatchObject({ status: 'completed', completion: { attachment_id: 2 } })
  expect(resources()).toEqual([])

  const replay = await adopt_upload_session(session_id, 7)
  expect(replay.attachment_id).toBe(2)
  expect(replay).not.toHaveProperty('object_key')
  expect(replay).not.toHaveProperty('refresh')
  expect(resources()).toEqual(['content_attachments:1', `content_upload_session:${session_id}`, 'content_uploads:1'])
  expect(boundary.execute.mock.calls.some(([sql]) => /^(?:INSERT INTO|UPDATE) content_attachments/.test(sql))).toBe(false)
})

it('rejects a retired upload object through the real publication entry without writing or notifying', async () => {
  const execute = boundary.execute.getMockImplementation()!
  boundary.execute.mockImplementation((sql: string, args: unknown[] = []) => sql.includes('FROM content_object_retirements')
    ? Promise.resolve([[{ object_key: 'new-key' }]])
    : execute(sql, args))
  await expect(adopt_upload_session(session_id, 7)).rejects.toMatchObject({ statusCode: 409 })
  expect(boundary.rollback).toHaveBeenCalled()
  expect(boundary.publish).not.toHaveBeenCalled()
  expect(boundary.execute.mock.calls.some(([sql]) => sql.startsWith('INSERT INTO content_attachments') || sql.startsWith('UPDATE content_attachments'))).toBe(false)
})

it('does not emit publication events if its transaction fails', async () => {
  // The first commit is the pre-publication state read; the second is adoption.
  boundary.commit.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('commit failed'))
  await expect(adopt_upload_session(session_id, 7)).rejects.toThrow('commit failed')
  expect(boundary.publish).not.toHaveBeenCalled()
})

it.each(['new.txt', 'folder/new.txt'])('only refreshes created directories and upload state at admission: %s', async (path) => {
  const batch = upload_batch_schema.parse({ request_id: crypto.randomUUID(), scope_id: 1, entries: [{ path, selection_root: path.includes('/') ? 'folder' : undefined, size: 10 }] })
  const result = await begin_upload_batch(7, batch)
  const expected = path.includes('/') ? ['content_attachments:1', 'content_uploads:1'] : ['content_uploads:1']
  expect(resources()).toEqual(expected)
  expect(result).not.toHaveProperty('refresh')
  expect(result.accepted).toHaveLength(1)
  const insert_count = boundary.execute.mock.calls.filter(([sql]) => sql.startsWith('INSERT INTO content_transfer_sessions')).length
  boundary.publish.mockClear()
  await begin_upload_batch(7, batch)
  expect(resources()).toEqual(expected)
  expect(boundary.execute.mock.calls.filter(([sql]) => sql.startsWith('INSERT INTO content_transfer_sessions'))).toHaveLength(insert_count)
})

it('does not notify an all-skipped admission or a rejected admission', async () => {
  const batch = upload_batch_schema.parse({ request_id: crypto.randomUUID(), scope_id: 1, entries: [{ path: 'existing.txt', size: 10 }] })
  await expect(begin_upload_batch(7, batch)).rejects.toMatchObject({ public_data: { code: 'BATCH_REJECTED' } })
  expect(boundary.publish).not.toHaveBeenCalled()
  const skipped = await begin_upload_batch(7, { ... batch, request_id: crypto.randomUUID(), on_error: { ... batch.on_error, name_conflict: 'skip' } })
  expect(skipped.accepted).toEqual([])
  expect(resources()).toEqual([])
})

it.each([
  ['Album.JPG/Photo.JPG', 'Album.JPG/Photo.jpg', 'public'],
  ['Album.JPG/Photo.PNG', 'Album.JPG/Photo.png.good', 'private'],
  ['Album.JPG/README', 'Album.JPG/README', 'public'],
] as const)('normalizes the direct API upload path %s before reserving it', async (path, expected, access) => {
  const batch = upload_batch_schema.parse({ request_id: crypto.randomUUID(), scope_id: 1,
    entries: [{ path, selection_root: 'Album.JPG', size: 10, access }] })
  const result = await admitted(batch)
  expect(result.accepted[0]?.path).toBe(expected)
  expect(session.intent).toMatchObject({ target_path: expected, target_name: expected.slice(expected.lastIndexOf('/') + 1) })
  expect(rows.some(row => row.is_folder && row.file_name === 'Album.JPG')).toBe(true)
})

it.each([['Existing.TXT', 'Existing.txt'], ['SelectedName.PDF', 'SelectedName.pdf']])('normalizes replacement %s at admission and publishes it with reference following', async (path, expected) => {
  Object.assign(rows[1]!, { name: 'Existing.TXT', file_name: 'Existing.TXT', name_key: 'existing.txt' })
  story.source = '<link-card src="att-id://2">file</link-card>'
  const batch = upload_batch_schema.parse({ request_id: crypto.randomUUID(), scope_id: 1,
    entries: [{ path, size: 10, purpose: 'replace', source: { id: 2, version: node_version(rows, rows[1]!) } }] })
  const result = await begin_upload_batch(7, batch)
  expect(result.accepted[0]?.path).toBe(expected)
  session.status = 'verifying'
  session.result = { key: 'new-key', etag: 'v2', oss_version_id: 'oss-v2', size: 10 }
  const receipt = await adopt_upload_session(session.id, 7)
  expect(receipt.attachment_id).toBe(2)
  expect(rows[1]?.file_name).toBe(expected)
  expect(story.source).toBe('<link-card src="att-id://2">file</link-card>')
})

it.each([['animated.webp', 'image/webp'], ['animated.png', 'image/png']])('keeps the verified %s original through the real image scanner and upload adopter', async (name, mime) => {
  const input = { key: `content/att/staging/${session.id}/${session.active_attempt_id}`, etag: 'animated-etag', version_id: 'input-v2', size: 10 }
  session.intent = { ... session.intent, target_name: name, target_path: name, mime_type: mime,
    image: { mode: 'upload', source: null, original_name: name, original_mime: mime } }
  session.result = { key: input.key, etag: input.etag, size: input.size, oss_version_id: input.version_id }
  const job = { id: 'd'.repeat(32), actor_id: 7, scope_id: 1, status: 'cancelled', error_code: 'image_animated_plain', result: null,
    intent: { scope_id: 1, actor_id: 7, ... session.intent.image, input, is_private: false } }
  const execute = boundary.execute.getMockImplementation()!
  boundary.execute.mockImplementation(async (sql: string, args: unknown[] = []) => {
    if (sql.includes('SELECT s.id, s.actor_id'))
      return [[{ id: session.id, actor_id: 7, scope_id: 1, job_id: job.id, image_status: job.status, image_epoch: 1 }]]
    if (sql.includes('FROM content_upload_images'))
      return [[structuredClone(job)]]
    if (sql.includes('FROM content_transfer_attempts'))
      return [[{ id: session.active_attempt_id, target_key: input.key, status: 'verified', cleanup_required: 0 }]]
    return execute(sql, args)
  })
  await sweep_content_images()
  expect(session.status).toBe('completed')
  expect(session.result).toMatchObject({ attachment_id: 3, object_key: input.key, version: input.etag, refresh: { attachments: true } })
  expect(rows[2]).toMatchObject({ object_key: input.key, version: input.etag, oss_version_id: input.version_id, mime_type: mime })
  expect(resources()).toEqual(['content_attachments:1', `content_upload_session:${session.id}`, 'content_uploads:1'])
  expect(boundary.execute.mock.calls.some(([sql]) => sql.startsWith('INSERT IGNORE INTO content_object_retirements'))).toBe(false)
  await expect(adopt_upload_session(session.id, 7)).resolves.toMatchObject({ attachment_id: 3 })
  expect(rows).toHaveLength(3)
})

it.each([false, true])('adopts a recovered ready image and publishes its exact receipt (cover=%s)', async (cover) => {
  const input = { key: 'content/att/input', etag: 'v2', version_id: 'input-v2', size: 10 }
  session.intent = { ... session.intent, target_name: 'new.png', target_path: 'new.png', image: { mode: 'upload', source: null, original_name: 'photo.png', original_mime: 'image/png' } }
  session.result = { ... input, oss_version_id: input.version_id }
  if (cover)
    story.cover = 'att-id://3'
  const job = { id: 'd'.repeat(32), status: 'ready', attachment_id: 0, active_attempt_id: 'e'.repeat(32),
    intent: { scope_id: 1, actor_id: 7, ... session.intent.image, is_private: false, input, profile_version: 3, processor: 'oss',
      profile: { maxInputBytes: 1000, maxPixels: 1000, webpQuality: 60, webpEffort: 0, jpegQuality: 85, jpegBackground: '#ffffff', lqipMaxDimension: 24, lqipQuality: 40, timeoutSeconds: 10 } },
    result: { display: { ... input, key: 'content/att/image.webp', etag: 'webp-v1' }, fallback: { ... input, key: 'content/att/image.jpg' },
      original: { ... input, key: `content/att/originals/${'d'.repeat(32)}/${'e'.repeat(32)}` }, width: 10, height: 10, lqip: '/9j/2Q==' },
  }
  const execute = boundary.execute.getMockImplementation()!
  boundary.execute.mockImplementation(async (sql: string, args: unknown[] = []) => {
    if (sql.includes('ORDER BY expires_at') || sql.includes('FROM content_image_attempts') || sql.includes('FROM content_transfer_attempts a'))
      return [[]]
    if (sql.includes('SELECT s.id, s.actor_id'))
      return [[{ id: session_id, actor_id: 7, scope_id: 1, job_id: job.id, image_status: 'ready', image_epoch: 1 }]]
    if (sql.includes('FROM content_image_jobs') || sql.includes('FROM content_upload_images'))
      return [[structuredClone(job)]]
    if (sql.includes('FROM content_attachments WHERE id = ?'))
      return [structuredClone(rows.filter(row => row.id === args[0]))]
    if (sql.startsWith('UPDATE content_attachments SET original_key')) {
      const [original_key, display_key, fallback_key, image_metadata, lqip, object_key, version, oss_version_id, file_size, attachment_id] = args
      Object.assign(rows.find(row => row.id === attachment_id)!, { original_key, display_key, fallback_key, image_revision: 1,
        image_metadata, lqip, object_key, version, oss_version_id, file_size, node_revision: 2 })
    }
    if (sql.startsWith('UPDATE content_image_jobs SET status'))
      Object.assign(job, { status: 'completed', attachment_id: args[0] })
    return execute(sql, args)
  })
  await sweep_content_images()
  const expected = ['content_attachments:1', `content_upload_session:${session_id}`, 'content_uploads:1', ... (cover ? ['content_stories:all', 'content_story:1'] : [])].sort()
  expect(resources()).toEqual(expected)
  expect(session.status).toBe('completed')
  expect(job.status).toBe('completed')
  expect(rows[2]).toMatchObject({ object_key: job.result.display.key, version: job.result.display.etag, image_revision: 1 })
  expect(session.result).toMatchObject({ object_key: job.result.display.key, refresh: { attachments: true, ... (cover ? { story: true, stories: true } : {}) } })
  boundary.publish.mockClear()
  await sweep_content_images()
  expect(resources()).toEqual(expected)
})
