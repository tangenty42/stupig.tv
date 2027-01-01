import { createServer } from 'node:http'
import { createApp, defineEventHandler, setResponseHeader, toNodeListener } from 'h3'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ allowed: false, context_error: false, secret: 'unfinished-private-body-must-not-reach-logs', log_error: vi.fn(), error_fields: vi.fn(() => ({ raw_error: 'unsafe-fields' })) }))
vi.mock('@server/lib/log', () => ({ log_error: state.log_error, error_fields: state.error_fields }))
vi.mock('@server/trpc/context', () => ({ create_trpc_context: () => {
  if (state.context_error)
    throw new Error(state.secret)
  return { allowed: state.allowed }
} }))
vi.mock('@server/trpc/router', async () => {
  const { initTRPC, TRPCError } = await import('@trpc/server')
  const t = initTRPC.context<{ allowed: boolean }>().create()
  const private_procedure = t.procedure.use(({ ctx, next }) => {
    if (! ctx.allowed)
      throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Denied', cause: new Error(state.secret) })
    return next()
  })
  return { app_router: t.router({
    profile: t.router({
      get: t.procedure.query(() => ({})),
      getMe: private_procedure.query(() => ({})),
      getSessions: private_procedure.query(() => ({})),
    }),
    admin: t.router({
      listUsers: private_procedure.query(() => []),
      actions: t.router({
        inspect: private_procedure.mutation(() => state.secret),
        search: private_procedure.mutation(() => state.secret),
        resource: private_procedure.mutation(() => state.secret),
      }),
    }),
    content: t.router({
      getStoryVisitors: t.procedure.query(() => ({})),
      listStories: t.procedure.query(() => []),
      listDrafts: private_procedure.query(() => ({ items: [{ title: state.secret }] })),
      getDraft: private_procedure.mutation(() => ({ snapshot: { source: state.secret } })),
      getStoryBody: t.procedure.query(({ ctx }) => ({ html: { nodes: [ctx.allowed ? 'authorized body' : 'public body'] } })),
      getDeleteImpact: private_procedure.query(() => ({ sources: [] })),
    }),
  }) }
})

let server: ReturnType<typeof createServer>
let base = ''
beforeAll(async () => {
  vi.stubGlobal('defineEventHandler', defineEventHandler)
  vi.stubGlobal('setResponseHeader', setResponseHeader)
  const handler = (await import('./[trpc]')).default
  const app = createApp()
  app.use('/api/trpc', handler)
  server = createServer(toNodeListener(app))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (! address || typeof address === 'string')
    throw new Error('Missing HTTP fixture port')
  base = `http://127.0.0.1:${address.port}/api/trpc`
})
beforeEach(() => {
  state.allowed = false
  state.context_error = false
  state.log_error.mockClear()
  state.error_fields.mockClear()
})
afterAll(async () => {
  server?.closeAllConnections()
  if (server)
    await new Promise<void>(resolve => server.close(() => resolve()))
  vi.unstubAllGlobals()
})

it('never caches an authenticated draft body or its authorization rejection', async () => {
  for (const allowed of [false, true]) {
    state.allowed = allowed
    const response = await fetch(`${base}/content.getDraft`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    expect(response.status).toBe(allowed ? 200 : 401)
    expect(response.headers.get('cache-control')).toContain('no-store')
    expect((await response.text()).includes(state.secret)).toBe(allowed)
  }
})

it('marks mixed public/private query batches no-store before authentication', async () => {
  const response = await fetch(`${base}/content.listStories,content.listDrafts?batch=1`)
  expect(response.headers.get('cache-control')).toContain('no-store')
  const result = await response.json()
  expect(result[0].result.data).toEqual([])
  expect(result[1].error.data.httpStatus).toBe(401)
  expect(JSON.stringify(result)).not.toContain(state.secret)
  expect(state.error_fields).not.toHaveBeenCalled()
})

it('protects encoded draft paths and errors before the adapter knows the procedure path', async () => {
  state.context_error = true
  const response = await fetch(`${base}/%63ontent.getDraft`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
  expect(response.status).toBe(500)
  expect(response.headers.get('cache-control')).toContain('no-store')
  expect(state.log_error).toHaveBeenCalled()
  expect(state.error_fields).not.toHaveBeenCalled()
  expect(JSON.stringify(state.log_error.mock.calls)).not.toContain(state.secret)
})

it.each(['content.getStoryBody', 'content.getDeleteImpact', 'content.getStoryVisitors', 'profile.get', 'profile.getMe', 'profile.getSessions', 'admin.listUsers'])('marks a published projection private and non-cacheable (%s)', async (procedure) => {
  state.allowed = true
  const response = await fetch(`${base}/${procedure}`)

  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
})

it('marks the entire mixed batch non-cacheable for an encoded published projection', async () => {
  const response = await fetch(`${base}/content.listStories,content.%67etDeleteImpact?batch=1`)

  expect(response.headers.get('cache-control')).toBe('private, no-store')
  const results = await response.json()
  expect(results[0].result.data).toEqual([])
  expect(results[1].error.data.httpStatus).toBe(401)
})

it.each(['content.listStories?note=content.getStoryBody', 'content.getStoryBodyExtra', 'other/content.getStoryBody'])('leaves unrelated paths unchanged (%s)', async (path) => {
  const response = await fetch(`${base}/${path}`)

  expect(response.headers.get('cache-control')).toBeNull()
})

it.each(['inspect', 'search', 'resource'])('protects sensitive action responses and early failures (%s)', async (method) => {
  for (const status of [401, 200, 500]) {
    state.allowed = status === 200
    state.context_error = status === 500
    const response = await fetch(`${base}/admin.actions.${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    expect(response.status).toBe(status)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect((await response.text()).includes(state.secret)).toBe(status === 200)
    expect(state.error_fields).not.toHaveBeenCalled()
    expect(JSON.stringify(state.log_error.mock.calls)).not.toContain(state.secret)
  }
})
