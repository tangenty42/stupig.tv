import { settings } from '@shared/settings'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { create_visit_limit } from './anonymous-visits'

const policy = settings.app.content.story.anonymousVisits
beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

it('reserves synchronously, isolates sources and restores rolling story windows', async () => {
  const admit = create_visit_limit()
  const insert = vi.fn(async () => true)
  await Promise.all(Array.from({ length: 60 }, (_, i) => admit('a', 1, String(i), insert)))
  expect(insert).toHaveBeenCalledTimes(10)
  await admit('b', 1, '11', insert)
  expect(insert).toHaveBeenCalledTimes(11)
  vi.advanceTimersByTime(599999)
  await admit('a', 1, 'late', insert)
  expect(insert).toHaveBeenCalledTimes(11)
  vi.advanceTimersByTime(1)
  for (let batch = 1; batch <= 5; batch ++) {
    for (let i = 0; i < 10; i ++)
      await admit('a', 1, String(batch * 10 + i), insert)
    vi.advanceTimersByTime(600000)
  }
  expect(insert).toHaveBeenCalledTimes(51)
  vi.advanceTimersByTime(86400000)
  await admit('a', 1, 'late', insert)
  expect(insert).toHaveBeenCalledTimes(52)
})

it('counts distinct devices across stories, sharing concurrent reservations', async () => {
  const admit = create_visit_limit()
  const insert = vi.fn(async () => true)
  await Promise.all(Array.from({ length: 50 }, (_, i) => admit('a', i, 'reader', insert)))
  await Promise.all(Array.from({ length: 50 }, (_, i) => admit('a', i, String(i), insert)))
  expect(insert).toHaveBeenCalledTimes(79)
  await admit('a', 51, 'reader', insert)
  expect(insert).toHaveBeenCalledTimes(80)
})

it('refunds failures and duplicate races, never evicting live quotas at capacity', async () => {
  const admit = create_visit_limit({ ... policy, maxEntries: 2 })
  const insert = vi.fn(async () => true)
  await expect(admit('a', 1, 'x', async () => {
    throw new Error('db')
  })).rejects.toThrow('db')
  await admit('a', 1, 'x', async () => false)
  await Promise.all(Array.from({ length: 20 }, () => admit('a', 1, 'x', insert)))
  await admit('b', 2, 'x', insert)
  expect(insert).toHaveBeenCalledOnce()
  vi.advanceTimersByTime(86400000)
  await admit('b', 2, 'x', insert)
  expect(insert).toHaveBeenCalledTimes(2)
})
