import type { Connection } from 'mysql2/promise'
import { beforeEach, expect, it, vi } from 'vitest'

const boundary = vi.hoisted(() => ({ execute: vi.fn() }))
vi.mock('@config/loader', () => ({ runtime_config: () => ({ app: { auth: { jwt: { secret: 'workspace-sync-test-secret' } } } }) }))

// The change-to-resource mapping is the contract under test; only the outbox
// write is a boundary, so the real repository still records the refresh rows.
const { enqueue_workspace_change } = await import('./workspace-sync.service')
const connection = { execute: boundary.execute } as unknown as Pick<Connection, 'execute'>

const inserted = () => boundary.execute.mock.calls.filter(([sql]) => String(sql).startsWith('INSERT INTO content_sync_outbox'))
const resources = () => inserted().map(([, args]) => String(args[1]))

beforeEach(() => {
  vi.clearAllMocks()
  boundary.execute.mockResolvedValue([{ affectedRows: 1 }])
})

it('invalidates every projection when the receipt cannot name what changed', async () => {
  await enqueue_workspace_change(connection, 7)
  expect(resources().sort()).toEqual([
    'content_attachments:7',
    'content_stories:all',
    'content_story:7',
    'content_uploads:7',
  ])
})

it('maps each declared projection to its own resource', async () => {
  await enqueue_workspace_change(connection, 7, { attachments: true })
  await enqueue_workspace_change(connection, 7, { story: true })
  await enqueue_workspace_change(connection, 7, { stories: true })
  // The story list is global, so it never carries the scope.
  expect(resources()).toEqual(['content_attachments:7', 'content_story:7', 'content_stories:all'])
})

it('refreshes the upload state and every reserved session separately', async () => {
  await enqueue_workspace_change(connection, 7, { upload_sessions: ['session-a', 'session-b'] })
  expect(resources().sort()).toEqual([
    'content_upload_session:session-a',
    'content_upload_session:session-b',
    'content_uploads:7',
  ])
})

it('does not refresh the upload state for an empty session list', async () => {
  await enqueue_workspace_change(connection, 7, { upload_sessions: [] })
  expect(inserted()).toHaveLength(0)
})

it('writes one outbox row per distinct resource and session', async () => {
  await enqueue_workspace_change(connection, 7, { attachments: true, upload_sessions: ['session-a', 'session-a'] })
  expect(resources().sort()).toEqual([
    'content_attachments:7',
    'content_upload_session:session-a',
    'content_uploads:7',
  ])
})

it('records a refresh event on the caller connection with the outbox contract', async () => {
  await enqueue_workspace_change(connection, 7, { attachments: true })
  expect(boundary.execute).toHaveBeenCalledOnce()
  const [sql, args] = inserted()[0]!
  expect(String(sql)).toBe('INSERT INTO content_sync_outbox (id, resource, payload) VALUES (?, ?, CAST(? AS JSON))')
  expect(String(args[0])).toMatch(/^[\da-f]{32}$/)
  expect(String(args[1])).toBe('content_attachments:7')
  const event = JSON.parse(String(args[2]))
  expect(event).toMatchObject({ id: String(args[0]), type: 'refresh', resource: 'content_attachments:7' })
  expect(Number.isSafeInteger(event.timestamp)).toBe(true)
})
