import type { SpawnOptions } from 'node:child_process'
import type { Readable } from 'node:stream'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

/** Small owned-child boundary used by the runner and its lifecycle tests. */
interface SupervisedChild {
  stdout?: Readable | null
  stderr?: Readable | null
  once: (event: string, listener: () => void) => unknown
  kill: () => unknown
}

interface SuperviseOptions {
  spawn?: (command: string, args: string[], options: SpawnOptions) => SupervisedChild
  env?: NodeJS.ProcessEnv
  onExit?: () => void
  onOutputLine?: (line: string) => void
  retryMs?: number
}

/** Own only children launched here; stopping must also cancel pending restarts. */
export function supervise_child(command: string, args: string[], options: SuperviseOptions = {}) {
  const launch = options.spawn ?? spawn
  const { onOutputLine } = options
  let child: SupervisedChild | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  function start() {
    if (stopped)
      return
    let settled = false
    const finished = () => {
      if (settled)
        return
      settled = true
      child = undefined
      if (! stopped) {
        options.onExit?.()
        retry = setTimeout(start, options.retryMs ?? 5000)
      }
    }
    try {
      child = launch(command, args, { stdio: onOutputLine ? ['inherit', 'pipe', 'pipe'] : 'inherit', windowsHide: true, env: options.env ?? process.env })
      child.once('error', finished)
      child.once('exit', finished)
      if (onOutputLine) {
        for (const [input, output] of [[child.stdout, process.stdout], [child.stderr, process.stderr]] as const) {
          if (! input)
            continue
          input.pipe(output, { end: false })
          createInterface({ input, crlfDelay: Infinity }).on('line', onOutputLine)
        }
      }
    }
    catch { finished() }
  }
  start()
  return () => {
    stopped = true
    if (retry)
      clearTimeout(retry)
    child?.kill()
  }
}
