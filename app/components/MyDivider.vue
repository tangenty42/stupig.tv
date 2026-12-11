<template>
  <div class="my-divider" role="separator">
    <template v-if="label || $slots.default">
      <span class="line" aria-hidden="true" />
      <span class="label" :class="{ 'inline-flex items-center gap-1': icon }">
        <MyIcon v-if="icon" :name="icon" size="1em" />
        <slot>{{ label }}</slot>
      </span>
    </template>
    <span class="line" aria-hidden="true" />
  </div>
</template>

<script setup lang="ts">
defineProps<{
  label?: string
  icon?: string
}>()
</script>

<style scoped>
  /* The line flanks the label as two segments instead of passing behind it,
     so no background fill is needed and any background image/color shows through.
     Pages and instances can override --divider-line-color and --divider-label-color. */
  /* The negative margins stretch the line segments to the viewport edges
     (the app root clips overflow-x); the label keeps its place because the
     page container is centered, so a viewport-wide divider stays centered. */
  .my-divider {
    @apply flex items-center;
    margin-inline: calc(50% - var(--app-half-viewport, 50vw));
    gap: var(--divider-gap, .5rem);
    color: var(--divider-line-color, light-dark(var(--divider-line-color-light), var(--divider-line-color-dark)));
  }
  .line {
    @apply h-0 grow;
    border-top: var(--divider-line-width, 1px) var(--divider-line-style, dashed) currentColor;
  }
  .label {
    @apply shrink-0 text-xs;
    color: var(--divider-label-color, light-dark(var(--divider-label-color-light), var(--divider-label-color-dark)));
  }
</style>
