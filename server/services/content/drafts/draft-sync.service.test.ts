import type { AuthUser } from '@server/types/auth'
import { createHmac } from 'node:crypto'
import { settings } from '@shared/settings'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const secret = 'draft-sync-test-secret'
const boundary = vi.hoisted(() => ({
  execute: vi.fn(), beginTransaction: vi.fn(), commit: vi.fn(), rollback: vi.fn(), release: vi.fn(), getConnection: vi.fn(),
  now_ms: 0,
}))
vi.mock('@config/loader', () => ({ runtime_config: () => ({ app: { auth: { jwt: { secret: 'draft-sync-test-secret' } } } }) }))
vi.mock('@server/lib/db', () => ({ db: { getConnection: boundary.getConnection } }))
// The database clock is a boundary; the draft authorization check stays real.
vi.mock('@server/lib/database-time', () => ({ database_now: async () => boundary.now_ms }))

const { authenticate_draft_sync, draft_sync_credentials } = await import('./draft-sync.service')

const lifetime = settings.app.content.draft.notificationCredentialSeconds
const private_topic = settings.integrations.mqtt.privateTopicPrefix
const actor = { id: 7, session_id: 9, token_generation_id: 3, username: 'owner', phone: '10000000000',
  avatar_file: null, is_verified: true, is_admin: false, permissions: [{ field: 'story_access', level: 'full' }] } as AuthUser
let banned: boolean
let logged_out: boolean
let user_exists: boolean
let permissions: { field: string, level: string }[]

function sign_with(secret_value: string, payload: string) {
  return createHmac('sha256', secret_value).update(`draft-mqtt:v1:${payload}`).digest('hex')
}
function sign(payload: string) {
  return sign_with(secret, payload)
}
function payload_of(password: string) {
  return password.split('.')[0]!
}
/** The signed credential the broker receives; the payload carries the session claims. */
function credential(claims: Record<string, unknown>) {
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url')
  return `${payload}.${sign(payload)}`
}
function claims(overrides: Record<string, unknown> = {}) {
  return { id: 7, session_id: 9, token_generation_id: 3, expires_at: Math.floor(Date.now() / 1000) + lifetime, ... overrides }
}
function claims_of(password: string) {
  return JSON.parse(Buffer.from(payload_of(password), 'base64url').toString())
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
  boundary.now_ms = Date.now()
  banned = false
  logged_out = false
  user_exists = true
  permissions = [{ field: 'story_access', level: 'full' }]
  boundary.getConnection.mockImplementation(async () => ({
    execute: boundary.execute,
    beginTransaction: boundary.beginTransaction,
    commit: boundary.commit,
    rollback: boundary.rollback,
    release: boundary.release,
  }))
  boundary.execute.mockImplementation(async (sql: string, args: unknown[] = []) => {
    if (sql.includes('FROM users'))
      return [user_exists ? [{ id: Number(args[0]), is_admin: false, is_banned: banned, permissions }] : []]
    if (sql.includes('FROM user_login_sessions'))
      return [[{ user_id: 7, is_logged_out: logged_out, expires_ms: boundary.now_ms + 60_000 }]]
    if (sql.includes('FROM user_login_session_tokens'))
      return [[{ session_id: 9, expires_ms: boundary.now_ms + 60_000 }]]
    return [[]]
  })
})

afterEach(() => {
  vi.useRealTimers()
})

it('issues a short-lived private credential bound to the presented session', async () => {
  const result = await draft_sync_credentials(actor)
  expect(result.username).toBe('draft-v1')
  expect(result.expires_at).toBe(Math.floor(Date.now() / 1000) + lifetime)
  const [payload, signature] = result.password.split('.')
  expect(payload).toBeTruthy()
  expect(signature).toMatch(/^[a-f0-9]{64}$/)
  expect(claims_of(result.password)).toEqual({ id: 7, session_id: 9, token_generation_id: 3, expires_at: result.expires_at })
  expect(boundary.commit).toHaveBeenCalledOnce()
  expect(boundary.rollback).not.toHaveBeenCalled()
  expect(boundary.release).toHaveBeenCalledOnce()
})

it('rolls back and refuses a credential for an actor without the draft permission', async () => {
  permissions = [{ field: 'story_access', level: 'private_read' }]
  await expect(draft_sync_credentials(actor)).rejects.toMatchObject({ statusCode: 403, message: '当前身份无权访问云端草稿' })
  expect(boundary.rollback).toHaveBeenCalledOnce()
  expect(boundary.commit).not.toHaveBeenCalled()
  expect(boundary.release).toHaveBeenCalledOnce()
})

it('rolls back and refuses a credential for a banned actor', async () => {
  banned = true
  await expect(draft_sync_credentials(actor)).rejects.toMatchObject({ statusCode: 401 })
  expect(boundary.rollback).toHaveBeenCalledOnce()
  expect(boundary.commit).not.toHaveBeenCalled()
  expect(boundary.release).toHaveBeenCalledOnce()
})

