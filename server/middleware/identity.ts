import { randomUUID } from 'node:crypto'
import { runtime_config } from '@config/loader'
import { device_uuid, sign_device, verify_device } from '@server/lib/device-identity'
import { get_auth_token_from_cookie } from '@server/lib/session'
import { matches_session } from '@server/services/legacy-device.service'

const identity = runtime_config().app.identity
const lifetime = identity.cookieMaxAgeDays * 86400
const options = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' } as const
const session_end = Date.parse('2027-01-14T00:00:00Z') / 1000
declare module 'h3' {
  interface H3EventContext {
    device_id?: string
  }
}

export default defineEventHandler(async (event) => {
  const now = Math.floor(Date.now() / 1000)
  const raw = getCookie(event, identity.cookieName)
  const signed = verify_device(raw, identity, now, lifetime)
  if (signed) {
    event.context.device_id = signed.uuid
    if (signed.rotate) {
      setCookie(event, identity.cookieName, sign_device(signed.uuid, signed.issued, identity.secret), {
        ... options, maxAge: signed.issued + lifetime - now,
      })
    }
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
  event.context.device_id = uuid
  setCookie(event, identity.cookieName, sign_device(uuid, now, identity.secret), { ... options, maxAge: lifetime })
})
