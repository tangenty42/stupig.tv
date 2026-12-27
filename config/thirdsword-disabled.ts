import type { ObservationTicket } from '../server/shared/device-observation'

// Only the public call signatures used by this site. No simulated tickets,
// successful observations or network fallback in a build without the SDK.
function unavailable(): never {
  throw new Error('Private thirdsword SDK is missing')
}

interface Client {
  endpoint: string
  appId: string
}
interface Options {
  timeoutMs: number
  signal?: AbortSignal
}

export const createServerClient: (config: Client & { keyId: string, secret: string }) => {
  createAttempt: (input: {
    requestId: string
    retainUntil: string
    origin: string
    purpose: string
    collector?: { id: string, version: string }
  }, options: Options) => Promise<ObservationTicket>
  resolveAttempt: (attempt: string, event: string, options: Options) => Promise<{
    status: 'observed'
    match: 'new' | 'reused' | 'ambiguous' | 'insufficient'
    confidence: number | null
    identityId?: string
  }>
  verifyCollectionFailure: (attempt: string, receipt: string, options: Options) => Promise<{ status: 'write_failed' }>
  eraseObservation: (request: string, options: Options) => Promise<{ status: 'erased' }>
} = unavailable

export class CollectionWriteError extends Error {
  get failureReceipt(): never {
    return unavailable()
  }
}

export const createWebClient: (config: Client & {
  collectors?: { id: string, version: string, collect: (signal: AbortSignal) => Promise<string | null> }[]
}) => {
  collect: (ticket: ObservationTicket, options: Options & { allowProfileOnlyOnFailure?: boolean }) => Promise<{ eventId: string }>
} = unavailable
