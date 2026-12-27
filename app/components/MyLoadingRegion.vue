<template>
  <MyHeightTransition class="relative">
    <MyLoading :active="active" :label="label" />
    <Transition name="loading-content" @before-leave="element => element.setAttribute('inert', '')">
      <div v-if="! active">
        <slot />
      </div>
    </Transition>
  </MyHeightTransition>
</template>

<script setup lang="ts">
defineProps<{
  active: boolean
  label: string
}>()
</script>

<style scoped>
@media (prefers-reduced-motion: no-preference) {
  .loading-content-enter-active {
    transition: opacity 300ms ease-out;
  }

  .loading-content-leave-active {
    /* Keep the old content in place while only the spinner sets the next height. */
    position: absolute;
    inset: 0 0 auto;
    transition: opacity 300ms ease-in;
  }

  .loading-content-enter-from,
  .loading-content-leave-to {
    opacity: 0;
  }
}
</style>
