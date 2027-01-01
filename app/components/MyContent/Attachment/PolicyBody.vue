<template>
  <MyContentHtmlPreview :view="view" :folder-openable="!! directory?.folders.length" @folder-open="open" />
  <MyDialog v-model:visible="visible" :header="folder" panel_class="max-w-xl [overflow-wrap:anywhere]">
    <ul v-if="files.length" class="grid grid-cols-1 gap-2" aria-label="目录文件">
      <li v-for="file in files" :key="file.name" class="min-w-0">
        <MyContentHtmlLinkCard source-kind="file" :display-path="relative_name(file.name)" :resource="{ status: 'ready', url: file.url, title: relative_name(file.name), bytes: file.size }" />
      </li>
    </ul>
    <p v-else class="py-4 text-center text-sm text-muted-color" role="status">
      此目录没有可打开的文件。
    </p>
  </MyDialog>
</template>

<script setup lang="ts">
import type { ContentHtmlView } from '@shared/content-html-view'

const props = defineProps<{
  view: Pick<ContentHtmlView, 'nodes'>
  directory?: { folders: readonly string[], files: readonly { name: string, url: string, size: number, ancestors: readonly string[] }[] }
}>()
const folder = ref('')
const visible = ref(false)
const files = computed(() => props.directory?.files.filter(file => file.ancestors.includes(folder.value)) ?? [])
function relative_name(path: string) {
  return path.split('/').slice(folder.value.split('/').length).join('/')
}
function open(path: string) {
  if (! props.directory?.folders.includes(path))
    return
  folder.value = path
  visible.value = true
}
watch(() => props.directory, () => {
  visible.value = false
})
</script>
