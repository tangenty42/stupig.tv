import type { Pinia } from 'pinia'
import { getActivePinia } from 'pinia'
import { onScopeDispose } from 'vue'
import { flush_draft_before_leaving } from '../content/drafts/draft-leave'

interface DraftWork {
  flush: (signal: AbortSignal) => Promise<void>
  blocked: () => string | undefined
}
interface UploadWork {
  blocked: () => string | undefined
  pause: () => void
}

export function create_app_update_work() {
  const drafts = new Set<DraftWork>()
  const uploads = new Set<UploadWork>()
  function add_draft(work: DraftWork) {
    drafts.add(work)
    return () => drafts.delete(work)
  }
  function add_uploads(work: UploadWork) {
    uploads.add(work)
    return () => uploads.delete(work)
  }
  async function refresh(timeout_ms: number, reload: () => void) {
    const result = await flush_draft_before_leaving(signal => Promise.all([... drafts].map(work => work.flush(signal))), timeout_ms)
    if (result === 'timeout')
      return '草稿保存超时。请确认保存后重试刷新'
    if (result === 'failed')
      return '草稿保存失败，请确认保存后重试刷新~'

    // Check live state again after the final receipt, including work that
    // appeared during the wait. Pause transfers and reload without yielding.
    for (const work of [... drafts, ... uploads]) {
      const reason = work.blocked()
      if (reason)
        return reason
    }
    for (const work of uploads)
      work.pause()
    reload()
  }
  return { add_draft, add_uploads, refresh }
}

const work_by_app = new WeakMap<Pinia, ReturnType<typeof create_app_update_work>>()

export function app_update_work(pinia: Pinia) {
  let work = work_by_app.get(pinia)
  if (! work) {
    work = create_app_update_work()
    work_by_app.set(pinia, work)
  }
  return work
}

export function register_update_draft(work: DraftWork) {
  if (! import.meta.client)
    return
  const pinia = getActivePinia()
  if (pinia)
    onScopeDispose(app_update_work(pinia).add_draft(work))
}

export function register_update_uploads(work: UploadWork) {
  if (! import.meta.client)
    return
  const pinia = getActivePinia()
  if (pinia)
    onScopeDispose(app_update_work(pinia).add_uploads(work))
}
