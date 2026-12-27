export type SaveOutcome = 'confirmed' | 'throttled' | 'resync' | 'rejected' | 'blocked'

/** A sent snapshot stays unconfirmed even if input returns to the baseline. */
export function needs_confirmation(local: string, baseline: string | undefined, outstanding: boolean, intent = false) {
  return outstanding || intent || local !== baseline
}

/** One request lane per session. Only the adapter can prove a write progressed. */
export function draft_scheduler<T>(options: {
  timing: 'debounce' | 'throttle'
  delay: number
  dirty: () => boolean
  allowed: (forced: boolean) => boolean
  advance: (signal?: AbortSignal) => Promise<T>
  outcome: (result: T) => SaveOutcome
  wake?: () => Promise<unknown>
}) {
  let generation = 0
  let flight: Promise<T> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let last = - Infinity
  function stop() {
    clearTimeout(timer)
    timer = undefined
  }
  function reset() {
    generation ++
    flight = undefined
    last = - Infinity
    stop()
  }
  function remaining() {
    return options.timing === 'debounce' ? options.delay : Math.max(0, last + options.delay - performance.now())
  }
  function schedule() {
    stop()
    if (flight || ! options.dirty() || ! options.allowed(false))
      return
    const owner = generation
    timer = setTimeout(() => {
      timer = undefined
      if (owner === generation && options.dirty() && options.allowed(false))
        void (options.wake?.() ?? advance()).catch(() => {})
    }, remaining())
  }
  function join(start: () => Promise<T>) {
    if (flight)
      return flight
    stop()
    const task = start().finally(() => {
      if (flight === task) {
        flight = undefined
        schedule()
      }
    })
    flight = task
    return task
  }
  function advance(signal?: AbortSignal) {
    return join(() => options.advance(signal))
  }
  async function flush(signal: AbortSignal) {
    const owner = generation
    const active = () => owner === generation && ! signal.aborted
    while (active() && options.dirty()) {
      if (! flight && ! options.allowed(true))
        return
      // Only an ordinary wake can defer to the throttle. A forced attempt
      // must make progress or stop, even if an adapter misreports its result.
      const joined = flight
      const outcome = options.outcome(await (joined ?? advance(signal)))
      if (outcome !== 'confirmed' && ! (joined && outcome === 'throttled'))
        return
    }
  }
  return {
    schedule, stop, reset, flush, join,
    pending: () => flight,
    started: () => { last = performance.now() },
    throttled: () => options.timing === 'throttle' && remaining() > 0,
  }
}
