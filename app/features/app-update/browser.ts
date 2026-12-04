import type { InjectionKey } from 'vue'
import { settings } from '@shared/settings'
import { inject, provide } from 'vue'
import { create_app_update_prompt } from './prompt'
import { app_update_work } from './work'

const update_key: InjectionKey<ReturnType<typeof create_app_update_prompt>> = Symbol('app-update')

export function provide_app_update() {
  const loaded = useRuntimeConfig().app.buildId
  const nuxt = useNuxtApp()
  const work = app_update_work(usePinia())
  const update = create_app_update_prompt(
    loaded,
    async (current) => {
      const response = await $fetch<{ id?: string }>('/api/hooks/app-version', {
        query: { current }, cache: 'no-store', retry: 0, timeout: 4000,
      })
      if (typeof response.id !== 'string' || ! response.id)
        throw new Error('Missing application build ID')
      return response.id
    },
    () => work.refresh(settings.app.content.draft.requestTimeoutMs, () => window.location.reload()),
  )
  provide(update_key, update)

  function check_visible() {
    if (document.visibilityState === 'visible')
      void update.check()
  }

  let timer: ReturnType<typeof setInterval> | undefined
  let stop_chunk_check: (() => void) | undefined
  onMounted(() => {
    if (import.meta.dev || ! loaded)
      return
    check_visible()
    timer = setInterval(check_visible, 60000)
    document.addEventListener('visibilitychange', check_visible)
    window.addEventListener('online', check_visible)
    window.addEventListener('pageshow', check_visible)
    stop_chunk_check = nuxt.hook('app:chunkError', check_visible)
  })
  onBeforeUnmount(() => {
    clearInterval(timer)
    document.removeEventListener('visibilitychange', check_visible)
    window.removeEventListener('online', check_visible)
    window.removeEventListener('pageshow', check_visible)
    stop_chunk_check?.()
  })
}

export function use_app_update() {
  return inject(update_key, null)
}
