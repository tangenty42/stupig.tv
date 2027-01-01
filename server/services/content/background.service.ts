import type { BackgroundAdapter } from '@server/services/background/runner'
import { runtime_config } from '@config/loader'
import { db } from '@server/lib/db'
import { log_error } from '@server/lib/log'
import { publish_sync_confirmed } from '@server/lib/mqtt'
import { with_upload_context } from '@server/lib/upload-observation'
import { sweep_actions } from '@server/services/action-cleanup.service'
import { create_background_runner } from '@server/services/background/runner'
import { register_background_wakeup } from '@server/services/background/wakeup'
import { sweep_device_observations } from '@server/services/device-observation-cleanup.service'
import { sweep_storage_audit } from '@server/services/storage-audit/service'
import { sweep_policies } from '../policy-maintenance.service'
import { create_content_receipt_compactor } from './attachments/command-receipts.service'
import { sweep_content_images, sweep_content_uploads } from './attachments/uploads/upload-api.service'
import { sweep_object_retirements } from './object-retirement.service'
import { sweep_preloads } from './preload.service'
import { create_content_sync_dispatcher } from './sync-outbox.service'

/** Sweep period of each adapter in seconds; the status report shows the same values. */
export function content_background_intervals() {
  const { app } = runtime_config()
  return {
    images: app.contentImages.sweepIntervalSeconds,
    uploads: app.contentUploads.sweepIntervalSeconds,
    retirement: app.contentRetirement.sweepIntervalSeconds,
    preload: app.contentPreload.sweepIntervalSeconds,
    sync: app.contentSync.sweepIntervalSeconds,
    receipts: app.contentReceipts.sweepIntervalSeconds,
    action_retention: app.actionRetention.sweepIntervalSeconds,
    policies: 15,
    device_observations: 60,
    storage_audit: app.storageAudit.sweepIntervalSeconds,
  }
}

export function content_background_adapters(): BackgroundAdapter[] {
  const { app } = runtime_config()
  const intervals = content_background_intervals()
  const adapters: BackgroundAdapter[] = [
    { id: 'images', intervalSeconds: intervals.images, resources: { image: 1, oss: 1 }, sweep: sweep_content_images },
    { id: 'uploads', intervalSeconds: intervals.uploads, resources: { oss: 1 }, sweep: sweep_content_uploads },
    { id: 'retirement', intervalSeconds: intervals.retirement, resources: { oss: 1, esa: 1 }, sweep: signal => sweep_object_retirements(undefined, signal) },
    { id: 'preload', intervalSeconds: intervals.preload, resources: { esa: 1 }, sweep: sweep_preloads },
    { id: 'sync', intervalSeconds: intervals.sync, resources: { notification: 1 }, sweep: create_content_sync_dispatcher(db, publish_sync_confirmed, app.contentSync) },
    { id: 'receipts', intervalSeconds: intervals.receipts, resources: {}, sweep: create_content_receipt_compactor(db, app.contentReceipts) },
    { id: 'action_retention', intervalSeconds: intervals.action_retention, resources: {}, sweep: sweep_actions },
    { id: 'policies', intervalSeconds: intervals.policies, resources: {}, sweep: sweep_policies },
    { id: 'device_observations', intervalSeconds: intervals.device_observations, resources: {}, sweep: sweep_device_observations },
    { id: 'storage_audit', intervalSeconds: intervals.storage_audit, resources: { oss: 1 }, sweep: sweep_storage_audit },
  ]
  return adapters.map(adapter => ({ ... adapter, sweep: (signal: AbortSignal) => with_upload_context({}, () => adapter.sweep(signal)) }))
}

export function create_content_background_runner() {
  return create_background_runner(runtime_config().app.backgroundRunner, (adapter, code) => {
    log_error('background execution failed', { adapter, code })
  })
}

type Runner = ReturnType<typeof create_content_background_runner>
interface Host { hooks: { hook: (name: 'close', callback: () => Promise<void>) => unknown } }
const hosts = new WeakMap<Host, { runner: Runner, adapters: BackgroundAdapter[] }>()
let local: Runner | null = null

/** Domain plugins register with one app-scoped runner and close hook. */
export function register_content_background(host: Host, id: string) {
  if (runtime_config().app.backgroundRunner.mode !== 'app')
    return
  let state = hosts.get(host)
  if (! state) {
    state = { runner: create_content_background_runner(), adapters: content_background_adapters() }
    hosts.set(host, state)
    local = state.runner
    const runner = state.runner
    const remove_wakeup = register_background_wakeup(runner)
    host.hooks.hook('close', async () => {
      remove_wakeup()
      await runner.close()
      if (local === runner)
        local = null
    })
  }
  const adapter = state.adapters.find(adapter => adapter.id === id)
  if (! adapter)
    throw new Error('Unknown background adapter')
  state.runner.register(adapter)
}

export function local_background_status() {
  return local?.snapshot() ?? null
}
