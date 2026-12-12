<template>
  <NuxtLink :to="`/u/${user.id}`" target="_blank" rel="noopener noreferrer" class="inline-flex min-w-0 items-center gap-1 rounded-full px-2 py-1 transition-colors focus-visible:bg-slate-200/70 [@media_(hover:hover)]:hover:bg-slate-200/70 dark:focus-visible:bg-slate-700/50 dark:[@media_(hover:hover)]:hover:bg-slate-700/50">
    <MyAvatar :user="user" size="xsmall" class="shrink-0" aria-hidden="true" />
    <span class="min-w-0 break-words">
      <span class="font-medium" v-text="user.username" />
      <template v-if="user.is_verified">
        <MyIcon name="lucide:badge-check" size="1em" class="ms-1 text-emerald-500" />
        <span class="sr-only">已认证</span>
      </template>
    </span>
  </NuxtLink>
</template>

<script setup lang="ts">
import type { AvatarUser } from './MyAvatar.vue'

defineProps<{ user: AvatarUser & { is_verified?: boolean } }>()
</script>
