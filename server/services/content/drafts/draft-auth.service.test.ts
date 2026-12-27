import type { AuthUser } from '@server/types/auth'
import type { Connection } from 'mysql2/promise'
import { expect, it, vi } from 'vitest'
import { require_draft_actor } from './draft-auth.service'

vi.mock('@server/lib/database-time', () => ({ database_now: async () => 1000 }))

it.each([
  ['story_access', 'full', 'story', false, 200],
  ['story_access', 'private_read', 'story', false, 403],
  ['story_access', 'full', 'story', true, 401],
  ['story_access', 'full', 'legal', false, 403],
  ['policy_access', 'full', 'story', false, 403],
  ['policy_access', 'full', 'legal', false, 200],
] as const)('rechecks %s:%s for %s and banned=%s inside the transaction', async (field, level, kind, banned, status) => {
  const execute = vi.fn()
    .mockResolvedValueOnce([[{ id: 7, is_admin: false, is_banned: banned, permissions: [{ field, level }] }]])
    .mockResolvedValueOnce([[{ user_id: 7, is_logged_out: false, expires_ms: 2000 }]])
    .mockResolvedValueOnce([[{ session_id: 8, expires_ms: 2000 }]])
  const actor = { id: 7, session_id: 8, token_generation_id: 9, is_admin: false, permissions: [{ field: 'story_access', level: 'full' }] } as AuthUser
  const check = require_draft_actor({ execute } as unknown as Pick<Connection, 'execute'>, actor, kind)
  if (status === 200)
    await expect(check).resolves.toMatchObject({ id: 7 })
  else
    await expect(check).rejects.toMatchObject({ statusCode: status })
  expect(execute).toHaveBeenCalledTimes(3)
})
