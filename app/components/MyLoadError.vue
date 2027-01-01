<template>
  <div role="alert" class="flex flex-wrap items-center justify-center gap-2 py-3 text-sm text-red-600 dark:text-red-400">
    <span class="flex min-w-0 items-center gap-2">
      <MyIcon name="lucide:circle-alert" class="shrink-0" aria-hidden="true" />
      <span class="break-words">{{ message }}</span>
    </span>
    <slot />
  </div>
</template>

<script setup lang="ts">
defineProps<{ message: string }>()
</script>
