import { settings } from '@shared/settings'
import { get_error_status } from '~/composables/useApi'

/** Shared unpublished drafts the viewer may edit, kept up to date by polling and notifications. */
export function useStoryDraftList() {
  const { content } = useApi()
  const { user } = useAuth()
  const { error: toast_error } = useMyToast()
  const viewer = computed(() => JSON.stringify([user.value?.id, user.value?.is_admin, user.value?.permissions]))
  type DraftList = Awaited<ReturnType<typeof content.list_drafts>>
  const data = useSyncedState(ref<DraftList | null>(null))
  // No server request is made, so SSR still needs the same loading state
  // that the client shows until its first request settles.
  const loading = ref(true)
  const error = ref<unknown>(null)
  watch(viewer, () => {
    data.value = null
    error.value = null
  }, { flush: 'sync' })
  const ready = useSyncedData<DraftList>(computed(() => data.value?.channel ?? null), content.list_drafts, data, loading, {
    server: false, share: false, fetch_without_resource: true, query_key: computed(() => `draft-list:${viewer.value}`), polling_interval: settings.app.content.draft.keepaliveIntervalMs,
    on_data: () => { error.value = null },
    on_error: (failure) => {
      const notify = error.value === null
      const forbidden = get_error_status(failure) === 403
      if (forbidden)
        data.value = null
      error.value = failure || new Error('草稿加载失败')
      if (notify)
        toast_error(forbidden ? '当前身份无权访问云端草稿' : data.value === null ? '草稿列表加载失败，请重试' : '草稿列表更新失败')
    },
  })
  async function refresh() {
    error.value = null
    await (await ready).refresh()
  }
  return { data, loading, error, ready, refresh }
}
