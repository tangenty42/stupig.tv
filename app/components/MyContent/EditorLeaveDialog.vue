<template>
  <MyDialog
    :visible="leaving || !! update_failure"
    :header="leaving ? '草稿尚未保存' : '更新版本失败'"
    :pending="! leaving && update_pending"
    @update:visible="visible => ! visible && stay_on_edit_page()"
  >
    <p class="text-sm text-slate-600 dark:text-slate-300">
      {{ leaving ? '有修改还未保存到云端草稿！离开后，这些修改可能丢失！' : update_failure }}
    </p>
    <template #footer>
      <Button v-if="leaving" :label="leaveLabel" severity="danger" text @click="emit('finish', true)" />
      <Button v-else label="重试更新" severity="secondary" text :loading="update_pending" @click="refresh_version" />
      <Button label="留下" autofocus :disabled="! leaving && update_pending" @click="stay_on_edit_page">
        <template #icon>
          <MyIcon name="lucide:check" />
        </template>
      </Button>
    </template>
  </MyDialog>
</template>

<script setup lang="ts">
import { use_app_update } from '~/features/app-update/browser'

withDefaults(defineProps<{ leaving: boolean, leaveLabel?: string }>(), { leaveLabel: '离开' })
const emit = defineEmits<{ finish: [leave: boolean] }>()
const app_update = use_app_update()
const update_pending = app_update?.pending
const update_failure = ref('')
async function refresh_version() {
  if (! app_update || app_update.pending.value)
    return
  if (! app_update.available.value) {
    update_failure.value = ''
    return
  }
  await app_update.refresh()
  if (! app_update.pending.value)
    update_failure.value = app_update.error.value
}
function stay_on_edit_page() {
  update_failure.value = ''
  emit('finish', false)
}

defineExpose({ refresh_version })
</script>
