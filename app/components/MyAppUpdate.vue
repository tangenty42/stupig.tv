<template>
  <Button
    v-if="available && ! visible"
    aria-label="有新版本，查看更新提示"
    title="有新版本"
    class="aspect-square"
    text
    @click="reopen"
  >
    <template #icon>
      <MyIcon name="lucide:refresh-cw" />
    </template>
  </Button>
  <MyDialog v-if="available" :visible="visible" :pending="pending" header="有新版本" @update:visible="dismiss">
    <p class="text-sm">
      新版本刚刚上线！！！
    </p>
    <p v-if="pending" class="mt-3 text-sm text-slate-600 dark:text-slate-300" role="status">
      正在准备刷新……
    </p>
    <p v-if="error" class="mt-3 text-sm text-red-700 dark:text-red-400" role="alert">
      {{ error }}
    </p>
    <template #footer>
      <Button label="Good，刷新页面" :loading="pending" @click="refresh">
        <template #icon>
          <MyIcon name="lucide:refresh-cw" />
        </template>
      </Button>
    </template>
  </MyDialog>
</template>

<script setup lang="ts">
import { use_app_update } from '~/features/app-update/browser'

const { available, visible, pending, error, dismiss, reopen, refresh } = use_app_update()!
</script>
