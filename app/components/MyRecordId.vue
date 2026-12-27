<template>
  <span class="inline-flex max-w-full items-center gap-1 align-baseline tabular-nums" @click.stop>
    <NuxtLink v-if="type === 'user'" :to="`/u/${id}`" target="_blank" rel="noopener noreferrer" class="link min-w-0 break-all text-left">
      {{ label }}
    </NuxtLink>
    <button
      v-else-if="linked && (type === 'action' || type === 'audit')" type="button"
      class="link min-w-0 break-all text-left"
      :data-target="type" :disabled="disabled" @click="emit('open', { type, id })"
    >
      {{ label }}
    </button>
    <span v-else class="min-w-0 break-all">{{ label }}</span>
    <button
      v-if="! compact" type="button" :aria-label="`复制 ${label}`" :title="`复制 ${label}`"
      class="inline-flex shrink-0 items-center rounded p-1 text-muted-color hover:text-primary focus-visible:outline-primary" @click="copy"
    >
      <MyIcon name="lucide:copy" aria-hidden="true" />
    </button>
  </span>
</template>

<script setup lang="ts">
import type { RecordTarget, RecordType } from '~/features/admin/record-id'
import { prefixes } from '~/features/admin/record-id'

const props = defineProps<{ type: RecordType, id: string, linked?: boolean, compact?: boolean, disabled?: boolean }>()
const emit = defineEmits<{ open: [target: RecordTarget] }>()
const label = computed(() => `${prefixes[props.type]} #${props.id}`)
const toast = useMyToast()

async function copy() {
  try {
    await navigator.clipboard.writeText(label.value)
    toast.ok('已复制编号')
  }
  catch { toast.error('复制失败，请检查剪贴板权限后重试') }
}
</script>
