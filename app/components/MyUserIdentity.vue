<template>
  <div class="inline-flex min-w-0 max-w-full items-center gap-[0.5em]">
    <MyAvatar :user="user" size="inline" :previewable="previewable" :aria-hidden="previewable ? undefined : true" />
    <span class="min-w-0" :class="{ 'hidden sm:block': compactOnMobile }">
      <span class="flex items-center gap-[0.35em] font-medium">
        <span class="truncate" :title="user.username" v-text="user.username" />
        <template v-if="user.is_verified">
          <MyIcon name="lucide:badge-check" size="1em" class="shrink-0 text-emerald-500" />
          <span class="sr-only">已认证</span>
        </template>
      </span>
      <slot />
    </span>
  </div>
</template>

<script setup lang="ts">
import type { AvatarUser } from './MyAvatar.vue'

defineProps<{
  user: AvatarUser & { is_verified?: boolean }
  compactOnMobile?: boolean
  previewable?: boolean
}>()
</script>
