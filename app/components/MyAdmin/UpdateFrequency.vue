<template>
  <p class="flex flex-wrap items-baseline text-xs text-slate-500 dark:text-slate-400">
    <span><MyIcon name="lucide:refresh-cw" class="me-1" aria-hidden="true" />{{ pollSeconds ? `每 ${pollSeconds} 秒` : automatic ? '自动' : '手动' }}；</span>
    <time v-if="timestamp" :datetime="timestamp">{{ relative_time(timestamp, true) }} 更新</time>
    <span v-else>—</span>
  </p>
</template>

<script setup lang="ts">
import { useAdminRelativeTime } from '~/features/admin/status'

const props = defineProps<{ pollSeconds?: number | null, automatic?: boolean, updatedAt?: Date | null }>()
const timestamp = computed(() => props.updatedAt?.toISOString())
const relative_time = useAdminRelativeTime()
</script>
