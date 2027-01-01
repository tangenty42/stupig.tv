<template>
  <MyContentHtmlPreview v-if="preview.view" :view="preview.view" :viewer-key="viewer_key" :flow-spans="flow_spans" />
  <MyLoadError v-else-if="preview.failed" class="my-6" :message="config.previewFailed" />
  <p v-else role="status" class="py-10 text-center text-sm text-slate-400 dark:text-slate-500">
    {{ config.previewEmpty }}
  </p>
</template>

<script setup lang="ts">
import type { ContentHtmlView } from '@shared/content-html-view'
import type { ContentKind } from '@shared/content/kinds'
import type { ContentAttachment, ContentStorySummary, ContentWorkspaceNode } from '@shared/types/content'
import type { ReferenceEditorTarget } from '@stupig/stml/reference-editor-types'
import { projectAuthoredContentHtml } from '@shared/content-html-view'
import { parseArchive } from '@stupig/stml'
import { editor_config } from '~/features/content/editor/editor-config'
import { same_preview_data } from '~/features/content/stml/preview/data-equality'
import { flow_scroll_spans } from '~/features/content/stml/preview/flow-scroll-anchors'

const props = defineProps<{
  kind: ContentKind
  source: string
  attachments: readonly ContentAttachment[]
  folders: readonly string[]
  nodes?: readonly ContentWorkspaceNode[]
  attachmentsLoading?: boolean
  stories: readonly ContentStorySummary[]
  publicView: boolean
  blocked?: boolean
  targets?: readonly ReferenceEditorTarget[]
  pendingCards?: 'initial' | readonly string[]
  storiesLoading?: boolean
}>()

interface DraftPreviewState {
  view: Pick<ContentHtmlView, 'nodes'> | null
  failed: boolean
}

function stable_catalog<T>(read: () => readonly T[]) {
  return computed<readonly T[]>((previous) => {
    const next = read()
    return previous && same_preview_data(previous, next) ? previous : next
  })
}

const config = computed(() => editor_config(props.kind))
const public_view = computed(() => ! config.value.privateContent || props.publicView)
const origin = useRuntimeConfig().public.site.url || useRequestURL().origin
const viewer_key = computed(() => public_view.value ? 'draft-public' : 'draft-private')
const attachments = stable_catalog(() => props.attachments)
const folders = stable_catalog(() => props.folders)
const stories = stable_catalog(() => props.stories)
const folder_targets = computed(() => {
  const folders = new Map(props.targets?.filter(target => target.scheme === 'att' && target.folder).map(target => [target.id, target.name]))
  for (const node of props.nodes ?? []) {
    if (node.kind === 'folder' && ! node.system_folder)
      folders.set(String(node.id), node.path)
  }
  return folders
})
const archive = computed(() => parseArchive(props.source, { kind: props.kind }))
const preview = computed<DraftPreviewState>((previous) => {
  if (props.blocked && props.source.trim())
    return { view: null, failed: true }
  const document = archive.value
  if (! document.nodes.some(node => node.type === 'element' || node.text.trim())) {
    const failed = !! props.source.trim() && document.diagnostics.some(issue => issue.severity === 'error')
    return { view: null, failed }
  }
  const view = projectAuthoredContentHtml(document, props.source, {
    canReadPrivate: ! public_view.value,
    attachments: attachments.value,
    folders: folders.value,
    stories: stories.value,
    pendingCards: props.pendingCards === 'initial' ? 'initial' : new Set(props.pendingCards),
    storiesLoading: props.storiesLoading,
    entryTargets: props.targets && new Map(props.targets.filter(target => target.scheme !== 'att').map(target => [`${target.scheme}/${target.id}/${target.version ?? ''}`, { id: target.id, key: target.key ?? null, title: target.name, description: target.description, policy: target.policy }])),
    folderTargets: folder_targets.value,
    attachmentsLoading: props.attachmentsLoading,
    historicalReferences: props.targets ? new Map() : undefined,
    origin,
  })
  const failed = view === null
  // Keep the nodes and their scroll spans paired when the body is equivalent.
  if (previous?.failed === failed && same_preview_data(previous.view?.nodes, view?.nodes))
    return previous
  return { view: view && { nodes: view.nodes }, failed }
})
const flow_spans = computed(() => {
  const { view } = preview.value
  return view ? flow_scroll_spans(props.source, archive.value, view) : undefined
})
</script>
