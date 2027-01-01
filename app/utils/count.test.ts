import { expect, it } from 'vitest'
import { format_count } from './count'

it.each([
  [0, '0'],
  [- 0, '0'],
  [1.25, '1.3'],
  [- 12.34, '负 12.3'],
  [9999, '9999'],
  [9999.99, '10000'],
  [10_000, '1 万'],
  [10_499, '1 万'],
  [- 10_500, '负 1.1 万'],
  [99_999_999, '10000 万'],
  [100_000_000, '1 亿'],
  [105_000_000, '1.1 亿'],
  [- 300_000_000, '负 3 亿'],
])('formats %s as %s', (count, expected) => {
  expect(format_count(count)).toBe(expected)
})

it.each([
  [1000, '人', '1000 人'],
  [31_000, '人', '3.1 万人'],
  [100_000_000, '次', '1 亿次'],
])('formats %s with unit %s', (count, unit, expected) => {
  expect(format_count(count, unit)).toBe(expected)
})
