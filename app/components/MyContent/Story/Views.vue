<template>
  <span class="story-views whitespace-nowrap tabular-nums">
    <MyIcon name="lucide:eye" size="1em" class="me-1" />
    <span class="sr-only">浏览量</span>
    <span :title="total?.toString()">{{ total == null ? '—' : format_count(total) }}</span>
  </span>
</template>

<script setup lang="ts">
defineProps<{ total?: number | null }>()
</script>
