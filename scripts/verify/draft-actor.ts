import type { AuthUser } from '@server/types/auth'
import type { Connection, Pool, ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { new_draft_identity } from '@shared/content-draft'

/** Create the session and token checked by both draft services in the isolated QA schema. */
export async function draft_actor(db: Connection | Pool, id: number): Promise<AuthUser> {
  const [[user]] = await db.execute<RowDataPacket[]>('SELECT username, phone, is_admin FROM users WHERE id=?', [id])
  assert(user?.is_admin)
  const [session] = await db.execute<ResultSetHeader>('INSERT INTO user_login_sessions (user_id, login_at, last_seen_at, expires_at) VALUES (?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, TIMESTAMPADD(DAY, 1, CURRENT_TIMESTAMP))', [id])
  const [token] = await db.execute<ResultSetHeader>('INSERT INTO user_login_session_tokens (session_id, token_hash, expires_at) VALUES (?, ?, TIMESTAMPADD(DAY, 1, CURRENT_TIMESTAMP))', [session.insertId, randomBytes(32).toString('hex')])
  return { id, session_id: session.insertId, token_generation_id: token.insertId, username: user.username, phone: user.phone, is_admin: true, is_verified: false, avatar_file: null }
}

type SaveDraft = typeof import('@server/services/content/kinds/legal/policy-admin.service').save_draft

export async function acquire_policy_lease(actor: AuthUser, key: string) {
  const policy = await import('@server/services/content/kinds/legal/policy-admin.service')
  const identity = new_draft_identity()
  const { owned, epoch } = await policy.edit_policy_lease(actor, { key, ... identity })
  assert(owned)
  return { ... identity, epoch }
}

/** An independent edit ends when this simulated page closes. Publications keep their lease until commit. */
export async function save_policy_draft(actor: AuthUser, input: Omit<Parameters<SaveDraft>[1], 'lease'>) {
  const policy = await import('@server/services/content/kinds/legal/policy-admin.service')
  const lease = await acquire_policy_lease(actor, input.key)
  try {
    return await policy.save_draft(actor, { ... input, lease })
  }
  finally {
    await policy.edit_policy_lease(actor, { key: input.key, page_id: lease.page_id, token: lease.token, release: true })
  }
}
