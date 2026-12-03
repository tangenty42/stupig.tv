<template>
  <MyContentHtmlPreview v-if="view" :view="view" :viewer-key="viewer_key" :flow-spans="flow_spans" />
  <p v-else class="py-10 text-center text-sm text-slate-400 dark:text-slate-500">
    暂无可预览内容
  </p>
</template>

<script setup lang="ts">
import type { ContentStoryAttachment, ContentStorySummary } from '@shared/types/content'
import { projectAuthoredContentHtml } from '@shared/content-html-view'
import { flow_scroll_spans } from '~/features/content/markdown/preview/flow-scroll-anchors'
import { parseArchive } from '../../../../prototypes/story-html/src/core'

const props = defineProps<{
  source: string
  attachments: readonly ContentStoryAttachment[]
  folders: readonly string[]
  stories: readonly ContentStorySummary[]
  publicView: boolean
}>()

const origin = useRequestURL().origin
const viewer_key = computed(() => props.publicView ? 'draft-public' : 'draft-private')
const archive = computed(() => parseArchive(props.source))
const view = computed(() => {
  const document = archive.value
  if (! document.nodes.some(node => node.type === 'element' || node.text.trim()))
    return null
  const presentation = ! props.publicView && ! document.meta ? { ... document, meta: { title: '' } } : document
  return projectAuthoredContentHtml(presentation, props.source, {
    canReadPrivate: ! props.publicView,
    attachments: props.attachments,
    folders: props.folders,
    stories: props.stories,
    origin,
  })
})
const flow_spans = computed(() => view.value ? flow_scroll_spans(props.source, archive.value, view.value) : undefined)
</script>
