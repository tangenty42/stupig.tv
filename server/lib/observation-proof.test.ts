import { randomUUID } from 'node:crypto'
import { issue_observation_proof, read_observation_proof } from '@server/lib/observation-proof'
import { afterEach, expect, it, vi } from 'vitest'

const context = { app_id: 'site', device: randomUUID(), action: 'login_password' as const, secret: randomUUID() }

afterEach(() => {
  vi.useRealTimers()
})

it('binds the verification to one device, operation, app and mode for two minutes', () => {
  vi.useFakeTimers()
  const attempt = randomUUID()
  const local = issue_observation_proof(context)
  const remote = issue_observation_proof(context, attempt)
  expect(read_observation_proof(context, local)).toMatchObject({ remote: false })
  expect(read_observation_proof(context, remote)).toEqual({ remote: true, id: attempt })
  expect(read_observation_proof(context, remote.replace('remote', 'local'))).toBeUndefined()
  expect(read_observation_proof(context, remote.replace(attempt, randomUUID()))).toBeUndefined()
  for (const field of Object.keys(context)) {
    const changed = { ... context, [field]: randomUUID() }
    expect(read_observation_proof(changed, local)).toBeUndefined()
    expect(read_observation_proof(changed, remote)).toBeUndefined()
  }
  vi.advanceTimersByTime(120_000)
  expect(read_observation_proof(context, local)).toBeUndefined()
  expect(read_observation_proof(context, remote)).toBeUndefined()
})
