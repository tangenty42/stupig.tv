<template>
  <section>
    <MyContentStmlEditor
      v-model="source" kind="story" entry-id="1"
      :attachments="attachments" :nodes="nodes" :workspace-drag="drag" :lookup-references="lookup"
    >
      <template #attachments>
        <div v-for="file in attachments" :key="file.id" draggable="true" @dragstart="start($event, [file])">
          {{ file.file_name }}
        </div>
        <div draggable="true" @dragstart="start($event, attachments)">
          两个附件
        </div>
      </template>
    </MyContentStmlEditor>
    <pre data-testid="source">{{ source }}</pre>
  </section>
</template>

<script setup lang="ts">
import type { ContentAttachment, ContentWorkspaceNode } from '@shared/types/content'
import type { ReferenceEditorLookup } from '@stupig/stml/reference-editor-types'
import type { WorkspaceDrag } from '~/features/content/attachments/drag-transfer'
import { set_content_attachment_drag_data, start_workspace_drag } from '~/features/content/attachments/drag-transfer'

const source = ref('---\ntitle: 测试\ncover: # 封面\n---\n\n<p>正文</p>\n')
const drag = shallowRef<WorkspaceDrag>()
const attachments = [
  { id: 42, file_name: 'cover.png', mime_type: 'image/png', file_size: 42, url: null, is_image: true },
  { id: 43, file_name: 'note.txt', mime_type: 'text/plain', file_size: 43, url: null, is_image: false },
] satisfies ContentAttachment[]
const nodes: ContentWorkspaceNode[] = attachments.map(attachment => ({
  id: attachment.id, path: attachment.file_name, name: attachment.file_name, kind: 'file', parent_id: 1, version: 'v', attachment,
}))
const lookup: ReferenceEditorLookup = async ({ ids, names }) => ({
  ids: ids.map((id) => {
    const file = attachments.find(file => String(file.id) === id.id)
    return file ? { ... id, name: file.file_name, image: file.is_image } : null
  }),
  names: names.map(() => []),
})

function start(event: DragEvent, files: typeof attachments) {
  const targets = nodes.filter(node => files.some(file => file.id === node.id))
  drag.value = start_workspace_drag(event, targets.map(({ id, version }) => ({ id, version, movable: true })))
  set_content_attachment_drag_data(event, { ... files[0]!, file_names: files.map(file => file.file_name) })
}
</script>
