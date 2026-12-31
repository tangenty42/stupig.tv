import type { AuthUser } from '@server/types/auth'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { runtime_config } from '@config/loader'
import { draft_topic_filters } from '@server/lib/sync-channel'
import { transaction } from '@server/lib/transaction'
import { settings } from '@shared/settings'
import { require_draft_kinds } from './draft-auth.service'

const lifetime_seconds = settings.app.content.draft.notificationCredentialSeconds
const sign = (value: string) => createHmac('sha256', runtime_config().app.auth.jwt.secret).update(`draft-mqtt:v1:${value}`).digest('hex')

function allowed_kinds(actor: AuthUser) {
  return transaction(connection => require_draft_kinds(connection, actor))
}

export async function draft_sync_credentials(actor: AuthUser) {
  await allowed_kinds(actor)
  const expires_at = Math.floor(Date.now() / 1000) + lifetime_seconds
  const payload = Buffer.from(JSON.stringify({ id: actor.id, session_id: actor.session_id, token_generation_id: actor.token_generation_id, expires_at })).toString('base64url')
  return { username: 'draft-v1', password: `${payload}.${sign(payload)}`, expires_at }
}

/** Called by the broker's authenticated listener, never returns body or lease credentials. */
export async function authenticate_draft_sync(input: { username?: string, password?: string }) {
  try {
    if (input.username !== 'draft-v1' || ! input.password || input.password.length > 1024)
      return { result: 'deny' as const }
    const [payload, signature, extra] = input.password.split('.')
    if (! payload || ! signature || extra || ! /^[a-f0-9]{64}$/.test(signature) || ! timingSafeEqual(Buffer.from(signature), Buffer.from(sign(payload))))
      return { result: 'deny' as const }
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString()) as AuthUser & { expires_at: number }
    if (! Number.isSafeInteger(parsed.expires_at) || parsed.expires_at <= Date.now() / 1000 || parsed.expires_at > Date.now() / 1000 + lifetime_seconds)
      return { result: 'deny' as const }
    const kinds = await allowed_kinds(parsed)
    const subscriptions = kinds.flatMap(draft_topic_filters).map(filter => ({
      permission: 'allow', action: 'subscribe', topic: `${settings.integrations.mqtt.privateTopicPrefix}/${filter}`,
    }))
    return {
      result: 'allow' as const, is_superuser: false, expire_at: parsed.expires_at,
      acl: [... subscriptions, { permission: 'deny', action: 'all', topic: '#' }],
    }
  }
  catch { return { result: 'deny' as const } }
}
