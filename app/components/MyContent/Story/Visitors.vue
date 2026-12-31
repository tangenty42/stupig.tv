<template>
  <slot :total="visitors?.total ?? initialTotal" :latest_user="latest_user" :viewed_ago="viewed_ago" />
</template>

<script setup lang="ts">
import { settings } from '@shared/settings'
import { policy_directory_resource, sync_resource } from '@shared/types/sync'

type Visitors = Awaited<ReturnType<typeof content.get_story_visitors>>
const props = defineProps<{
  storyId: number
  active: boolean
  initialTotal?: number
  navigationVisitors?: Visitors | null
}>()
const { content } = useApi()
const { user } = useAuth()
const time_context = useDisplayTimeContext()
const viewer_key = computed(() => `story-visitors:${props.storyId}:${user.value?.id ?? 'guest'}`)
// Keep the viewer-specific snapshot only for hydration, never for a later visit.
const initial = useSyncedState<Visitors | null>(viewer_key.value, () => null)
const visitors = import.meta.server ? initial : useSyncedState(shallowRef(useNuxtApp().isHydrating ? initial.value : props.navigationVisitors ?? null))
const latest_user = computed(() => user.value && visitors.value?.sharing ? visitors.value.latest_user : null)

const viewed_ago = computed(() => {
  const last_viewed_at = latest_user.value?.last_viewed_at
  return last_viewed_at ? relative_time_format(last_viewed_at, time_context.value, { expected: 'past' }) : '刚刚'
})

let visit_controller: AbortController | undefined
function fetch_visitors() {
  // Only the first visible client request records an entry.
  if (import.meta.server || visit_controller)
    return content.get_story_visitors(props.storyId)
  visit_controller = new AbortController()
  return content.record_story_visit(props.storyId, visit_controller.signal)
}

const visible = ref(false)
const query_key = computed(() => props.active && (import.meta.server ? user.value : visible.value) ? viewer_key.value : null)
watch([viewer_key, () => props.active], () => {
  visitors.value = null
}, { flush: 'sync' })
const watch_resources = computed(() => user.value ? [policy_directory_resource, sync_resource('profile', user.value.id)] : [])
const ready = useSyncedData(watch_resources, fetch_visitors, visitors, {
  share: false,
  query_key,
  polling_interval: settings.app.content.kinds.story.visitorPollIntervalSeconds * 1000,
  on_error: () => { visitors.value = null },
})
onServerPrefetch(() => ready)

function start_when_visible() {
  if (document.visibilityState !== 'visible')
    return
  document.removeEventListener('visibilitychange', start_when_visible)
  visible.value = true
}

onMounted(() => {
  initial.value = null
  document.addEventListener('visibilitychange', start_when_visible)
  start_when_visible()
})
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', start_when_visible)
  visit_controller?.abort()
})
</script>
