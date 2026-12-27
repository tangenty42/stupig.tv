<template>
  <span class="flex flex-wrap items-center gap-1">
    <MyBadge v-for="label in labels" :key="`${label.icon}:${label.text}`" :type="label.type" :outlined="label.outlined">
      <MyIcon v-if="label.icon" :name="label.icon" size="1em" class="me-1" />{{ label.text }}
    </MyBadge>
  </span>
</template>

<script setup lang="ts">
import type { EntryLabel } from '~/features/content/entry-labels'

defineProps<{ labels: EntryLabel[] }>()
</script>
