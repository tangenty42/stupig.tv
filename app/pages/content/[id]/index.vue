<template>
  <div class="pb-12 pt-8">
    <template v-if="story">
      <MyContentStoryToolbar>
        <Button v-if="can_manage_content" size="small" severity="secondary" text label="编辑" @click="navigateTo(`/content/${story.id}/edit`)">
          <template #icon>
            <MyIcon name="lucide:pencil" />
          </template>
        </Button>
      </MyContentStoryToolbar>

      <MyContentStoryHeader :title="story.title" :labels="story.labels" :desc="story.desc" :cover="story.cover" :cover-url="story.cover_url" :cover-image="story.cover_image" :date="format_event_range(story.event_precision, story.event_dates, time_context.timezone)" />

      <MyContentStoryVisitors v-if="story.id === story_id" :key="story.id" :story-id="story.id" />

      <MyDivider class="mt-12" label="正文" icon="lucide:file-text" />

      <MyHeightSection tag="section" class="mt-6">
        <MyContentHtmlPreview v-if="viewer_story?.html" :view="viewer_story.html" :viewer-key="viewer_story.viewer_key" folder-openable @folder-open="open_attachment_folder" />
        <p v-else-if="viewer_story" class="text-center text-sm text-slate-500 dark:text-slate-400" role="status">
          暂无可显示的正文
        </p>
      </MyHeightSection>

      <template v-if="story.event_dates.length">
        <MyDivider class="mt-12" label="事件日历" icon="lucide:calendar-days" />

        <MyHeightSection tag="section" class="mt-6">
          <MyContentStoryCalendar
            :stories="stories ?? []"
            :highlight_id="story.id"
            :initial_month="story.event_dates[0]?.slice(0, 7) ?? null"
          />
        </MyHeightSection>
      </template>

      <MyDivider class="mt-12" label="附件" icon="lucide:paperclip" />

      <MyHeightSection ref="attachment_section" tag="section" class="mt-6">
        <MyContentAttachmentWorkspace :controller="attachment_panel" layout="stack" />
      </MyHeightSection>
    </template>

    <div v-else-if="story_loading" class="flex justify-center py-12 text-slate-500 dark:text-slate-400" role="status" aria-label="正在加载档案">
      <MyIcon name="lucide:loader-circle" size="3rem" class="animate-spin" />
    </div>
    <MyContentListLoadError v-else-if="story_error" class="py-12" @retry="retry_story" />
    <div v-else class="py-12 text-center text-slate-500 dark:text-slate-400">
      档案不存在或已被删除
    </div>
  </div>
</template>

<script setup lang="ts">
import { attachment_ancestor_folders } from '@shared/content-markdown'
import { content_name_key } from '@shared/content-reference'
import { has_permission } from '@shared/permissions'
import { useAttachmentPanel } from '~/features/content/attachments/panel'
import { content_browser_navigation } from '~/features/content/browser-navigation'
import { format_event_range } from '~/features/content/event'
import { useContentStories, useContentStory } from '~/features/content/stories'
import { story_front_cover_url } from '~/features/content/story-cover'

// The HTML and hydration payload contain the current viewer's story projection.
if (import.meta.server)
  useResponseHeader('Cache-Control').value = 'private, no-store'

const route = useRoute()
const { user } = useAuth()
const time_context = useDisplayTimeContext()

const route_story_id = computed(() => String(route.params.id))
const story_id = computed(() => Number(route_story_id.value))
const story_detail = useContentStory(route_story_id)
const { story, loading: story_loading, error: story_error } = story_detail
const can_read_private = computed(() => has_permission(user.value, 'content_access', 'private_read'))
const viewer_story = computed(() => story.value?.private_readable && ! can_read_private.value ? null : story.value)
const attachment_panel = useAttachmentPanel({
  scope: story_id.value,
  markdown: () => '',
  projected_reference_paths: () => viewer_story.value?.referenced_attachments ?? null,
  readonly: true,
  interaction: content_browser_navigation,
})
const [{ refresh: retry_story }] = await Promise.all([story_detail.ready, attachment_panel.ready])
const attachment_workspace = attachment_panel.catalog
const can_manage_content = computed(() => has_permission(user.value, 'content_access', 'full'))

useHead({
  title: computed(() => story.value ? `蠢猪档案 - ${story.value.title}` : undefined),
})

const story_query = useContentStories()
await story_query.ready
const { stories } = story_query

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
