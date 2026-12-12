import { expect, it } from 'vitest'
import { default_gateway, source_digest } from './visit-source'

it('trusts only the Docker gateway and the last appended address', () => {
  const proxy = default_gateway('eth0 00000000 010012AC 0003')
  expect(proxy).toBe('172.18.0.1')
  const direct = source_digest('192.0.2.1', undefined, undefined)
  expect(direct).toBeTruthy()
  expect(direct).not.toContain('192.0.2.1')
  expect(source_digest('::ffff:172.18.0.1', 'fake, 192.0.2.1', proxy)).toBe(direct)
  expect(source_digest('172.18.0.2', '192.0.2.1', proxy)).not.toBe(direct)
  expect(source_digest('127.0.0.1', '192.0.2.1', undefined)).not.toBe(direct)
  expect(source_digest(proxy, '192.0.2.1, bad', proxy)).toBe(source_digest(proxy, undefined, proxy))
  expect(source_digest(undefined, '192.0.2.1', proxy)).toBeNull()
})

it('groups IPv6 by /64 and normalizes mapped IPv4', () => {
  const digest = (ip: string) => source_digest(ip, undefined, undefined)
  expect(digest('::ffff:c000:201')).toBe(digest('192.0.2.1'))
  expect(digest('2001:db8::1')).toBe(digest('2001:0DB8:0:0:1:2:3:4'))
  expect(digest('2001:db8::1')).not.toBe(digest('2001:db8:0:1::1'))
})
