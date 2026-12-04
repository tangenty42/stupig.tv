<template>
  <MyContentHtmlPreview v-if="preview.view" :view="preview.view" :viewer-key="viewer_key" :flow-spans="flow_spans" />
  <p v-else class="py-10 text-center text-sm text-slate-400 dark:text-slate-500">
    {{ preview.failed ? '由于致命错误，渲染失败' : '暂无可预览内容' }}
  </p>
</template>

<script setup lang="ts">
import type { ContentStoryAttachment, ContentStorySummary } from '@shared/types/content'
import { projectAuthoredContentHtml } from '@shared/content-html-view'
import { parseArchive } from '@stupig/stml'
import { flow_scroll_spans } from '~/features/content/markdown/preview/flow-scroll-anchors'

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
const preview = computed(() => {
  const document = archive.value
  if (! document.nodes.some(node => node.type === 'element' || node.text.trim())) {
    const failed = !! props.source.trim() && document.diagnostics.some(issue => issue.severity === 'error')
    return { view: null, failed }
  }
  const presentation = ! props.publicView && ! document.meta ? { ... document, meta: { title: '' } } : document
  const view = projectAuthoredContentHtml(presentation, props.source, {
    canReadPrivate: ! props.publicView,
    attachments: props.attachments,
    folders: props.folders,
    stories: props.stories,
    origin,
  })
  return { view, failed: view === null }
})
const flow_spans = computed(() => {
  const { view } = preview.value
  return view ? flow_scroll_spans(props.source, archive.value, view) : undefined
})
</script>
