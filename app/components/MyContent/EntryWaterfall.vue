<template>
  <div class="grid items-start gap-4" :class="{ 'grid-cols-2': wide }">
    <div v-for="(column, index) in columns" :key="index" class="flex min-w-0 flex-col gap-4">
      <slot :items="column" />
    </div>
  </div>
</template>

<script setup lang="ts" generic="T">
const props = defineProps<{ items: T[] }>()
// Keep the server and first client render in reading order before splitting the columns.
const mounted = useMounted()
const desktop = useMediaQuery('(min-width: 640px)')
const wide = computed(() => mounted.value && desktop.value)
const columns = computed(() => {
  if (! wide.value)
    return [props.items]
  return [props.items.filter((_, i) => i % 2 === 0), props.items.filter((_, i) => i % 2 === 1)]
})
</script>
