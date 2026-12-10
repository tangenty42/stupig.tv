import { describe, expect, it, vi } from 'vitest'
import { create_app_update_prompt } from './prompt'

/** A probe whose answer the test releases by hand, so overlaps can be arranged. */
function deferred_read() {
  const resolvers: Array<(id: string) => void> = []
  const read = vi.fn(() => new Promise<string>((resolve) => {
    resolvers.push(resolve)
  }))
  return { read, resolvers }
}

describe('application updates', () => {
  it('offers a ready new build once and can reopen a dismissed prompt', async () => {
    const read = vi.fn().mockResolvedValueOnce('old').mockRejectedValueOnce(new Error('offline')).mockResolvedValue('new')
    const refresh = vi.fn()
    const update = create_app_update_prompt('old', read, refresh)
    await update.check()
    await update.check()
    expect(update.available.value).toBe(false)
    await update.check()
    expect(update.visible.value).toBe(true)
    update.dismiss()
    await update.check()
    expect(read).toHaveBeenLastCalledWith('new')
    expect(update.available.value).toBe(true)
    expect(update.visible.value).toBe(false)
    update.reopen()
    expect(update.visible.value).toBe(true)
    expect(refresh).not.toHaveBeenCalled()
  })

  it('rechecks readiness on click and never refreshes after a rollback or a failed probe', async () => {
    const read = vi.fn().mockResolvedValueOnce('new').mockRejectedValueOnce(new Error('deploy in progress')).mockResolvedValueOnce('old')
    const refresh = vi.fn()
    const update = create_app_update_prompt('old', read, refresh)
    await update.check()
    await update.refresh()
    expect(update.error.value).toContain('无法确认新版本')
    expect(update.pending.value).toBe(false)
    expect(update.visible.value).toBe(true)
    await update.refresh()
    expect(read).toHaveBeenLastCalledWith('old')
    expect(update.available.value).toBe(false)
    expect(update.pending.value).toBe(false)
    expect(refresh).not.toHaveBeenCalled()
  })

  it('drops a second probe while the previous one is still in flight', async () => {
    const { read, resolvers } = deferred_read()
    const update = create_app_update_prompt('old', read, vi.fn())
    const first = update.check()
    await update.check()
    expect(read).toHaveBeenCalledOnce()
    resolvers[0]!('new')
    await first
    expect(update.available.value).toBe(true)
  })

  it('keeps the prompt state stable while a refresh is pending', async () => {
    const { read, resolvers } = deferred_read()
    const refresh = vi.fn()
    const update = create_app_update_prompt('old', read, refresh)
    const checking = update.check()
    resolvers[0]!('new')
    await checking
    expect(update.visible.value).toBe(true)

    update.dismiss()
    expect(update.visible.value).toBe(false)

    const refreshing = update.refresh()
    expect(update.pending.value).toBe(true)
    const probes = read.mock.calls.length

    // Reopening is not guarded by the pending refresh.
    update.reopen()
    expect(update.visible.value).toBe(true)

    // Probes and dismissals are dropped while the refresh runs.
    await update.check()
    await update.refresh()
    update.dismiss()
    expect(read.mock.calls.length).toBe(probes)
    expect(update.visible.value).toBe(true)

    resolvers[1]!('new')
    await refreshing
    // reload() returns before the browser replaces the document, so the prompt stays pending.
    expect(update.pending.value).toBe(true)
    expect(refresh).toHaveBeenCalledOnce()
  })

  it('discards a probe that answers after a refresh has started', async () => {
    const { read, resolvers } = deferred_read()
    const update = create_app_update_prompt('old', read, vi.fn())
    const checking = update.check()
    resolvers[0]!('new')
    await checking
    expect(update.available.value).toBe(true)

    const late = update.check()
    const refreshing = update.refresh()
    expect(update.pending.value).toBe(true)

    resolvers[1]!('old')
    await late
    // The late answer belongs to the build the page already replaced, so it must not hide the new build.
    expect(update.available.value).toBe(true)
    expect(update.visible.value).toBe(true)

    resolvers[2]!('new')
    await refreshing
  })

  it('probes nothing when the running build is unknown', async () => {
    const read = vi.fn()
    const update = create_app_update_prompt('', read, vi.fn())
    await update.check()
    await update.refresh()
    expect(read).not.toHaveBeenCalled()
    expect(update.available.value).toBe(false)
    expect(update.visible.value).toBe(false)
  })
})
