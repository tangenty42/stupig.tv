import { expect, it } from 'vitest'
import { parse_route_id } from './route-id'

it('normalizes decimal route IDs without losing precision', () => {
  expect(parse_route_id('001')).toBe(1)
  expect(parse_route_id('9007199254740991')).toBe(Number.MAX_SAFE_INTEGER)
})

it.each(['', '000', '-1', '+1', ' 1', '1.0', '1e2', '0x10', '9007199254740992', 'new', 'draft-abc', undefined, ['1']])('rejects %j as a numeric route ID', (value) => {
  expect(parse_route_id(value)).toBeNull()
})
