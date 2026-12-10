import { describe, expect, it, vi } from 'vitest'
import { create_app_update_prompt } from './prompt'
import { create_app_update_work } from './work'

describe('leaving the page for a new build', () => {
  it('waits for the draft receipt before pausing uploads and reloading', async () => {
    let acknowledge!: () => void
    const actions: string[] = []
    const receipt = new Promise<void>((resolve) => {
      acknowledge = resolve
    })
    const work = create_app_update_work()
    work.add_draft({
      async flush() {
        await receipt
        actions.push('confirmed')
      },
      blocked: () => undefined,
    })
    work.add_uploads({
      blocked: () => undefined,
      pause: () => {
        actions.push('paused')
      },
    })
    const update = create_app_update_prompt('old', async () => 'new', () => work.refresh(1000, () => {
      actions.push('reloaded')
    }))
    await update.check()
    const refreshing = update.refresh()
    await Promise.resolve()
    expect(update.pending.value).toBe(true)
    expect(actions).toEqual([])
    acknowledge()
    await refreshing
    // reload() returns before the browser replaces the current document, so the prompt stays pending.
    expect(update.pending.value).toBe(true)
    expect(actions).toEqual(['confirmed', 'paused', 'reloaded'])
  })

  it('keeps the page and transfers when a draft remains unsaved or an upload is still being admitted', async () => {
    const pause = vi.fn()
    const reload = vi.fn()
    let draft_blocked = 'draft'
    const work = create_app_update_work()
    work.add_draft({ flush: vi.fn().mockResolvedValue(undefined), blocked: () => draft_blocked || undefined })
    work.add_uploads({ blocked: () => 'upload', pause })
    const update = create_app_update_prompt('old', async () => 'new', () => work.refresh(1000, reload))
    await update.check()
    await update.refresh()
    expect(update.error.value).toBe('draft')
    expect(update.pending.value).toBe(false)
    expect(update.visible.value).toBe(true)
    draft_blocked = ''
    await update.refresh()
    expect(update.error.value).toBe('upload')
    expect(update.pending.value).toBe(false)
    expect(pause).not.toHaveBeenCalled()
    expect(reload).not.toHaveBeenCalled()
  })

  it('aborts a stalled draft flush and ignores its late receipt', async () => {
    vi.useFakeTimers()
    try {
      let acknowledge!: () => void
      let flush_signal!: AbortSignal
      const work = create_app_update_work()
      work.add_draft({
        flush(signal) {
          flush_signal = signal
          return new Promise<void>((resolve) => {
            acknowledge = resolve
          })
        },
        blocked: () => undefined,
      })
      const reload = vi.fn()
      const task = work.refresh(200, reload)
      await vi.advanceTimersByTimeAsync(200)
      await expect(task).resolves.toContain('保存超时')
      expect(flush_signal.aborted).toBe(true)
      acknowledge()
      await Promise.resolve()
      expect(reload).not.toHaveBeenCalled()
    }
    finally {
      vi.useRealTimers()
    }
  })
})
