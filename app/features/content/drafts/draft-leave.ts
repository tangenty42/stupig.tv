import { computed, shallowRef, watch } from 'vue'

export async function flush_draft_before_leaving(flush_changes: (signal: AbortSignal) => Promise<unknown>, timeout_ms: number, cancel?: AbortSignal) {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const abort = () => controller.abort()
  cancel?.addEventListener('abort', abort)
  try {
    return await Promise.race([
      new Promise<'cancelled'>((resolve) => {
        controller.signal.addEventListener('abort', () => resolve('cancelled'), { once: true })
      }),
      flush_changes(controller.signal).then(() => 'finished' as const),
      new Promise<'timeout'>((resolve) => { timer = setTimeout(resolve, timeout_ms, 'timeout') }),
    ])
  }
  catch {
    return 'failed'
  }
  finally {
    cancel?.removeEventListener('abort', abort)
    clearTimeout(timer)
    // A late receipt can still confirm its own text. Avoid sending later snapshots.
    controller.abort()
  }
}

/** Only attach beforeunload while there is unsaved text so clean pages can use bfcache. */
export function watch_draft_beforeunload(has_unconfirmed_changes: () => boolean) {
  function warn(event: BeforeUnloadEvent) {
    if (has_unconfirmed_changes()) {
      event.preventDefault()
      event.returnValue = true
    }
  }

  return watch(has_unconfirmed_changes, (dirty, _previous, on_cleanup) => {
    if (dirty) {
      window.addEventListener('beforeunload', warn)
      on_cleanup(() => window.removeEventListener('beforeunload', warn))
    }
  }, { immediate: true, flush: 'sync' })
}

/** The image editor consumes its shortcut in capture phase. */
export function watch_draft_page(options: {
  active: () => boolean
  dirty: () => boolean
  save: () => unknown
  visibility: (visible: boolean) => unknown
  online: () => unknown
}) {
  function shortcut(event: KeyboardEvent) {
    if (! options.active() || event.defaultPrevented || ! (event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's' || event.altKey || event.shiftKey)
      return
    event.preventDefault()
    if (! event.repeat && ! event.isComposing)
      void options.save()
  }
  const visibility = () => options.visibility(document.visibilityState === 'visible')
  let hidden_once = false
  function hidden() {
    if (! hidden_once)
      void options.visibility(false)
    hidden_once = true
  }
  function changed() {
    if (document.visibilityState !== 'visible')
      return hidden()
    hidden_once = false
    visibility()
  }
  function restored(event: PageTransitionEvent) {
    if (event.persisted)
      changed()
  }
  const stop = watch_draft_beforeunload(options.dirty)
  document.addEventListener('visibilitychange', changed)
  window.addEventListener('pageshow', restored)
  window.addEventListener('pagehide', hidden)
  window.addEventListener('online', options.online)
  window.addEventListener('keydown', shortcut)
  return () => {
    stop()
    document.removeEventListener('visibilitychange', changed)
    window.removeEventListener('pageshow', restored)
    window.removeEventListener('pagehide', hidden)
    window.removeEventListener('online', options.online)
    window.removeEventListener('keydown', shortcut)
  }
}

/** Navigation waits for the latest receipt. Confirmation covers only the current input. */
export function draft_leave_guard(options: {
  dirty: () => boolean
  flush: (signal: AbortSignal) => Promise<unknown>
  timeout: number
  revision: () => number
}) {
  let attempt: Promise<boolean> | undefined
  let controller: AbortController | undefined
  const pending = shallowRef<(leave: boolean) => void>()
  const visible = computed({
    get: () => !! pending.value,
    set: (show: boolean) => {
      if (! show)
        finish(false)
    },
  })
  function finish(leave: boolean) {
    if (! leave) {
      controller?.abort()
      attempt = undefined
    }
    pending.value?.(leave)
    pending.value = undefined
  }
  function check() {
    if (attempt)
      return attempt
    if (! options.dirty())
      return true
    controller = new AbortController()
    const { signal } = controller
    const task = (async () => {
      await flush_draft_before_leaving(options.flush, options.timeout, signal)
      if (signal.aborted)
        return false
      if (! options.dirty())
        return true
      const serial = options.revision()
      const confirmed = await new Promise<boolean>((resolve) => {
        pending.value = resolve
      })
      return ! signal.aborted && confirmed && serial === options.revision()
    })().finally(() => {
      if (task === attempt)
        attempt = undefined
    })
    attempt = task
    return task
  }
  return { check, visible, finish }
}
