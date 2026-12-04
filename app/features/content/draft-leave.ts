import { watch } from 'vue'

export async function flush_draft_before_leaving(flush_changes: (signal: AbortSignal) => Promise<unknown>, timeout_ms: number) {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      flush_changes(controller.signal).then(() => 'finished' as const),
      new Promise<'timeout'>((resolve) => { timer = setTimeout(resolve, timeout_ms, 'timeout') }),
    ])
  }
  catch {
    return 'failed'
  }
  finally {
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
