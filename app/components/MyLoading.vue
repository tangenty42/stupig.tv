<template>
  <Transition name="loading" appear>
    <div v-if="active" role="status" :aria-label="label" class="loading-placeholder pointer-events-none w-full text-slate-500 dark:text-slate-400">
      <div class="flex flex-col items-center justify-center gap-3 text-center text-sm" :class="compact ? 'py-4' : 'py-12'">
        <MyIcon name="lucide:loader-circle" :size="compact ? '1.5rem' : '2.5rem'" class="motion-safe:animate-spin" aria-hidden="true" />
        <span v-if="showLabel">{{ label }}</span>
      </div>
    </div>
  </Transition>
</template>

<script setup lang="ts">
withDefaults(defineProps<{
  active?: boolean
  label: string
  showLabel?: boolean
  compact?: boolean
}>(), { active: true })
</script>

<style scoped>
@media (prefers-reduced-motion: no-preference) {
  .loading-enter-active {
    transition: opacity 180ms ease-out;
  }

  .loading-leave-active {
    /* Let the results take the same space while the indicator fades. */
    position: relative;
    height: 0;
    transition: opacity 140ms ease-in;
  }

  .loading-enter-from,
  .loading-leave-to {
    opacity: 0;
  }
}
</style>
