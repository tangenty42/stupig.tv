<template>
  <div class="min-w-0">
    <MyContentEntryHeader v-bind="header ?? { title: '—' }" :toolbar-props="{ label: `${config.name}操作`, ... toolbar }">
      <template #actions="{ text }">
        <slot name="actions" :text="text" />
        <Button
          v-if="commands?.publish"
          :text="text"
          :label="commands.status.publishLabel"
          aria-keyshortcuts="Control+Alt+P Meta+Alt+P"
          :title="`${commands.status.publishLabel} (Ctrl+Alt+P / ⌘⌥P)`"
          size="small"
          :loading="commands.publishing"
          :disabled="! commands.status.publishable"
          @click="publish"
        >
          <template #icon>
            <MyIcon name="lucide:check" />
          </template>
        </Button>
      </template>
      <template v-if="$slots.labels" #labels>
        <slot name="labels" />
      </template>
      <template v-if="$slots['secondary-labels']" #secondary-labels>
        <slot name="secondary-labels" />
      </template>
    </MyContentEntryHeader>
    <slot name="notice" />
    <MyHeightSection tag="section" class="mt-6">
      <MyContentStmlEditor
        ref="stml_editor"
        v-model="source"
        :kind="kind"
        :entry-id="entryId"
        v-bind="$attrs"
        :history-key="historyKey"
        :attachments="panel ? panel.catalog.data.value?.attachments ?? null : []"
        :workspace-drag="panel?.drag?.value"
        :nodes="reference_nodes"
        :attachments-failure="attachment_completion_failure(panel?.catalog)"
        :folders="panel?.catalog.data.value?.folders"
        :system-folders="system_folders"
        :referenced-paths="panel?.referenced_paths?.value"
        @files-dropped="on_editor_files_dropped"
        @files-pasted="on_editor_files_pasted"
        @attachment-drop-outside="on_attachment_drop_outside"
      >
        <template #toolbar-start>
          <MyContentEditorStatus v-if="commands" :commands="commands" />
        </template>
        <template #attachments>
          <MyContentAttachmentWorkspace v-if="panel" :controller="panel" :dialogs="false" layout="stack" class="h-full" />
          <div v-else class="py-10 text-center text-sm text-muted-color">
            {{ config.attachmentHint }}
          </div>
        </template>
      </MyContentStmlEditor>
    </MyHeightSection>
    <MyHeightSection tag="section">
      <div v-show="stml_editor?.editor_mode !== 'preview'" class="mt-12">
        <MyDivider>附件</MyDivider>
        <div class="mt-6 transition-colors">
          <MyContentAttachmentWorkspace v-if="panel" :controller="panel" />
          <div v-else class="py-10 text-center text-sm text-muted-color">
            {{ config.attachmentHint }}
          </div>
        </div>
      </div>
    </MyHeightSection>
    <MyDialog v-model:visible="paste_visible" header="命名">
      <MyFileNameInput v-model="paste_name" :suffix="paste_name_suffix" aria-label="附件名称" @keydown.enter="submit_paste" />
      <template #footer>
        <Button label="上传" :disabled="! paste_name.trim()" @click="submit_paste">
          <template #icon>
            <MyIcon name="lucide:check" />
          </template>
        </Button>
      </template>
    </MyDialog>
  </div>
</template>

<script setup lang="ts">
import type { ContentKind } from '@shared/content/kinds'
import type { ContentAttachment } from '@shared/types/content'
import type EntryHeader from './EntryHeader.vue'
import type EntryToolbar from './EntryToolbar.vue'
import type MyContentStmlEditor from './Stml/Editor.vue'
import type { useAttachmentPanel } from '~/features/content/attachments/panel'
import type { EditorCommands } from '~/features/content/editor/editor-messages'
import type { AttachmentUploadPick } from '~/features/content/uploads/picks'
import { attachment_name_illegal_chars, split_attachment_editable_name } from '@shared/content/attachment-path'
import { workspace_drop } from '~/features/content/attachments/drag-transfer'
import { attachment_completion_failure, provideEditorConfig } from '~/features/content/editor/editor-config'

defineOptions({ inheritAttrs: false })
const props = defineProps<{
  kind: ContentKind
  entryId: string | null
  historyKey?: number
  commands?: EditorCommands
  header: InstanceType<typeof EntryHeader>['$props'] | null
  toolbar?: InstanceType<typeof EntryToolbar>['$props']
  panel?: ReturnType<typeof useAttachmentPanel>
  uploadPicks: (picks: AttachmentUploadPick[], insert: ((html: string, file?: ContentAttachment) => boolean) | null) => void
}>()
const config = provideEditorConfig(() => props.kind)
const source = defineModel<string>({ required: true })
const stml_editor = useTemplateRef<InstanceType<typeof MyContentStmlEditor>>('stml_editor')
const paste_visible = ref(false)

