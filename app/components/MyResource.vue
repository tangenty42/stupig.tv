<template>
  <div v-if="resource" class="min-w-0 text-sm [overflow-wrap:anywhere]">
    <MyLoading v-if="resource === 'loading'" label="正在加载协议回答" compact />
    <MyLoadError v-else-if="resource === 'error'" message="协议回答加载失败">
      <Button label="重新加载（受审计）" outlined size="small" @click="emit('retry')" />
    </MyLoadError>
    <MyResourcePolicyDecision v-else-if="resource.type === 'policy_decision'" :data="resource.data" />
    <p v-else role="status" class="text-muted-color">
      {{ unavailable[resource.type] }}
    </p>
  </div>
</template>

<script setup lang="ts">
import type { Resource } from '@shared/types/resource'

defineProps<{ resource: Resource | 'loading' | 'error' | null }>()
const emit = defineEmits<{ retry: [] }>()
const unavailable = {
  missing: '协议回答不存在或已失效',
  forbidden: '无权查看协议回答',
}
</script>
