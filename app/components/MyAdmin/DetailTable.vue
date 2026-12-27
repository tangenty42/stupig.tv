<template>
  <div class="min-w-0 overflow-x-auto" tabindex="0">
    <table :aria-label="label" class="w-full text-left text-sm">
      <slot name="columns">
        <colgroup>
          <col class="w-[21.25rem]">
          <col>
        </colgroup>
      </slot>
      <tbody class="divide-y divide-slate-200 dark:divide-slate-700 [&_td]:py-3 [&_th]:py-3 [&_th]:pr-5 [&_th]:font-normal">
        <slot />
      </tbody>
    </table>
  </div>
</template>

<script setup lang="ts">
defineProps<{ label: string }>()
</script>
