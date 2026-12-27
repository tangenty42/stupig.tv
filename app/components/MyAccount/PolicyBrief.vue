<template>
  <article class="min-w-0 text-sm leading-6 text-slate-700 [overflow-wrap:anywhere] dark:text-slate-300" :class="{ 'card overflow-hidden': ! embedded }">
    <header v-if="! embedded" class="bg-slate-50 p-4 sm:px-5 dark:bg-slate-800/60">
      <MyAccountPolicyHeading :item="item" :question="question">
        <slot />
      </MyAccountPolicyHeading>
    </header>
    <div class="space-y-4" :class="{ 'p-4 sm:px-5': ! embedded }">
      <p v-if="item.summary && item.summary !== item.description" class="whitespace-pre-wrap">
        {{ item.summary }}
      </p>
      <MyAccountPolicyScope :scope="item.scope">
        <div v-if="item.answered_version != null && item.answered_version < item.version && item.changes.length" class="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-2 py-2">
          <dt class="text-muted-color">
            发布说明
          </dt>
          <dd class="whitespace-pre-wrap">
            {{ item.changes.join('\n') }}
          </dd>
        </div>
      </MyAccountPolicyScope>
      <div class="flex flex-wrap items-center gap-x-4">
        <MyAccountPolicyFullButton class="mx-auto" :item="item" :preview="preview" />
      </div>
    </div>
    <footer v-if="! embedded && question" class="px-4 pb-4 sm:px-5">
      <MyAccountPolicyChoices :item="item" :pending="pending" @choose="$emit('choose', $event)" />
    </footer>
  </article>
</template>

<script setup lang="ts">
import type { PolicyCardItem } from '~/features/account/policies'

defineProps<{
  item: PolicyCardItem
  question?: boolean
  embedded?: boolean
  pending?: boolean
  preview?: boolean
}>()
defineEmits<{ choose: [yes: boolean] }>()
</script>
