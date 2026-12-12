import type { IncomingMessage } from 'node:http'
import { createHmac, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isIP, SocketAddress } from 'node:net'

const key = randomBytes(32)

// Host OpenResty reaches the published loopback port through the Docker bridge.
// Never extend trust to siblings on the external or MQTT network.
export function default_gateway(routes: string) {
  for (const line of routes.split('\n')) {
    const [, destination, gateway] = line.trim().split(/\s+/)
    if (destination === '00000000' && gateway && gateway !== '00000000' && /^[\da-f]{8}$/i.test(gateway))
      return [... Buffer.from(gateway, 'hex')].reverse().join('.')
  }
}

function proxy_peer() {
  if (process.env.NODE_ENV === 'production' && process.platform === 'linux') {
    try {
      return default_gateway(readFileSync('/proc/net/route', 'utf8'))
    }
    catch {
      // Without a verified hop use the socket peer alone.
    }
  }
}
const proxy = proxy_peer()

function network(ip: string) {
  if (isIP(ip) === 4)
    return ip
  if (isIP(ip) !== 6 || ip.includes('%'))
    return null
  const canonical = new SocketAddress({ address: ip, family: 'ipv6' }).address
  if (canonical.startsWith('::ffff:') && isIP(canonical.slice(7)) === 4)
    return canonical.slice(7)
  // Group temporary addresses on the same /64.
  const [left, right] = canonical.split('::')
  const head = left ? left.split(':') : []
  const tail = right ? right.split(':') : []
  const zeros = Array.from({ length: 8 - head.length - tail.length }).fill('0')
  return [... head, ... zeros, ... tail].slice(0, 4).join(':')
}

export function source_digest(remote: string | undefined, forwarded: string | undefined, trusted: string | undefined) {
  const peer = network(remote ?? '')
  if (! peer)
    return null
  // Nginx appends its direct peer last. Ignore the entire client-supplied prefix.
  const source = peer === trusted && forwarded ? network(forwarded.slice(forwarded.lastIndexOf(',') + 1).trim()) ?? peer : peer
  return createHmac('sha256', key).update(source).digest('base64url')
}

export function visit_source(req: IncomingMessage) {
  const forwarded = req.headers['x-forwarded-for']
  return source_digest(req.socket.remoteAddress, Array.isArray(forwarded) ? forwarded.at(- 1) : forwarded, proxy)
}
