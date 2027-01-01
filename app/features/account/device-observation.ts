import type { ObservationTicket, SecurityAction, SecurityInput } from '@shared/device-observation'
import { device_collector } from '@shared/device-observation'

export interface ObservationConfig {
  appId: string
  collectOrigin: string
}

async function collect(signal: AbortSignal) {
  const { load } = await import('@fingerprintjs/fingerprintjs')
  if (signal.aborted)
    return null
  const agent = await load({ monitoring: false })
  if (signal.aborted)
    return null
  const result = await agent.get()
  return result.version === device_collector.version ? result.visitorId : null
}

interface SecurityApi {
  prepare_security: (input: { action: SecurityAction, turnstile_token?: string }) => Promise<{ proof: string, ticket: ObservationTicket | null }>
}

export async function prepare_device(api: SecurityApi, config: ObservationConfig | null | undefined, action: SecurityAction, captcha?: { turnstile_token?: string }): Promise<SecurityInput> {
  if (! config?.appId)
    return captcha ?? {}
  const { proof, ticket } = await api.prepare_security({ action, ... captcha })
  if (! ticket)
    return { device_proof: proof }
  if (ticket.collector?.id !== device_collector.id || ticket.collector.version !== device_collector.version)
    throw new Error('设备验证版本已更新，请刷新页面')
  let sdk: typeof import('@tangenty42/thirdsword/web') | undefined
  try {
    sdk = await import('@tangenty42/thirdsword/web')
    const client = sdk.createWebClient({
      appId: config.appId,
      endpoint: config.collectOrigin,
      collectors: [{ ... device_collector, collect }],
    })
    const { eventId } = await client.collect(ticket, { timeoutMs: 4000, allowProfileOnlyOnFailure: true })
    return { device_proof: proof, event_id: eventId }
  }
  catch (error) {
    if (sdk && error instanceof sdk.CollectionWriteError)
      return { device_proof: proof, collection_failure_receipt: error.failureReceipt }
    // The server checks collector availability independently before degrading.
    return { device_proof: proof }
  }
}
