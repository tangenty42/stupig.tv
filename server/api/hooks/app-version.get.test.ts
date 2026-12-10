import type { Server } from 'node:http'
import { createServer } from 'node:http'
import { createApp, defineEventHandler, getQuery, setResponseHeader, setResponseStatus, toNodeListener } from 'h3'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'

const readiness = vi.hoisted(() => vi.fn())
vi.mock('@server/lib/readiness', () => ({ completed_migrations: readiness }))

// The route reaches for Nuxt auto-imports; the H3 helpers come from the
// installed version, so a real request exercises the real query and status.
vi.stubGlobal('defineEventHandler', defineEventHandler)
vi.stubGlobal('setResponseHeader', setResponseHeader)
vi.stubGlobal('setResponseStatus', setResponseStatus)
vi.stubGlobal('getQuery', getQuery)
const handler = (await import('./app-version.get')).default

let server: Server
let base = ''

beforeAll(async () => {
  const app = createApp()
  app.use('/api/hooks/app-version', handler)
  server = createServer(toNodeListener(app))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (! address || typeof address === 'string')
    throw new Error('Missing HTTP fixture port')
  base = `http://127.0.0.1:${address.port}/api/hooks/app-version`
})

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('useRuntimeConfig', () => ({ app: { buildId: 'new' } }))
  readiness.mockResolvedValue(37)
})

afterAll(async () => {
  server?.closeAllConnections()
  if (server)
    await new Promise<void>(resolve => server.close(() => resolve()))
  vi.unstubAllGlobals()
})

it('serves an uncached build ID and uses the ledger readiness check only for a different build', async () => {
  const different = await fetch(`${base}?current=old`)
  expect(different.status).toBe(200)
  expect(different.headers.get('cache-control')).toBe('no-store')
  await expect(different.json()).resolves.toEqual({ id: 'new' })
  expect(readiness).toHaveBeenCalledOnce()

  const same = await fetch(`${base}?current=new`)
  expect(same.status).toBe(200)
  await expect(same.json()).resolves.toEqual({ id: 'new' })
  expect(readiness).toHaveBeenCalledOnce()
})

it('does not expose the candidate when its ledger is unavailable', async () => {
  readiness.mockRejectedValueOnce(new Error('database unavailable'))
  const response = await fetch(`${base}?current=old`)
  expect(response.status).toBe(503)
  await expect(response.json()).resolves.toEqual({ status: 'unavailable' })
})

it('does not expose the candidate when the build ID is unavailable', async () => {
  vi.stubGlobal('useRuntimeConfig', () => ({ app: { buildId: '' } }))
  const response = await fetch(`${base}?current=old`)
  expect(response.status).toBe(503)
  await expect(response.json()).resolves.toEqual({ status: 'unavailable' })
  expect(readiness).not.toHaveBeenCalled()
})

it('skips the ledger check only for a request that names the running build', async () => {
  const unnamed = await fetch(base)
  expect(unnamed.status).toBe(200)
  expect(readiness).toHaveBeenCalledOnce()

  const other_name = await fetch(`${base}?build=new`)
  expect(other_name.status).toBe(200)
  expect(readiness).toHaveBeenCalledTimes(2)

  const named = await fetch(`${base}?current=new`)
  expect(named.status).toBe(200)
  expect(readiness).toHaveBeenCalledTimes(2)
})
