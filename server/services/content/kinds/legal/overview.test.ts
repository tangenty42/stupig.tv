import { beforeEach, expect, it, vi } from 'vitest'

const execute = vi.hoisted(() => vi.fn())
vi.mock('@server/lib/db', () => ({ db: {
  execute,
  getConnection: async () => ({ execute, beginTransaction() {}, commit() {}, rollback() {}, release() {} }),
} }))
vi.mock('@config/loader', () => ({ runtime_config: () => ({ app: { auth: { jwt: { secret: 'draft-test-secret' } } } }) }))
vi.mock('@server/services/actions.service', () => ({}))
vi.mock('@server/services/content-attachments.service', () => ({}))
const { overview, stats } = await import('./policy-admin.service')

const live = {
  id: '20', key: 'privacy', entry_id: '7', policy_id: '4', kind: 'notice',
  title: '告知', version: 2, live: 1, confirmation_epoch: 8, source: '正文',
}
const pending = { ... live, id: '30', version: 3, live: 0, confirmation_epoch: 9 }

beforeEach(() => {
  execute.mockReset()
})

it('counts only the current version in a single aggregate, without a daily series', async () => {
  execute.mockResolvedValueOnce([[pending, live, { ... live, id: '10', version: 1, confirmation_epoch: 7 }]])
    .mockResolvedValueOnce([[{ instant: new Date(0), total: 10, confirmed: 3, declined: 1, withdrawn: 0, unanswered: 4 }]])
  const result = await overview('privacy')
  expect(result.versions).toHaveLength(3)
  expect(result.versions[1]).toMatchObject({ id: '20', version: 2, live: true, title: '告知', source: '正文' })
  for (const field of ['publication', 'policy_id', 'entry_id', 'key', 'kind', 'confirmation_epoch', 'content_hash', 'scope', 'summary'])
    expect(result.versions[1]).not.toHaveProperty(field)
  expect(result.item).toEqual({ key: 'privacy', entry_id: '7', kind: 'notice', title: '告知', channel: expect.stringMatching(/^content_draft:legal\/v1\.[\w-]{22}$/) })
  expect(result.currentStats).toEqual({ at: new Date(0).toISOString(), total: 10, confirmed: 3, declined: 1, withdrawn: 0, unanswered: 4, renew: 2 })
  expect(execute).toHaveBeenCalledTimes(2)
  expect(execute).toHaveBeenLastCalledWith(expect.stringContaining('FROM users'), [8, 'notice', 8, '4', null, null, null, null])
})

it.each([pending, { ... live, kind: 'document' }])('skips counts for $kind with live=$live', async (row) => {
  execute.mockResolvedValueOnce([[row]])
  expect((await overview('privacy')).currentStats).toBeNull()
  expect(execute).toHaveBeenCalledOnce()
})

it('cuts off historical counts at the next effective version without querying days', async () => {
  const until = new Date('2026-12-01T00:00:00Z')
  execute.mockResolvedValueOnce([[live]])
    .mockResolvedValueOnce([[{ version: 1, confirmation_epoch: 7 }, { ... live, effective_at: until }]])
    .mockResolvedValueOnce([[{ total: 4, confirmed: 2, declined: 0, withdrawn: 0, unanswered: 1 }]])
  const result = await stats('privacy', 1)
  expect(result).toMatchObject({ at: until.toISOString(), confirmed: 2, renew: 1 })
  expect(result).not.toHaveProperty('historical')
  expect(result).not.toHaveProperty('days')
  expect(execute).toHaveBeenCalledTimes(3)
  expect(execute).toHaveBeenLastCalledWith(expect.stringContaining('FROM users'), [7, 'notice', 7, '4', until, until, until, until])
})

it('retains item metadata even before the first draft exists', async () => {
  execute.mockResolvedValueOnce([[]]).mockResolvedValueOnce([[{ entry_id: '7', kind: 'notice' }]])
  expect(await overview('privacy')).toMatchObject({ item: { entry_id: '7', title: '' }, versions: [], currentStats: null })
})

it('isolates aggregate errors but propagates failures to load versions', async () => {
  execute.mockResolvedValueOnce([[live]]).mockRejectedValueOnce(new Error('stats unavailable'))
  expect(await overview('privacy')).toMatchObject({ versions: [{ id: '20' }], currentStats: null })
  execute.mockRejectedValueOnce(new Error('versions unavailable'))
  await expect(overview('privacy')).rejects.toThrow('versions unavailable')
})
