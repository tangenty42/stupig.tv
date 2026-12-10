// @vitest-environment happy-dom
import type { Pinia } from 'pinia'
import type { Ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, onBeforeUnmount, onMounted } from 'vue'
import { provide_app_update, use_app_update } from './browser'

interface UpdatePrompt {
  available: Ref<boolean>
  visible: Ref<boolean>
  pending: Ref<boolean>
  error: Ref<string>
}

interface Mounted {
  app: ReturnType<typeof createApp>
  prompt: UpdatePrompt
  fetch: ReturnType<typeof vi.fn>
  hooks: Map<string, (payload?: unknown) => void>
}

const running_build = 'build-1'
const ready_build = 'build-2'

let mounted: Mounted | null = null

function mount_update(build_id: string, respond: () => Promise<unknown> = async () => ({ id: ready_build })): Mounted {
  const fetch = vi.fn(respond)
  const hooks = new Map<string, (payload?: unknown) => void>()
  // The Nuxt auto-imports the module relies on are the only replaced boundary;
  // the wiring, the prompt and the listeners stay real.
  vi.stubGlobal('useRuntimeConfig', () => ({ app: { buildId: build_id } }))
  vi.stubGlobal('useNuxtApp', () => ({
    hook: (name: string, callback: (payload?: unknown) => void) => {
      hooks.set(name, callback)
      return () => hooks.delete(name)
    },
  }))
  vi.stubGlobal('usePinia', () => ({}) as unknown as Pinia)
  vi.stubGlobal('$fetch', fetch)
  vi.stubGlobal('onMounted', onMounted)
  vi.stubGlobal('onBeforeUnmount', onBeforeUnmount)

  let prompt: UpdatePrompt | null = null
  const child = defineComponent({
    setup() {
      prompt = use_app_update() as UpdatePrompt
      return () => h('div')
    },
  })
  const parent = defineComponent({
    setup() {
      provide_app_update()
      return () => h(child)
    },
  })
  const app = createApp(parent)
  app.mount(document.createElement('div'))
  mounted = { app, prompt: prompt!, fetch, hooks }
  return mounted
}

/** Let the probe chain settle so a pending answer is not mistaken for a missing one. */
async function settle() {
  for (let index = 0; index < 10; index ++)
    await Promise.resolve()
}

function set_visibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
}

afterEach(() => {
  // The page keeps its listeners until the application is torn down, so every
  // mounted application leaves the shared document and window behind.
  mounted?.app.unmount()
  mounted = null
  vi.unstubAllGlobals()
})

describe('application update browser wiring', () => {
  it('asks the version hook for the running build by name and offers a ready new build', async () => {
    const { fetch, prompt } = mount_update(running_build)
    await settle()
    expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/hooks/app-version', {
      query: { current: running_build },
      cache: 'no-store',
      retry: 0,
      timeout: 4000,
    })
    expect(prompt.available.value).toBe(true)
    expect(prompt.visible.value).toBe(true)
    expect(prompt.error.value).toBe('')
  })

  it('ignores a version answer without a build ID', async () => {
    const { fetch, prompt } = mount_update(running_build, async () => ({}))
    await settle()
    expect(fetch).toHaveBeenCalledOnce()
    expect(prompt.available.value).toBe(false)
    expect(prompt.visible.value).toBe(false)
    expect(prompt.error.value).toBe('')
  })

  it('polls the version hook every minute and names the build the page already knows', async () => {
    vi.useFakeTimers()
    try {
      const { fetch } = mount_update(running_build)
      await settle()
      expect(fetch).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(59_000)
      expect(fetch).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(fetch).toHaveBeenCalledTimes(2)
      expect(fetch.mock.calls[1]?.[1]).toMatchObject({ query: { current: ready_build } })
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('checks again once the page becomes visible and stays quiet while it is hidden', async () => {
    const { fetch } = mount_update(running_build)
    await settle()
    expect(fetch).toHaveBeenCalledTimes(1)
    set_visibility('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(fetch).toHaveBeenCalledTimes(1)
    set_visibility('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('checks again when the browser shows the page again', async () => {
    const { fetch } = mount_update(running_build)
    await settle()
    window.dispatchEvent(new Event('pageshow'))
    await settle()
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('checks again when the browser comes back online', async () => {
    const { fetch } = mount_update(running_build)
    await settle()
    window.dispatchEvent(new Event('online'))
    await settle()
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('checks again when a lazy chunk fails to load', async () => {
    const { fetch, hooks } = mount_update(running_build)
    await settle()
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(hooks.get('app:chunkError')).toBeTypeOf('function')
    hooks.get('app:chunkError')!()
    await settle()
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('stops watching for updates once the application is torn down', async () => {
    vi.useFakeTimers()
    try {
      const { app, fetch, hooks } = mount_update(running_build)
      await settle()
      expect(fetch).toHaveBeenCalledTimes(1)
      app.unmount()
      await vi.advanceTimersByTimeAsync(120_000)
      window.dispatchEvent(new Event('online'))
      window.dispatchEvent(new Event('pageshow'))
      document.dispatchEvent(new Event('visibilitychange'))
      hooks.get('app:chunkError')?.()
      await settle()
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(hooks.size).toBe(0)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('watches for nothing when the running build is unknown', async () => {
    const { fetch, hooks } = mount_update('')
    await settle()
    window.dispatchEvent(new Event('online'))
    window.dispatchEvent(new Event('pageshow'))
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(fetch).not.toHaveBeenCalled()
    expect(hooks.size).toBe(0)
  })
})
