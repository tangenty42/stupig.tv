import type { AuthUser } from '@server/types/auth'
import type { Connection } from 'mysql2/promise'
import { expect, it, vi } from 'vitest'
import { require_draft_actor } from './draft-auth.service'

vi.mock('./draft.repository', () => ({ database_now: async () => 1000 }))

it.each([
  ['full', false, 200],
  ['private_read', false, 403],
  ['full', true, 401],
] as const)('rechecks %s access and banned=%s inside the transaction', async (level, banned, status) => {
  const execute = vi.fn()
    .mockResolvedValueOnce([[{ id: 7, is_admin: false, is_banned: banned, permissions: [{ field: 'content_access', level }] }]])
    .mockResolvedValueOnce([[{ user_id: 7, is_logged_out: false, expires_ms: 2000 }]])
    .mockResolvedValueOnce([[{ session_id: 8, expires_ms: 2000 }]])
  const actor = { id: 7, session_id: 8, token_generation_id: 9, is_admin: false, permissions: [{ field: 'content_access', level: 'full' }] } as AuthUser
  const check = require_draft_actor({ execute } as unknown as Pick<Connection, 'execute'>, actor)
  if (status === 200)
    await expect(check).resolves.toMatchObject({ id: 7 })
  else
    await expect(check).rejects.toMatchObject({ statusCode: status })
  expect(execute).toHaveBeenCalledTimes(3)
})
