import * as z from 'zod'
import { settings } from './settings'

export const draft_source_format = 'stml-id-v2'
export const draft_upgrade_message = '编辑器已升级，请刷新页面后重试'

export const draft_id = z.string().regex(/^[a-f0-9]{32}$/)
export const draft_identity = z.strictObject({ page_id: draft_id, token: z.string().regex(/^[a-f0-9]{64}$/) })
export const draft_lease = draft_identity.extend({ epoch: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) })

/** Uses getRandomValues rather than newer randomUUID, including supported old engines. */
export function draft_random_id(bytes = 16) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), byte => byte.toString(16).padStart(2, '0')).join('')
}

export function new_draft_identity(page_id = draft_random_id()) {
  return { page_id, token: draft_random_id(32) }
}

export class DraftUpgradeError extends Error {
  constructor() {
    super(draft_upgrade_message)
    this.name = 'DraftUpgradeError'
  }

  notice(unsaved: boolean) {
    return unsaved ? '编辑器已升级，修改尚未保存。请先复制本地源码，再刷新页面' : this.message
  }
}

/** One derived duration, shared by the server and the conservative client clock. */
export function draft_lease_ms() {
  const config = settings.app.content.draft
  return config.keepaliveIntervalMs + 2 * config.requestTimeoutMs + config.leaseMarginMs
}
