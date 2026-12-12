import type { AuthOtpCooldownInput } from '@server/types/auth'
import { randomUUID } from 'node:crypto'
import { runtime_config } from '@config/loader'
import { device_uuid, sign_device, verify_device } from '@server/lib/device-identity'
import { get_auth_token_from_cookie } from '@server/lib/session'
import { matches_session } from '@server/services/legacy-device.service'

const identity = runtime_config().app.identity
const lifetime = identity.cookieMaxAgeDays * 86400
const options = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' } as const
// Remove the OTP bridge after rollout plus one UTC day and the longest
// cooldown. Session proof retires after the last unsigned cookie expires.
const otp_end = Date.parse('2026-12-16T00:00:00Z') / 1000
const session_end = Date.parse('2027-01-14T00:00:00Z') / 1000
const bridge = `${identity.cookieName}_otp`

declare module 'h3' {
  interface H3EventContext {
    identity_token?: string
    legacy_otp_identity?: AuthOtpCooldownInput['legacy_otp_identity']
  }
}

export default defineEventHandler(async (event) => {
  const now = Math.floor(Date.now() / 1000)
  const raw = getCookie(event, identity.cookieName)
  const signed = verify_device(raw, identity, now, lifetime)
  if (signed) {
    event.context.identity_token = signed.uuid
    if (signed.rotate) {
      setCookie(event, identity.cookieName, sign_device(signed.uuid, signed.issued, identity.secret), {
        ... options, maxAge: signed.issued + lifetime - now,
      })
    }
    if (now < otp_end)
      event.context.legacy_otp_identity = verify_device(getCookie(event, bridge), identity, now, 86400, `otp:${signed.uuid}`)
    return
  }

  // Concurrent first requests have no common proof. Never coalesce by IP.
  // Avoid late subresource responses overwriting a new document's cookie.
  const destination = event.node.req.headers['sec-fetch-dest']
  if (! event.path.startsWith('/api/') && typeof destination === 'string' && ! ['document', 'iframe', 'empty'].includes(destination))
    return

  const legacy = now < session_end && raw && device_uuid.test(raw) ? raw : undefined
  const token = legacy && get_auth_token_from_cookie(event)
  const preserve = legacy && token && await matches_session(token, legacy).catch(() => false)
  const uuid = preserve && legacy ? legacy : randomUUID()
  event.context.identity_token = uuid
  setCookie(event, identity.cookieName, sign_device(uuid, now, identity.secret), { ... options, maxAge: lifetime })

  if (legacy && ! preserve && now < otp_end) {
    // The hint can only add restrictions. Never use it for new rows or channels.
    event.context.legacy_otp_identity = { uuid: legacy, issued: now }
    setCookie(event, bridge, sign_device(legacy, now, identity.secret, `otp:${uuid}`), {
      ... options, maxAge: Math.min(86400, otp_end - now),
    })
  }
})
