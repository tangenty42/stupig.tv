import type { H3Event } from 'h3'
import { beforeEach, expect, it, vi } from 'vitest'

const readiness = vi.hoisted(() => vi.fn())
vi.mock('@server/lib/readiness', () => ({ completed_migrations: readiness }))
vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
const handler = (await import('./app-version.get')).default
const event = {} as H3Event
const status = vi.fn()
const header = vi.fn()
const query = vi.fn()
const runtime = vi.fn()

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('setResponseStatus', status)
  vi.stubGlobal('setResponseHeader', header)
  vi.stubGlobal('getQuery', query)
  vi.stubGlobal('useRuntimeConfig', runtime)
  query.mockReturnValue({ current: 'old' })
  runtime.mockReturnValue({ app: { buildId: 'new' } })
  readiness.mockResolvedValue(37)
})

it('serves an uncached build ID and uses the ledger readiness check only for a different build', async () => {
  await expect(handler(event)).resolves.toEqual({ id: 'new' })
  expect(readiness).toHaveBeenCalledOnce()
  expect(header).toHaveBeenCalledWith(event, 'Cache-Control', 'no-store')
  query.mockReturnValue({ current: 'new' })
  await expect(handler(event)).resolves.toEqual({ id: 'new' })
  expect(readiness).toHaveBeenCalledOnce()
})

it('does not expose the candidate when its ledger or build ID is unavailable', async () => {
  readiness.mockRejectedValueOnce(new Error('database unavailable'))
  await expect(handler(event)).resolves.toEqual({ status: 'unavailable' })
  runtime.mockReturnValue({ app: { buildId: '' } })
  await expect(handler(event)).resolves.toEqual({ status: 'unavailable' })
  expect(status.mock.calls).toEqual([[event, 503], [event, 503]])
})
