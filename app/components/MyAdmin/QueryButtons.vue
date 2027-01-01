<template>
  <div class="flex items-center justify-end gap-2">
    <Button type="button" label="重置" severity="secondary" text :disabled="busy" @click="$emit('reset')">
      <template #icon>
        <MyIcon name="lucide:rotate-ccw" />
      </template>
    </Button>
    <Button :label="audited ? '查询（受审计）' : '查询'" type="submit" :loading="busy" :disabled="busy">
      <template #icon>
        <MyIcon name="lucide:search" />
      </template>
    </Button>
  </div>
</template>

<script setup lang="ts">
defineProps<{ busy: boolean, audited?: boolean }>()
defineEmits<{ reset: [] }>()
</script>
