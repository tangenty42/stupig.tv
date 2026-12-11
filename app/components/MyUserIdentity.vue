<template>
  <div class="inline-flex min-w-0 items-center gap-1.5">
    <MyAvatar :user="user" size="xsmall" class="shrink-0" aria-hidden="true" />
    <span class="min-w-0 break-words" v-text="user.username" />
  </div>
</template>

<script setup lang="ts">
import type { AvatarUser } from './MyAvatar.vue'

defineProps<{ user: AvatarUser }>()
</script>
