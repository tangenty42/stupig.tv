import type { AppConfig } from '@config/loader'
import type { SecurityAction, SecurityInput } from '@shared/device-observation'
import type { H3Event } from 'h3'
import type { Identification } from './action-policy'
import { randomUUID } from 'node:crypto'
import { runtime_config } from '@config/loader'
import { ApiError } from '@server/errors/ApiError'
import { verify_captcha } from '@server/lib/captcha'
import { device_uuid } from '@server/lib/device-identity'
import { log_warn } from '@server/lib/log'
import { issue_observation_proof, read_observation_proof } from '@server/lib/observation-proof'
import { device_collector, observation_hours } from '@shared/device-observation'
import { createServerClient } from '@tangenty42/thirdsword/server'
import { execute_action } from './actions.service'
import { consume_challenge } from './device-challenge.service'
import { withdraw_observations } from './device-observation-cleanup.service'

type Provider = NonNullable<AppConfig['thirdsword']>
const deadline = { timeoutMs: 2400 }

function client({ appId, apiOrigin, keyId, secret }: Provider) {
  return createServerClient({ appId, endpoint: apiOrigin, keyId, secret })
}

function context(event: H3Event, action: SecurityAction, config: Provider) {
  const origin = new URL(runtime_config().site.url).origin
  const device = event.context.device_id
  if (! device || event.node.req.headers.origin !== origin)
    throw new ApiError(403, '安全验证来源无效')
  return { origin, scope: { device, action, app_id: config.appId, secret: config.proofKey } }
}

export async function prepare_security(event: H3Event, input: { action: SecurityAction, turnstile_token?: string }) {
  const config = runtime_config().thirdsword
  if (! config)
    throw new ApiError(409, '安全设置已更新，请刷新页面')
  const { origin, scope } = context(event, input.action, config)
  await verify_captcha(input, input.action)
  return execute_action({ action: 'security.challenge', device_id: scope.device, purpose: input.action, identification: 'not_required' }, async () => {
    let ticket
    try {
      ticket = await client(config).createAttempt({
        requestId: randomUUID(),
        retainUntil: new Date(Date.now() + observation_hours * 3600_000).toISOString(),
        collector: device_collector,
        purpose: input.action,
        origin,
      }, deadline)
    }
    catch (error) {
      const reason = fallback(error, input.action, 'issue')
      // Only a failed server-side issuance can mint the local variant.
      return { proof: issue_observation_proof(scope, undefined, reason), ticket: null }
    }
    return { proof: issue_observation_proof(scope, ticket.attemptId), ticket }
  })
}

function fallback(error: unknown, action: SecurityAction, stage: string) {
  const { code, status } = (error ?? {}) as { code?: string, status?: number }
  const reason = code === 'timeout' ? 'timeout' : code === 'rate_limited' || status === 429 ? 'upstream_limit' : code === 'unauthenticated' || code === 'forbidden' || status === 401 || status === 403 ? 'configuration' : 'unavailable'
  log_warn(reason === 'configuration' ? 'ThirdSword configuration failure' : 'ThirdSword local fallback', { stage, action, reason })
  return reason
}

// A browser claiming an outage is not evidence. Check the configured collector
// independently, without forwarding the user's headers or the collection ticket.
async function collector_available(config: Provider, origin: string) {
  try {
    const response = await fetch(`${config.collectOrigin}/v1/collect`, {
      method: 'OPTIONS', redirect: 'error', signal: AbortSignal.timeout(1500),
      headers: {
        origin,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization,content-type',
      },
    })
    return response.ok && response.headers.get('access-control-allow-origin') === origin
  }
  catch {
    return false
  }
}

async function resolve_identity(event: H3Event, action: SecurityAction, input: SecurityInput, config: Provider): Promise<Identification> {
  const { origin, scope } = context(event, action, config)
  const proof = input.device_proof && read_observation_proof(scope, input.device_proof)
  const receipt = input.collection_failure_receipt
  if (! proof || (! proof.remote && (input.event_id || receipt)) || (input.event_id && receipt))
    throw new ApiError(403, '安全验证已失效，请刷新重试')
  await consume_challenge(proof.id)
  if (! proof.remote)
    return { identification: proof.reason }
  if (! input.event_id) {
    if (receipt) {
      // A failed check cannot confirm a failed write. Never substitute the
      // availability probe or the ordinary event lookup fallback here.
      const result = await client(config).verifyCollectionFailure(proof.id, receipt, deadline).catch(() => null)
      if (result?.status !== 'write_failed')
        throw new ApiError(403, '设备验证无效，请重试')
    }
    else if (await collector_available(config, origin)) {
      throw new ApiError(403, '设备验证未完成，请重试')
    }
    log_warn('ThirdSword local fallback', { stage: receipt ? 'collect_write' : 'collect', action })
    return { identification: 'unavailable' }
  }
  let result
  try {
    result = await client(config).resolveAttempt(proof.id, input.event_id, deadline)
  }
  catch (error) {
    const { code, status } = error as { code?: string, status?: number }
    if (['network', 'timeout', 'unavailable', 'rate_limited', 'invalid_response', 'unauthenticated', 'forbidden'].includes(code ?? '') || status === 429 || (status && status >= 500)) {
      return { identification: fallback(error, action, 'resolve') }
    }
    throw new ApiError(403, '设备验证无效，请重试')
  }
  if (result.match === 'ambiguous' || result.match === 'insufficient')
    return { identification: result.match }
  if (! result.identityId || ! device_uuid.test(result.identityId) || (result.match !== 'new' && result.match !== 'reused'))
    throw new ApiError(403, '设备验证无效，请重试')
  return { identification: result.match, thirdsword_app_id: config.appId, thirdsword_identity_id: result.identityId }
}

export async function verify_security(event: H3Event, input: SecurityInput, action: SecurityAction): Promise<Identification> {
  const config = runtime_config().thirdsword
  if (config) {
    if (! input.device_proof)
      throw new ApiError(403, '缺少安全验证，请刷新页面')
    return resolve_identity(event, action, input, config)
  }
  await verify_captcha(input, action)
  return { identification: 'disabled' }
}

export function withdraw_device_observations(event: H3Event, user_id: number) {
  const { thirdsword, site } = runtime_config()
  if (! thirdsword || event.node.req.headers.origin !== new URL(site.url).origin)
    throw new ApiError(403, '无法撤回设备观察')
  return withdraw_observations(user_id, thirdsword.appId)
}
