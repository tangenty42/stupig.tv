import type { PermissionGrant } from '@shared/permissions'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

type Viewer = { is_admin?: boolean, permissions?: readonly PermissionGrant[] | null } | null

const navigate_to = vi.fn((path: string) => ({ path }))
let viewer: Viewer = null

beforeEach(() => {
  vi.clearAllMocks()
  vi.resetModules()
  viewer = null
  vi.stubGlobal('defineNuxtRouteMiddleware', (handler: () => unknown) => handler)
  vi.stubGlobal('useAuth', () => ({ user: { value: viewer } }))
  vi.stubGlobal('navigateTo', navigate_to)
})
afterEach(() => vi.unstubAllGlobals())

async function run_middleware() {
  const { default: middleware } = await import('./require-content-draft-auth')
  // The middleware reads neither route argument; placeholders keep the real signature.
  const route = { path: '/content/1/edit' } as never
  return middleware(route, route)
}

it('sends anonymous visitors and users without archive grants back to the home page', async () => {
  expect(await run_middleware()).toEqual({ path: '/' })
  expect(navigate_to).toHaveBeenCalledWith('/')

  viewer = { is_admin: false, permissions: [] }
  expect(await run_middleware()).toEqual({ path: '/' })
  expect(navigate_to).toHaveBeenCalledTimes(2)
})

it('refuses confidential readers who cannot edit archives', async () => {
  viewer = { is_admin: false, permissions: [{ field: 'content_access', level: 'private_read' }] }

  expect(await run_middleware()).toEqual({ path: '/' })
  expect(navigate_to).toHaveBeenCalledWith('/')
})

it('lets a full archive grant and an administrator through', async () => {
  viewer = { is_admin: false, permissions: [{ field: 'content_access', level: 'full' }] }
  expect(await run_middleware()).toBeUndefined()
  expect(navigate_to).not.toHaveBeenCalled()

  viewer = { is_admin: true, permissions: [] }
  expect(await run_middleware()).toBeUndefined()
  expect(navigate_to).not.toHaveBeenCalled()
})
