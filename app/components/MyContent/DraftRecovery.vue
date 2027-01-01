<template>
  <MyDialog v-model:visible="visible" header="恢复区" :closable="! discardOnClose || ! text || copy_attempted">
    <div class="space-y-3">
      <p v-if="! text" role="alert">
        编辑权已变更。你清空了草稿，这次改动还没有保存。
      </p>
      <p v-else role="alert">
        你的编辑权飞走了，请完成你的最后一舞：
      </p>
      <Button v-if="text" type="button" label="复制未保存内容" fluid size="large" @click="copy">
        <template #icon>
          <MyIcon name="lucide:copy" />
        </template>
      </Button>
      <slot />
    </div>
  </MyDialog>
</template>

<script setup lang="ts">
const props = defineProps<{ text: string, discardOnClose?: boolean }>()
const visible = defineModel<boolean>('visible', { required: true })
const copy_attempted = ref(false)
watch([visible, () => props.text], () => {
  copy_attempted.value = false
}, { flush: 'sync' })
const toast = useMyToast()
async function copy() {
  copy_attempted.value = true
  try {
    await navigator.clipboard.writeText(props.text)
    toast.ok('已复制未保存内容')
  }
  catch {
    toast.error('复制失败，请重试')
  }
}
</script>
