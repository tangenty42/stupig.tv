<template>
  <NuxtLink :to="story ? `/content/${story.id}` : draft!.story_id ? `/content/${draft!.story_id}/edit` : `/content/draft-${draft!.id}/edit`" class="story-card watermark">
    <MyContentStoryWatermark v-if="story" :labels="story.labels" />
    <span v-if="story?.cover" class="story-card-cover">
      <MyContentStoryCover
        :src="story_front_cover_url(static_url, story.cover, story.cover_url)"
        :alt="cover_alt(story.cover, story.title)"
        :image="story.cover_image"
      />
    </span>
    <div class="story-card-body">
      <template v-if="story">
        <div class="mt-0.5 flow-root w-full text-left">
          <span v-if="story.visit_total !== undefined" class="story-card-visit-count float-right ms-2 whitespace-nowrap tabular-nums">
            <MyIcon name="lucide:eye" size="1em" class="me-1" />
            <span class="sr-only">访问次数</span>
            <span>{{ story.visit_total }}</span>
          </span>
          <span class="story-card-title">{{ story.title }}</span>
        </div>
        <span v-if="story.desc" class="story-card-desc w-full text-left">{{ story.desc }}</span>
        <div v-if="pinned || labels.length || story.event_dates.length" class="mt-2 w-full flex flex-wrap items-end gap-2">
          <span v-if="pinned || labels.length" class="flex flex-wrap gap-1">
            <MyBadge v-if="pinned" type="info">
              <span><MyIcon name="lucide:pin" size="1em" class="me-1" />置顶</span>
            </MyBadge>
            <MyBadge
              v-for="label in labels"
              :key="label"
              type="info"
              :outlined="! active_labels?.has(label)"
            >
              {{ label }}
            </MyBadge>
          </span>
          <span v-if="story.event_dates.length" class="story-card-date ml-auto">
            {{ format_event_range(story.event_precision, story.event_dates, time_context.timezone) }}
          </span>
        </div>
      </template>
      <template v-else-if="draft">
        <span class="story-card-title mt-0.5">{{ draft.title }}</span>
        <div class="mt-2 w-full flex flex-wrap items-end gap-2">
          <MyBadge type="info" outlined>
            {{ draft.story_id ? '修改草稿' : '未发布' }}
          </MyBadge>
          <span class="story-card-date ml-auto">更新于 {{ format_event_entry('day', draft.updated_at, time_context.timezone) }}</span>
        </div>
      </template>
    </div>
  </NuxtLink>
</template>

<script setup lang="ts">
import type { ContentStorySummary } from '@shared/types/content'
import type { ContentDraftSummary } from '@shared/types/content-draft'
import { story_pinned } from '@shared/types/content'
import { format_event_entry, format_event_range } from '~/features/content/event'
import { cover_alt, story_front_cover_url } from '~/features/content/story-cover'
import { visible_story_labels } from '~/features/content/story-presentation'

const props = defineProps<{
  story?: ContentStorySummary
  draft?: ContentDraftSummary
  active_labels?: Set<string>
}>()

const static_url = useStaticUrl()
const time_context = useDisplayTimeContext()

const pinned = computed(() => story_pinned(props.story?.labels ?? []))
const labels = computed(() => visible_story_labels(props.story?.labels ?? []))
</script>

<style scoped>
/* The tier SVG watermark is shared with StoryHeader. The card itself is
   unpadded and the text rows own the inset instead,
   so a cover spans the card edge to edge without having to cancel a padding
   it does not know. */
.story-card {
  @apply flex w-full min-w-0 flex-col rounded-sm text-sm leading-5 transition-all duration-300;
  background-color: var(--content-card-surface);
}

.story-card > :not(.story-watermark-image),
.story-card-body > * {
  @apply min-w-0 max-w-full;
}

.story-card-body {
  @apply flex w-full flex-col items-center gap-1 px-4 py-3;
}

.story-card:hover,
.story-card:focus-visible {
  @apply border-primary brightness-90;
}

.story-card-title {
  @apply break-words text-xl font-bold text-slate-800 dark:text-slate-100;
}

.story-card-date,
.story-card-visit-count {
  @apply text-xs text-slate-400 dark:text-slate-500;
}

.story-card-visit-count {
  @apply leading-7;
}

/* The cover follows the card's top corners and meets the summary edge to edge. */
.story-card-cover {
  @apply relative w-full shrink-0 overflow-hidden rounded-t-sm;
}

.story-card-desc {
  @apply break-words text-sm text-slate-500 dark:text-slate-400;
}
</style>
