<template>
  <MyContentHtmlPreview v-if="preview.view" :view="preview.view" :viewer-key="viewer_key" :flow-spans="flow_spans" />
  <p v-else class="py-10 text-center text-sm text-slate-400 dark:text-slate-500">
    {{ preview.failed ? '由于致命错误，渲染失败' : '暂无可预览内容' }}
  </p>
</template>

<script setup lang="ts">
import type { ContentHtmlView } from '@shared/content-html-view'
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

interface DraftPreviewState {
  view: Pick<ContentHtmlView, 'nodes'> | null
  failed: boolean
}

// Catalogs and projected nodes are plain data. Keep array order and compare
// object fields by name so a new response can reuse an equivalent value.
function same_preview_data(left: unknown, right: unknown): boolean {
  if (left === right)
    return true
  if (! left || ! right || typeof left !== 'object' || typeof right !== 'object')
    return false
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length
      && left.every((item, index) => same_preview_data(item, right[index]))
  }

  const left_fields = left as Record<string, unknown>
  const right_fields = right as Record<string, unknown>
  const keys = Object.keys(left_fields)
  return keys.length === Object.keys(right_fields).length && keys.every(key =>
    Object.hasOwn(right_fields, key) && same_preview_data(left_fields[key], right_fields[key]))
}

function stable_catalog<T>(read: () => readonly T[]) {
  return computed<readonly T[]>((previous) => {
    const next = read()
    return previous && same_preview_data(previous, next) ? previous : next
  })
}

const origin = useRequestURL().origin
const viewer_key = computed(() => props.publicView ? 'draft-public' : 'draft-private')
const attachments = stable_catalog(() => props.attachments)
const folders = stable_catalog(() => props.folders)
const stories = stable_catalog(() => props.stories)
const archive = computed(() => parseArchive(props.source))
const preview = computed<DraftPreviewState>((previous) => {
  const document = archive.value
  if (! document.nodes.some(node => node.type === 'element' || node.text.trim())) {
    const failed = !! props.source.trim() && document.diagnostics.some(issue => issue.severity === 'error')
    return { view: null, failed }
  }
  const presentation = ! props.publicView && ! document.meta ? { ... document, meta: { title: '' } } : document
  const view = projectAuthoredContentHtml(presentation, props.source, {
    canReadPrivate: ! props.publicView,
    attachments: attachments.value,
    folders: folders.value,
    stories: stories.value,
    origin,
  })
  const failed = view === null
  // Layout refreshes depend on the view reference. The renderer reads only
  // the projected body, and source edits still refresh the scroll spans below.
  if (previous?.failed === failed && same_preview_data(previous.view?.nodes, view?.nodes))
    return previous
  return { view: view && { nodes: view.nodes }, failed }
})
const flow_spans = computed(() => {
  const { view } = preview.value
  return view ? flow_scroll_spans(props.source, archive.value, view) : undefined
})
</script>
