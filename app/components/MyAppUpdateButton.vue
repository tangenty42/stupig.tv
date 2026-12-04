<template>
  <div v-if="available" class="flex">
    <Button
      label="更新版本"
      size="small"
      text
      class="!px-1.5 !py-1 !text-xs"
      :loading="pending"
      @click="emit('refresh')"
    />
  </div>
</template>

<script setup lang="ts">
import { use_app_update } from '~/features/app-update/browser'

const emit = defineEmits<{ refresh: [] }>()
const { available, pending } = use_app_update() ?? {}
</script>
