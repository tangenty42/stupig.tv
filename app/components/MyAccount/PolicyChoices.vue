<template>
  <div class="grid w-full grid-cols-1 gap-2 sm:grid-cols-2">
    <Button v-if="item.kind === 'notice'" severity="secondary" :label="labels.no" :disabled="pending" @click="$emit('choose', false)">
      <template #icon>
        <MyIcon name="lucide:clock" />
      </template>
    </Button>
    <Button v-else severity="danger" :label="labels.no" :disabled="pending" @click="$emit('choose', false)">
      <template #icon>
        <MyIcon name="lucide:x" />
      </template>
    </Button>
    <Button :label="labels.yes" :disabled="pending" @click="$emit('choose', true)">
      <template #icon>
        <MyIcon name="lucide:check" />
      </template>
    </Button>
  </div>
</template>

<script setup lang="ts">
import type { PolicyCardItem } from '~/features/account/policies'
import { choice_labels } from '~/features/account/policy-center'

const props = defineProps<{ item: PolicyCardItem, pending?: boolean }>()
defineEmits<{ choose: [yes: boolean] }>()
const labels = computed(() => choice_labels(props.item))
</script>