it.each([
  ['story'],
  ['legal'],
  ['story', 'legal'],
].map(kinds => ({ kinds })))('limits subscriptions to the current editable kinds $kinds', async ({ kinds }) => {
  permissions = kinds.map(kind => ({ field: kind === 'story' ? 'story_access' : 'policy_access', level: 'full' }))
  const issued = await draft_sync_credentials(actor)
  expect(await authenticate_draft_sync({ username: 'draft-v1', password: issued.password })).toEqual({
    result: 'allow',
    is_superuser: false,
    expire_at: issued.expires_at,
    acl: [
      ... kinds.flatMap(kind => ['content_draft', 'content_drafts'].map(type => ({
        permission: 'allow', action: 'subscribe', topic: `${private_topic}/${type}:${kind}/+`,
      }))),
      { permission: 'deny', action: 'all', topic: '#' },
    ],
  })
  expect(boundary.commit).toHaveBeenCalledTimes(2)
  expect(boundary.rollback).not.toHaveBeenCalled()
  expect(boundary.release).toHaveBeenCalledTimes(2)
})

it('rechecks grants once per connection, including partial and complete revocation', async () => {
  permissions.push({ field: 'policy_access', level: 'full' })
  const issued = await draft_sync_credentials(actor)
  permissions = [{ field: 'policy_access', level: 'full' }]
  const result = await authenticate_draft_sync(issued)
  expect(result.result).toBe('allow')
  expect(result.acl?.map(rule => rule.topic)).toEqual([
    `${private_topic}/content_draft:legal/+`, `${private_topic}/content_drafts:legal/+`, '#',
  ])
  expect(boundary.execute.mock.calls.filter(([sql]) => sql.includes('FROM users'))).toHaveLength(2)
  permissions = []
  expect(await authenticate_draft_sync(issued)).toEqual({ result: 'deny' })
})

const rejected_inputs: { label: string, input: { username?: string, password?: string } }[] = [
  { label: 'a foreign username', input: { username: 'other', password: 'signed' } },
  { label: 'a missing password', input: { username: 'draft-v1' } },
  { label: 'an empty password', input: { username: 'draft-v1', password: '' } },
  { label: 'an oversized password', input: { username: 'draft-v1', password: 'a'.repeat(1025) } },
]
it.each(rejected_inputs)('denies $label without touching the database', async ({ input }) => {
  expect(await authenticate_draft_sync(input)).toEqual({ result: 'deny' })
  expect(boundary.getConnection).not.toHaveBeenCalled()
})

const tampered: { label: string, build: (password: string) => string }[] = [
  { label: 'a missing signature', build: password => payload_of(password) },
  { label: 'an extra segment', build: password => `${password}.extra` },
  { label: 'a non-hexadecimal signature', build: password => `${payload_of(password)}.${'z'.repeat(64)}` },
  { label: 'a signature from another secret', build: password => `${payload_of(password)}.${sign_with('another-secret', payload_of(password))}` },
]
it.each(tampered)('denies $label without touching the database', async ({ build }) => {
  expect(await authenticate_draft_sync({ username: 'draft-v1', password: build(credential(claims())) })).toEqual({ result: 'deny' })
  expect(boundary.getConnection).not.toHaveBeenCalled()
})

const expiries: { label: string, expires_at: () => unknown }[] = [
  { label: 'an expired credential', expires_at: () => Math.floor(Date.now() / 1000) - 1 },
  { label: 'a credential beyond the configured lifetime', expires_at: () => Math.floor(Date.now() / 1000) + lifetime + 1 },
  { label: 'a credential without an integer expiry', expires_at: () => 'soon' },
]
it.each(expiries)('denies $label without touching the database', async ({ expires_at }) => {
  const password = credential(claims({ expires_at: expires_at() }))
  expect(await authenticate_draft_sync({ username: 'draft-v1', password })).toEqual({ result: 'deny' })
  expect(boundary.getConnection).not.toHaveBeenCalled()
})

it('denies a credential whose payload is not readable', async () => {
  const payload = Buffer.from('not json').toString('base64url')
  expect(await authenticate_draft_sync({ username: 'draft-v1', password: `${payload}.${sign(payload)}` })).toEqual({ result: 'deny' })
  expect(boundary.getConnection).not.toHaveBeenCalled()
})

const revoked: { label: string, revoke: () => void }[] = [
  { label: 'a banned actor', revoke: () => { banned = true } },
  { label: 'a signed-out session', revoke: () => { logged_out = true } },
  { label: 'a deleted account', revoke: () => { user_exists = false } },
]
it.each(revoked)('denies a valid credential for $label and rolls the check back', async ({ revoke }) => {
  revoke()
  expect(await authenticate_draft_sync({ username: 'draft-v1', password: credential(claims()) })).toEqual({ result: 'deny' })
  expect(boundary.rollback).toHaveBeenCalledOnce()
  expect(boundary.commit).not.toHaveBeenCalled()
  expect(boundary.release).toHaveBeenCalledOnce()
})
