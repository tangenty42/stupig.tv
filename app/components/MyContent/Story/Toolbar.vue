<template>
  <div class="flex w-full flex-wrap items-end gap-3" role="group" aria-label="档案操作">
    <Button class="aspect-square" outlined aria-label="返回" @click="router.back()">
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
const router = useRouter()
</script>
