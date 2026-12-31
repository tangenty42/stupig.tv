<template>
  <MyContentEntryCard
    v-bind="summary"
    :cover-priority="coverPriority"
    :cover="story?.cover" :cover-url="story?.cover_url" :cover-image="story?.cover_image"
    :to="story ? story_path(story.id) : draft!.story_id ? story_edit_path(draft!.story_id) : story_draft_path(draft!.id)"
  />
</template>

<script setup lang="ts">
import type { ContentStorySummary } from '@shared/types/content'
import type { ContentDraftSummary } from '@shared/types/content-draft'
import { story_draft_path, story_edit_path, story_path } from '@shared/content/story-path'
import { story_card_summary, story_draft_labels } from '~/features/content/kinds/story/story-presentation'

const props = defineProps<{
  story?: ContentStorySummary
  coverPriority?: 'high' | 'eager'
  draft?: ContentDraftSummary
  active_labels?: Set<string>
}>()

const time_context = useDisplayTimeContext()
const summary = computed(() => props.story
  ? story_card_summary(props.story, time_context.value.timezone, props.active_labels)
  : {
      title: props.draft!.title,
      date: `${relative_time_format(props.draft!.updated_at, time_context.value, { expected: 'past' })} 更新`,
      labels: story_draft_labels(props.draft!, props.active_labels),
    })
</script>
