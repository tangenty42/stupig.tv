<template>
  <dl v-if="fields.length || $slots.default" class="divide-y divide-slate-200 rounded-sm bg-slate-50 px-3 text-sm leading-6 dark:divide-slate-700 dark:bg-slate-800/60">
    <slot />
    <div v-for="[name, label] in fields" :key="name" class="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-2 py-2">
      <dt class="text-muted-color">
        {{ label }}
      </dt>
      <dd class="whitespace-pre-wrap break-words">
        {{ scope[name] }}
      </dd>
    </div>
  </dl>
</template>

<script setup lang="ts">
import type { PolicyText } from '@shared/policies'
import { scope_names } from '@shared/policies'

const props = defineProps<{ scope: PolicyText['scope'] }>()
const fields = computed(() => Object.entries(scope_names).filter(([name]) => props.scope[name as keyof typeof scope_names].trim()) as [keyof typeof scope_names, string][])
</script>
