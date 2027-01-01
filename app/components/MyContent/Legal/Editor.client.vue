<template>
  <MyContentEditorWorkspace
    ref="workspace"
    v-model="source"
    kind="legal"
    :commands="commands"
    :history-key="historyKey"
    :view-state-key="user ? `legal:${user.id}:${entryId}` : null"
    :toolbar="{ backTo: `/legal/${entryKey}`, backLabel: '返回协议详情' }"
    :header="{ title: metadata?.title || '—', desc: metadata?.description }"
    :entry-id="entryId"
    :readonly="readonly"
    :extra-issue="diagnostic"
    :panel="panel"
    :upload-picks="upload"
    :lookup-references="content.reference_targets"
    @references="report"
  >
    <template #labels>
      <slot name="labels" />
    </template>
    <template #actions>
      <slot name="actions" />
    </template>
    <template #notice>
      <slot name="notice" />
    </template>
  </MyContentEditorWorkspace>
</template>

<script setup lang="ts">
import type { PolicyKind } from '@shared/policies'
import type { ReferenceEditorSnapshot } from '@stupig/stml/reference-editor'
import type EditorWorkspace from '~/components/MyContent/EditorWorkspace.vue'
import type { EditorCommands } from '~/features/content/editor/editor-messages'
import type { LintListItem } from '~/features/content/stml/editor/diagnostics'
import { normalize_stml_line_endings } from '@shared/content/source'
import { parse_policy_stml, policy_header_metadata, PolicySourceError } from '@shared/policies'
import { editorPosition } from '@stupig/stml/reference-editor'
import { editor_uploads } from '~/features/content/attachments/completion'
import { useAttachmentPanel } from '~/features/content/attachments/panel'
import { content_browser_navigation } from '~/features/content/browser-navigation'

import { diagnostic_location, editor_messages } from '~/features/content/editor/editor-messages'
import { editor_front_matter } from '~/features/content/stml/header'

const props = defineProps<{ kind: PolicyKind, entryId: string, entryKey: string, readonly?: boolean, unsaved?: boolean, commands?: EditorCommands, historyKey?: number, serverIssue?: { from: number, message: string } }>()
const emit = defineEmits<{ references: [snapshot: ReferenceEditorSnapshot] }>()
const source = defineModel<string>({ required: true })
const workspace = useTemplateRef<InstanceType<typeof EditorWorkspace>>('workspace')
defineExpose({ format_for_save: () => workspace.value?.format_for_save() })
const { user } = useAuth()
const { content } = useApi()
const snapshot = shallowRef<ReferenceEditorSnapshot>()
const panel = useAttachmentPanel({ scope: Number(props.entryId), unsaved: () => !! props.unsaved, source: () => source.value, interaction: content_browser_navigation, kind: 'legal' })
function report(value: ReferenceEditorSnapshot) {
  snapshot.value = value
  emit('references', value)
}
const toast = useMyToast()
const upload: InstanceType<typeof EditorWorkspace>['$props']['uploadPicks'] = (picks, insert) => {
  const target = workspace.value
  const session = props.historyKey
  const writable = ! props.readonly
  void panel.start(editor_uploads(picks, insert, {
    current: () => !! target && target === workspace.value,
    writable: () => writable && ! props.readonly && session === props.historyKey,
    failed: () => toast.info(editor_messages.insert_failed),
  }))
}

const header_source = computed(() => editor_front_matter(source.value))
const metadata = computed(() => policy_header_metadata(header_source.value, props.kind))
const origin = useRuntimeConfig().public.site.url
const diagnostic = computed<LintListItem | undefined>(() => {
  const revision = snapshot.value
  const current = revision?.source === source.value ? revision : undefined
  const normalized = normalize_stml_line_endings(source.value)
  const server = diagnostic_location(current, source.value, props.serverIssue?.from, props.serverIssue?.message ?? '')
  if (server)
    return { ... server, severity: 'error', source: 'stml' }
  try {
    parse_policy_stml(normalized, props.kind, false, origin)
    return undefined
  }
  catch (e) {
    if (! (e instanceof PolicySourceError))
      throw e
    const from = current ? editorPosition(current, e.from) : e.from
    return {
      from,
      line: (current?.text ?? normalized).slice(0, from).split('\n').length,
      code: e.code,
      severity: 'error',
      message: e.reason,
      source: e.source,
    }
  }
})
</script>
