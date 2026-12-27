import type { SecurityAction } from '@shared/device-observation'
import { randomUUID } from 'node:crypto'
import { sign_device, verify_device } from '@server/lib/device-identity'

export const proof_seconds = 120
export const redemption_seconds = 150
if (redemption_seconds < proof_seconds + 30)
  throw new Error('Challenge redemption retention is too short')

export interface ObservationContext {
  app_id: string
  device: string
  action: SecurityAction
  secret: string
}

// An outage receipt and a normal receipt are not interchangeable. Neither the
// browser nor a failed collector can sign a local-only challenge.
function scope(context: ObservationContext, mode: string) {
  return JSON.stringify(['auth-security-v2', context.app_id, context.device, context.action, mode])
}

export function issue_observation_proof(context: ObservationContext, attempt_id?: string, reason: 'unavailable' | 'configuration' | 'timeout' | 'upstream_limit' = 'unavailable') {
  const mode = attempt_id ? 'remote' : reason
  const signed = sign_device(attempt_id ?? randomUUID(), Math.floor(Date.now() / 1000), context.secret, scope(context, mode))
  return `${mode}.${signed}`
}

export function read_observation_proof(context: ObservationContext, proof: string) {
  const mode = proof.slice(0, proof.indexOf('.'))
  if (mode !== 'remote' && mode !== 'unavailable' && mode !== 'timeout' && mode !== 'configuration' && mode !== 'upstream_limit')
    return
  const keys = { secret: context.secret, previousSecret: '' }
  const verified = verify_device(proof.slice(mode.length + 1), keys, Math.floor(Date.now() / 1000), proof_seconds, scope(context, mode))
  if (verified)
    return mode === 'remote' ? { remote: true as const, id: verified.uuid } : { remote: false, reason: mode, id: verified.uuid } as const
}
