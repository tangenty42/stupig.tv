import { settings } from '@shared/settings'
import { register_update_draft } from '../../app-update/work'
import { draft_leave_guard, flush_draft_before_leaving, watch_draft_page } from './draft-leave'

type Flush = (signal: AbortSignal) => Promise<void>

/** Register in the owning scope (Pinia for a reusable store, setup for a page). */
export function protect_draft(options: {
  flush: Flush
  dirty: () => boolean
  recovery: () => boolean
  busy: () => boolean
}) {
  register_update_draft({
    flush: options.flush,
    blocked() {
      if (options.recovery())
        return '恢复区还有未保存的改动。请先处理恢复区，再刷新'
      if (options.busy())
        return '草稿操作尚未完成。请稍后重试刷新'
      if (options.dirty())
        return '草稿保存失败，请确认保存后重试刷新~'
    },
  })
}

export function useDraftPage(options: {
  active: () => boolean
  dirty: () => boolean
  revision: () => number
  format_for_save?: () => void
  flush: Flush
  visibility: (visible: boolean) => unknown
  online: () => unknown
  ready?: () => void
  failed?: () => void
  beforeExit?: () => Promise<boolean>
}) {
  const timeout = settings.app.content.draft.requestTimeoutMs
  const dirty = () => options.active() && options.dirty()
  const guard = draft_leave_guard({ dirty, timeout, revision: options.revision, flush: options.flush })
  let stop: (() => void) | undefined
  let generation = 0
  function cancel() {
    generation ++
    guard.finish(false)
  }
  async function save() {
    const id = generation
    options.format_for_save?.()
    const result = await flush_draft_before_leaving(options.flush, timeout)
    if (id === generation && options.active() && result !== 'finished')
      options.failed?.()
  }
  onMounted(() => {
    if (! options.active())
      return
    stop = watch_draft_page({
      active: options.active,
      dirty,
      save,
      visibility: value => options.active() && options.visibility(value),
      online: () => options.active() && options.online(),
    })
    options.ready?.()
  })
  onBeforeUnmount(() => {
    stop?.()
    stop = undefined
    cancel()
  })
  async function check() {
    const id = generation
    if (! options.active())
      return true
    if (! await guard.check() || id !== generation || ! options.active())
      return false
    if (! options.beforeExit)
      return true
    const revision = options.revision()
    return await options.beforeExit() && id === generation && options.active() && revision === options.revision()
  }
  return { ... guard, check, cancel, mounted: () => !! stop }
}
