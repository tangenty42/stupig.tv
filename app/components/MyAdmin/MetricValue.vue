<template>
  <dd ref="cell" class="mt-1 overflow-clip text-2xl font-medium leading-none tabular-nums" :title="percentOf == null ? String(value) : `${value} / ${percentOf}`">
    <span ref="number" class="block w-max origin-left whitespace-nowrap">{{ display }}</span>
  </dd>
</template>

<script setup lang="ts">
const props = defineProps<{ value: number, percentOf?: number }>()
const display = computed(() => {
  if (props.percentOf == null)
    return format_count(props.value)
  return props.percentOf > 0 ? format_count(100 * props.value / props.percentOf, '%') : '—'
})
const cell = useTemplateRef('cell')
const number = useTemplateRef('number')

// Transforms leave the measured text width intact when the column grows again.
let available = 0
let natural = 0
useResizeObserver([cell, number], (entries) => {
  for (const entry of entries) {
    if (entry.target === cell.value)
      available = entry.contentRect.width
    if (entry.target === number.value)
      natural = entry.contentRect.width
  }
  if (number.value && natural > 0)
    number.value.style.transform = available < natural ? `scale(${available / natural})` : ''
})
</script>
