<template>
  <MyHeightTransition class="story-visitors">
    <div v-if="visitors?.total" class="mx-auto mt-5 w-full max-w-sm px-4">
      <div class="flex min-h-14 items-center gap-x-4 gap-y-1 rounded-full bg-slate-100 px-6 py-3 text-center text-xs max-[375px]:flex-wrap dark:bg-slate-800/50" :class="latest_user ? 'justify-between' : 'justify-center'">
        <p class="shrink-0 text-slate-500 max-[375px]:w-full dark:text-slate-400">
          <MyIcon name="lucide:eye" size="1em" class="me-1" />
          <span class="sr-only">访问次数</span>
          <span v-text="visitors.total" />
        </p>
        <div v-if="latest_user" class="flex min-w-0 flex-wrap items-center justify-center gap-x-1 gap-y-1 max-[375px]:w-full">
          <MyUserIdentity :user="latest_user" />
          <span class="text-slate-500 dark:text-slate-400"><time :datetime="latest_user.last_viewed_at" v-text="viewed_ago" />来过</span>
        </div>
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
  // Signed-in readers record one entry. Polling and anonymous readers only read.
  const user_id = user.value?.id
  if (visit_controller || user_id == null)
    return content.get_story_visitors(props.storyId, user_id)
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
