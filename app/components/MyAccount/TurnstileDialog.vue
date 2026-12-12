<template>
  <MyDialog
    v-if="showing"
    :visible="true"
    header="人机验证"
    panel_class="max-w-sm"
    @update:visible="cancel"
  >
    <div :ref="mount_widget" class="verification min-h-20" />
  </MyDialog>
</template>

<script setup lang="ts">
const { showing, mount_widget, cancel } = useCaptcha()
</script>

<style scoped>
.verification:empty::before {
  content: "正在加载验证组件…";
  @apply block text-center text-sm leading-[5rem] text-slate-500 dark:text-slate-400;
}
</style>
