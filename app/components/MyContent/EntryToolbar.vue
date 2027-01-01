<template>
  <div ref="bar" class="relative z-[2] flex w-full flex-wrap items-end gap-3" role="group" :aria-label="label">
    <Button v-if="backTo" :as="NuxtLink" :to="backTo" class="aspect-square" severity="secondary" :text="text" :aria-label="backLabel">
      <template #icon>
        <MyIcon name="lucide:arrow-left" />
      </template>
    </Button>
    <Button v-else class="aspect-square" severity="secondary" :text="text" aria-label="返回" @click="router.back()">
      <template #icon>
        <MyIcon name="lucide:arrow-left" />
      </template>
    </Button>

    <div class="ml-auto flex flex-wrap justify-end gap-3">
      <slot />
    </div>
  </div>
</template>

<script setup lang="ts">
import { NuxtLink } from '#components'

withDefaults(defineProps<{ label?: string, backTo?: string, backLabel?: string, text?: boolean }>(), { label: '档案操作', backLabel: '返回' })
const router = useRouter()
const bar = useTemplateRef<HTMLElement>('bar')
const maskTargets = computed(() => Array.from(bar.value?.children ?? []).filter(child => child instanceof HTMLElement))
defineExpose({ maskTargets })
</script>
