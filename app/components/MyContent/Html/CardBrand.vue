<template>
  <span class="card-brand">
    <span class="card-brand-label">
      <slot name="icon" />
      <span>{{ title }}</span>
    </span>
    <MyIcon v-if="out" name="lucide:external-link" class="card-brand-out" />
  </span>
</template>

<script setup lang="ts">
defineProps<{ title: string, out?: boolean }>()
</script>
