<template>
  <Button
    severity="secondary" label="查看完整协议"
    :as="preview ? 'button' : 'a'" :href="preview ? undefined : `/legal/${item.key}/${item.version}?from=policy-prompt`"
    :target="preview ? undefined : '_blank'" rel="noopener" @click="preview && toast.ok('假装打开协议详情页~')"
  >
    <template #icon>
      <MyIcon name="lucide:book-open" />
    </template>
  </Button>
</template>

<script setup lang="ts">
import type { PolicyCardItem } from '~/features/account/policies'

defineProps<{ item: PolicyCardItem, preview?: boolean }>()
const toast = useMyToast()
</script>
