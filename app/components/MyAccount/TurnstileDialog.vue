<template>
  <MyDialog
    v-if="showing"
    :visible="true"
    header="人机验证"
    panel_class="max-w-sm"
    @update:visible="cancel"
  >
    <div class="relative">
      <div :ref="mount_widget" class="verification min-h-20" />
      <div
        class="loading pointer-events-none absolute inset-0 flex items-center justify-center gap-2 text-sm text-slate-500 dark:text-slate-400"
        role="status"
      >
        <MyIcon name="lucide:loader-circle" size="1.25rem" class="motion-safe:animate-spin" aria-hidden="true" />
        正在加载验证组件…
      </div>
    </div>
  </MyDialog>
</template>

<script setup lang="ts">
const { showing, mount_widget, cancel } = useCaptcha()
</script>

<style scoped>
.verification:empty,
.verification:not(:empty) + .loading {
  @apply invisible opacity-0;
}

@media (prefers-reduced-motion: no-preference) {
  .verification,
  .loading {
    transition: opacity 200ms ease, visibility 200ms;
  }

  @starting-style {
    .loading {
      opacity: 0;
    }
  }
}
</style>
