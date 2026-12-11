<template>
  <MyHeightTransition class="story-visitors">
    <div v-if="visitors?.total" class="mx-auto mt-5 w-full max-w-sm px-4">
      <div class="flex min-h-14 flex-col justify-center rounded-full bg-slate-100 px-6 py-3 text-center text-xs dark:bg-slate-800/50">
        <div v-if="latest_user" class="flex flex-wrap items-center justify-center gap-x-2 gap-y-1">
          <MyUserIdentity :user="latest_user" />
          <span class="text-slate-500 dark:text-slate-400"><time :datetime="latest_user.last_viewed_at" v-text="viewed_ago" />看过</span>
        </div>
        <p class="text-slate-500 dark:text-slate-400" :class="{ 'mt-1': latest_user }" v-text="`共 ${visitors.total} 位访客`" />
      </div>
    </div>
  </MyHeightTransition>
</template>

<script setup lang="ts">
import { settings } from '@shared/settings'
import { duration_build_string } from '~/utils/time'

const props = defineProps<{ storyId: number }>()
const { content } = useApi()
const { user } = useAuth()
const date_now = useReactiveDateNow()
const time_context = useDisplayTimeContext()
const visitors = shallowRef<Awaited<ReturnType<typeof content.get_story_visitors>> | null>(null)
const query_key = ref<string | null>(null)
const latest_user = computed(() => visitors.value?.latest_user)

const viewed_ago = computed(() => {
  const last_viewed_at = latest_user.value?.last_viewed_at
  if (! last_viewed_at || date_now.value.isBefore(last_viewed_at))
    return '刚刚'
  return duration_build_string([last_viewed_at, date_now.value], ['{formated}前', '刚刚'], {
    timezone: time_context.value.timezone,
  }).trim()
})

let visit_controller: AbortController | undefined
function fetch_visitors() {
  // The first request records the entry. Subsequent refreshes only read.
  if (visit_controller)
    return content.get_story_visitors(props.storyId, user.value?.id)
  visit_controller = new AbortController()
  return content.record_story_visit(props.storyId, visit_controller.signal)
}

void useSyncedData(null, fetch_visitors, visitors, {
  server: false,
  share: false,
  query_key,
  polling_interval: settings.app.content.story.visitorPollIntervalSeconds * 1000,
  on_error: () => {},
})

function start_when_visible() {
  if (document.visibilityState !== 'visible')
    return
  document.removeEventListener('visibilitychange', start_when_visible)
  query_key.value = `story-visitors:${props.storyId}`
}

onMounted(() => {
  document.addEventListener('visibilitychange', start_when_visible)
  start_when_visible()
})
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', start_when_visible)
  visit_controller?.abort()
})
</script>
