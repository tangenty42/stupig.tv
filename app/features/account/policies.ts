import type { AppRouter } from '@server/trpc/router'
import type { PolicyDecision } from '@shared/policies'
import type { inferRouterOutputs } from '@trpc/server'
import { policy_directory_resource, sync_resource } from '@shared/types/sync'
import { get_error_status } from '~/composables/useApi'
import { random_uuid } from '~/utils/random'

type Output = inferRouterOutputs<AppRouter>['policies']
export type PolicyItem = Output['mine']['items'][number]
export type PolicyCardItem = Pick<PolicyItem, 'key' | 'kind' | 'version' | 'title' | 'summary' | 'scope' | 'changes' | 'answer' | 'answered_version' | 'paused'> & {
  description?: string | null
  effective_at: string | null
  version_state?: 'current' | 'history' | 'preview'
}

export const policy_poll_seconds = 60

export function useChoices() {
  const { user } = useAuth()
  const { policies } = useApi()
  const profile = computed(() => user.value ? sync_resource('profile', user.value.id) : null)
  const key = computed(() => user.value ? `choices:${user.value.id}` : null)
  const initial = useState<{ data: Output['mine'] | null, failed: boolean } | null>(`policy-initial:${user.value?.id ?? 'guest'}`, () => null)
  const snapshot = import.meta.client && useNuxtApp().isHydrating ? initial.value : null
  const data = useSyncedState(shallowRef(snapshot?.data ?? null))
  const failed = ref(snapshot?.failed ?? false)
  const pending = ref(false)
  const toast = useMyToast()
  const ready = useSyncedData([policy_directory_resource, profile], async () => {
    const result = await policies.mine.query()
    if (result.user_id !== user.value?.id)
      throw new Error('账号已切换')
    return result
  }, data, { query_key: key, polling_interval: policy_poll_seconds * 1000, on_error: () => {
    failed.value = true
    data.value = null
  }, on_data: () => { failed.value = false } })
  onServerPrefetch(async () => {
    await ready
    initial.value = { data: data.value, failed: failed.value }
  })
  async function refresh() {
    await (await ready).refresh()
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  watch(() => data.value?.due, (due) => {
    clearTimeout(timer)
    if (import.meta.client && due)
      timer = setTimeout(refresh, Math.max(1000, Math.min(2147483647, Date.parse(due) - Date.now() + 100)))
  }, { immediate: true })
  watch(key, () => {
    data.value = null
    failed.value = false
  }, { flush: 'sync' })
  function visible() {
    if (! document.hidden)
      void refresh()
  }
  onMounted(() => {
    initial.value = null
    window.addEventListener('online', visible)
    document.addEventListener('visibilitychange', visible)
  })
  onUnmounted(() => {
    clearTimeout(timer)
    window.removeEventListener('online', visible)
    document.removeEventListener('visibilitychange', visible)
  })
  async function answer(item: PolicyItem, decision: PolicyDecision, source: 'prompt' | 'settings') {
    const user_id = data.value?.user_id
    if (pending.value || ! user_id || user_id !== user.value?.id)
      return false
    pending.value = true
    try {
      const input = {
        user_id, key: item.key, submission_id: random_uuid(),
        previous: item.previous, version_id: item.id, content_hash: item.content_hash,
      }
      try {
        if (decision === 'withdrawn')
          await policies.withdraw.mutate(input)
        else await policies.decide.mutate({ ... input, source, decision })
      }
      catch (e) {
        const status = get_error_status(e)
        if (user.value?.id !== user_id || (status && status < 500))
          throw e
        if (! (await policies.receipt.mutate({ submission_id: input.submission_id })))
          throw e
      }
      if (user.value?.id !== user_id)
        return false
      await refresh()
      return user.value?.id === user_id
    }
    catch (e) {
      if (user.value?.id === user_id) {
        toast.error(e)
        await refresh()
      }
      return false
    }
    finally { pending.value = false }
  }
  return { data, ready, refresh, answer, pending, failed, policies }
}
