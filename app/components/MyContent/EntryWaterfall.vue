<template>
  <div class="grid items-start gap-4" :class="{ 'grid-cols-2': wide }">
    <div
      v-for="(column, index) in columns" :key="index" class="min-w-0 gap-4"
      :class="wide ? 'flex flex-col' : 'grid grid-cols-1 items-start sm:grid-cols-2'"
    >
      <slot :items="column" />
    </div>
  </div>
</template>

<script setup lang="ts" generic="T">
const props = defineProps<{ items: T[] }>()
// CSS gives the SSR cards their final widths before JS packs each column independently.
const mounted = useMounted()
const desktop = useMediaQuery('(min-width: 640px)')
const wide = computed(() => mounted.value && desktop.value)
const columns = computed(() => {
  if (! wide.value)
    return [props.items]
  return [props.items.filter((_, i) => i % 2 === 0), props.items.filter((_, i) => i % 2 === 1)]
})
</script>