function publish() {
  const commands = props.commands
  if (! commands?.publish || commands.publishing || ! commands.status.publishable)
    return
  commands.publish()
}

function publish_shortcut(event: KeyboardEvent) {
  // Option+P can produce π on macOS. Keep publication separate from all Enter shortcuts.
  if (event.defaultPrevented || (event.code !== 'KeyP' && event.key.toLowerCase() !== 'p')
    || event.ctrlKey === event.metaKey || ! event.altKey || event.shiftKey || (event.ctrlKey && event.getModifierState('AltGraph'))
    || event.isComposing || event.keyCode === 229) {
    return
  }
  const target = event.target
  if (target instanceof Element && target !== document.body && ! target.closest('.cm-content, .story-preview-pane'))
    return
  if (paste_visible.value || document.querySelector('[aria-modal="true"], [role="alertdialog"]'))
    return
  event.preventDefault()
  if (event.repeat)
    return
  if (props.commands?.preview)
    props.commands.preview()
  else
    publish()
}
onMounted(() => window.addEventListener('keydown', publish_shortcut))
onBeforeUnmount(() => window.removeEventListener('keydown', publish_shortcut))

defineExpose({
  validate: (text?: string) => stml_editor.value?.validate(text) ?? null,
  format_for_save: () => stml_editor.value?.format_for_save?.(),
})

function on_editor_files_dropped(picks: AttachmentUploadPick[], position: number | null) {
  void props.uploadPicks(picks, upload_insertion(position))
}

function upload_insertion(position: number | null) {
  return position === null ? null : stml_editor.value?.track_upload_insertion(position) ?? (() => false)
}
const system_folders = computed(() => props.panel?.catalog.data.value?.nodes?.filter(node => node.system_folder))
const reference_nodes = computed(() => props.panel?.catalog.data.value?.nodes?.filter(node => ! node.system_folder))
const paste_name = ref('')
const paste_name_suffix = ref('')
let paste_pick: { pick: AttachmentUploadPick, insert: ReturnType<typeof upload_insertion> } | null = null
watch(() => props.historyKey, () => {
  // Keep the pending upload name on reacquisition, but retire the old caret.
  if (paste_pick)
    paste_pick.insert = null
}, { flush: 'sync' })
watch([() => props.panel, () => props.panel?.current_id?.value], () => {
  paste_pick = null
  paste_visible.value = false
}, { flush: 'sync' })
watch(paste_visible, (open) => {
  if (! open)
    paste_pick = null
}, { flush: 'sync' })
function on_editor_files_pasted(picks: AttachmentUploadPick[], position: number | null) {
  const insert = upload_insertion(position)
  if (picks.length !== 1)
    return void props.uploadPicks(picks, insert)
  paste_pick = { pick: picks[0]!, insert }
  // Same split as the ordinary rename prompt: only the stem is editable, the
  // extension stays a fixed suffix so a paste cannot change the file type.
  // The locked suffix is filtered too: a raw clipboard name can carry illegal
  // characters past the last dot (`.png:`) and the submit must stay clean.
  const filename = picks[0]!.file_name.replace(/^[ .]+|[ .]+$/gu, edge => '_'.repeat(edge.length))
  const parts = split_attachment_editable_name(filename)
  paste_name.value = parts.editable
  paste_name_suffix.value = parts.locked.replace(attachment_name_illegal_chars, '_')
  paste_visible.value = true
}
function submit_paste() {
  const held = paste_pick
  if (! held || ! paste_name.value.trim())
    return
  paste_visible.value = false
  paste_pick = null
  void props.uploadPicks([{ ... held.pick, file_name: `${paste_name.value}${paste_name_suffix.value}` }], held.insert)
}
function on_attachment_drop_outside(event: DragEvent) {
  const attachment_panel = props.panel
  if (! attachment_panel)
    return
  const targets = workspace_drop(event, attachment_panel.drag.value, attachment_panel.catalog.data.value?.nodes ?? [], true)
    .filter(node => node.parent_id !== attachment_panel.root_id.value)
    .map(node => ({ id: node.id, version: node.version }))
  if (targets.length)
    void attachment_panel.execute({ operation: 'move', targets, parent_id: attachment_panel.root_id.value })
}
</script>
