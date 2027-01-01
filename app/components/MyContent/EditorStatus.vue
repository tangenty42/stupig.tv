<template>
  <div
    role="group"
    aria-label="草稿操作"
    class="flex flex-wrap items-center gap-1 text-xs"
    :class="status.error ? 'text-red-500 dark:text-red-400' : 'text-slate-500 dark:text-slate-400'"
  >
    <MyIcon
      :name="status.icon"
      class="mr-1 align-text-bottom"
      :class="{ 'animate-spin': status.pending }"
    />
    <span role="status">{{ status.label }}</span>
    <Button
      v-if="status.discardable"
      label="舍弃草稿"
      size="small"
      text
      severity="danger"
      class="!px-1.5 !py-1 !text-xs"
      @click="commands.discard($event)"
    />
    <MyAppUpdateButton @refresh="commands.refresh()" />
  </div>
</template>

<script setup lang="ts">
import type { EditorCommands } from '~/features/content/editor/editor-messages'

const props = defineProps<{ commands: EditorCommands }>()
const status = computed(() => props.commands.status)
</script>
