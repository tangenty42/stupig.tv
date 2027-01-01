<template>
  <component :is="to ? NuxtLink : 'div'" :to="to" class="story-card">
    <MyContentEntrySummary variant="card" v-bind="summary">
      <template v-if="$slots['date-extra']" #date-extra>
        <slot name="date-extra" />
      </template>
    </MyContentEntrySummary>
  </component>
</template>

<script setup lang="ts">
import type { SummaryProps } from './EntrySummary.vue'
import type { EntryLabel } from '~/features/content/entry-labels'
import { NuxtLink } from '#components'

const { to, ... summary } = defineProps<SummaryProps & {
  to?: string
  labels?: EntryLabel[]
  secondaryLabels?: EntryLabel[]
}>()
</script>

<style scoped>
.story-card {
  @apply relative isolate block w-full min-w-0 overflow-clip rounded-sm text-sm leading-5 transition-[filter] duration-300;
  background-color: var(--content-card-surface);
}

a.story-card:hover,
a.story-card:focus-visible {
  @apply brightness-90 dark:brightness-125;
}
</style>
