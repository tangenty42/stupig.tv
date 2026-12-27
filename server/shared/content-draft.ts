import { settings } from './settings'

export const story_draft_format = 'stml-id-v2'
export const draft_upgrade_message = '档案编辑器已升级，请刷新页面后重试'

export class DraftUpgradeError extends Error {
  constructor() {
    super(draft_upgrade_message)
    this.name = 'DraftUpgradeError'
  }
}

/** One derived duration, shared by the server and the conservative client clock. */
export function draft_lease_ms() {
  const config = settings.app.content.draft
  return config.keepaliveIntervalMs + 2 * config.requestTimeoutMs + config.leaseMarginMs
}
