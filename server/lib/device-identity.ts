import { createHmac, timingSafeEqual } from 'node:crypto'

interface IdentityKeys {
  secret: string
  previousSecret: string
}

export const device_uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i

export function sign_device(uuid: string, issued: number, secret: string, purpose = 'device') {
  const payload = `v1.${uuid}.${issued}`
  const mac = createHmac('sha256', secret).update(`${purpose}:${payload}`).digest('base64url')
  return `${payload}.${mac}`
}

export function verify_device(value: string | undefined, keys: IdentityKeys, now: number, lifetime: number, purpose = 'device') {
  if (! value || value.length > 96)
    return
  const parts = value.split('.')
  const [version, uuid, timestamp, mac] = parts
  if (parts.length !== 4 || version !== 'v1' || ! uuid || ! device_uuid.test(uuid)
    || ! timestamp || ! /^[1-9]\d{0,11}$/.test(timestamp) || ! mac || ! /^[\w-]{43}$/.test(mac)) {
    return
  }
  const issued = Number(timestamp)
  if (issued > now || issued + lifetime <= now)
    return
  // Compare canonical ASCII, including the final base64url padding bits.
  for (const secret of [keys.secret, keys.previousSecret]) {
    if (secret && timingSafeEqual(Buffer.from(value), Buffer.from(sign_device(uuid, issued, secret, purpose))))
      return { uuid, issued, rotate: secret !== keys.secret }
  }
}
