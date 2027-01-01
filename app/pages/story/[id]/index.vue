<template>
  <div class="pb-12 pt-8">
    <MyContentEntryToolbar v-if="! story" />
    <MyLoading :active="! story && story_loading" label="正在加载档案" />
    <template v-if="story">
      <MyContentStoryVisitors
        :key="story.id" v-slot="{ total, latest_user, viewed_ago }"
        :story-id="story.id" :active="story.id === story_id" :initial-total="initial_total"
        :navigation-visitors="story.id === requested_id && user?.id === viewer_id ? navigation_visitors : null"
      >
        <MyContentEntryHeader
          :title="story.title" :labels="story.labels" :rating="story_rating_rank(story.labels)" :desc="story.desc"
          :cover="story.cover" :cover-url="story.cover_url" :cover-image="story.cover_image"
          :date="format_event_range(story.event_precision, story.event_dates, time_context.timezone)"
        >
          <template #actions="{ text }">
            <Button v-if="can_manage_stories" size="small" severity="secondary" :text="text" label="编辑" @click="navigateTo(story_edit_path(story.id))">
              <template #icon>
                <MyIcon name="lucide:pencil" />
              </template>
            </Button>
          </template>
          <template #date-extra>
            <MyContentStoryViews :total="total" />
          </template>
          <template v-if="latest_user" #secondary-labels>
            <div class="story-visitors flex min-h-8 flex-wrap items-center justify-end gap-1 pr-2 text-xs text-slate-500 dark:text-slate-400">
              <NuxtLink :to="`/u/${latest_user.id}`" target="_blank" rel="noopener noreferrer" class="inline-flex min-w-0 rounded-full px-2 py-1 transition-colors focus-visible:bg-slate-200/70 [@media_(hover:hover)]:hover:bg-slate-200/70 dark:focus-visible:bg-slate-700/50 dark:[@media_(hover:hover)]:hover:bg-slate-700/50">
                <MyUserIdentity :user="latest_user" />
              </NuxtLink>
              <span class="whitespace-nowrap"><time :datetime="latest_user.last_viewed_at" v-text="viewed_ago" />来过</span>
            </div>
          </template>
        </MyContentEntryHeader>
      </MyContentStoryVisitors>

      <MyDivider class="mt-12" label="正文" icon="lucide:file-text" />

      <MyHeightSection tag="section" class="mt-6">
        <MyContentHtmlPreview v-if="viewer_story?.html" :view="viewer_story.html" :viewer-key="viewer_story.viewer_key" folder-openable @folder-open="open_attachment_folder" />
        <p v-else-if="viewer_story" class="text-center text-sm text-slate-500 dark:text-slate-400" role="status">
          暂无可显示的正文
        </p>
      </MyHeightSection>

      <MyHeightSection tag="section">
        <template v-if="story.event_dates.length">
          <MyDivider class="mt-12" label="事件日历" icon="lucide:calendar-days" />
          <div class="mt-6">
            <MyContentStoryCalendar
              :stories="stories ?? []"
              :highlight_id="story.id"
              :initial_month="story.event_dates[0]?.slice(0, 7) ?? null"
            />
          </div>
        </template>
      </MyHeightSection>

      <MyDivider class="mt-12" label="附件" icon="lucide:paperclip" />

      <MyHeightSection ref="attachment_section" tag="section" class="mt-6">
        <MyContentAttachmentWorkspace :controller="attachment_panel" layout="stack" />
      </MyHeightSection>
    </template>

    <MyContentListLoadError v-else-if="! story_loading && story_error" class="py-12" @retry="retry_story" />
    <div v-else-if="! story_loading" class="py-12 text-center text-slate-500 dark:text-slate-400">
      档案不存在或已被删除
    </div>
  </div>
</template>

<script setup lang="ts">
import { content_name_key } from '@shared/content-reference'
import { attachment_ancestor_folders } from '@shared/content/attachment-path'
import { story_edit_path } from '@shared/content/story-path'
import { has_permission } from '@shared/permissions'
import { story_rating_rank } from '@shared/types/content'
import { useAttachmentPanel } from '~/features/content/attachments/panel'
import { content_browser_navigation } from '~/features/content/browser-navigation'
import { format_event_range } from '~/features/content/kinds/story/event'
import { useStories, useStory } from '~/features/content/kinds/story/stories'
import { story_front_cover_url } from '~/features/content/kinds/story/story-cover'
import { parse_route_id } from '~/utils/route-id'

// The HTML and hydration payload contain the current viewer's story projection.
if (import.meta.server)
  useResponseHeader('Cache-Control').value = 'private, no-store'

const route = useRoute()
const { user } = useAuth()
const time_context = useDisplayTimeContext()

const story_id = computed(() => parse_route_id(route.params.id) ?? 0)
const story_detail = useStory(story_id)
const { story, loading: story_loading, error: story_error } = story_detail
const can_read_private = computed(() => has_permission(user.value, 'story_access', 'private_read'))
const viewer_story = computed(() => story.value?.private_readable && ! can_read_private.value ? null : story.value)
const attachment_panel = useAttachmentPanel({
  kind: 'story',
  scope: story_id.value,
  projected_reference_paths: () => viewer_story.value?.referenced_attachments ?? null,
  readonly: true,
  interaction: content_browser_navigation,
})
// Hydration already has the server snapshot. A new navigation only reads here,
// leaving the actual visit to the mounted, visible story.
const requested_id = story_id.value
const viewer_id = user.value?.id
const visitor_read = import.meta.client && ! useNuxtApp().isHydrating && viewer_id && requested_id
  ? useApi().content.get_story_visitors(requested_id).catch(() => null)
  : null
const [{ refresh: retry_story }, , navigation_visitors] = await Promise.all([story_detail.ready, attachment_panel.ready, visitor_read])
const attachment_workspace = attachment_panel.catalog
useBreadcrumbTitle(() => viewer_story.value?.title)
const can_manage_stories = computed(() => has_permission(user.value, 'story_access', 'full'))

useHead({
  title: computed(() => story.value ? `蠢猪档案 - ${story.value.title}` : undefined),
})

const story_query = useStories()
await story_query.ready
const { stories } = story_query
const initial_total = computed(() => stories.value?.find(item => item.id === story.value?.id)?.visit_total)

const attachment_section = ref<{ el: HTMLElement | null } | null>(null)
function open_attachment_folder(folder: string) {
  const paths = new Set([folder, ... attachment_ancestor_folders(folder)].map(content_name_key))
  const next = new Set(attachment_panel.expanded.value)
  for (const node of attachment_workspace.data.value?.nodes ?? []) {
    if (node.kind === 'folder' && paths.has(content_name_key(node.path)))
      next.add(node.id)
  }
  attachment_panel.expanded.value = next
  nextTick(() => scroll_to(attachment_section.value?.el))
}
// Seo getters are evaluated during head rendering (no Nuxt instance), so the
// composable is captured here and passed in rather than called inside the util.
const static_url = useStaticUrl()
const og_image = computed(() => {
  const current = story.value
  if (! current?.cover || current.cover.startsWith('#')) {
    return undefined
  }
  return story_front_cover_url(static_url, current.cover, current.cover_url)
})

useSeoMeta({
  description: computed(() => story.value?.desc ?? undefined),
  ogTitle: computed(() => story.value ? `蠢猪档案 - ${story.value.title}` : undefined),
  ogDescription: computed(() => story.value?.desc ?? undefined),
  ogType: 'article',
  ogImage: og_image,
  articlePublishedTime: computed(() => story.value?.created_at),
  articleModifiedTime: computed(() => story.value?.updated_at),
})
</script>
