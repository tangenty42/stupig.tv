<template>
  <Placeholder
    v-if="denied"
    kind="denied"
    :size="block ? 'block' : 'inline'"
    reason="private_denied"
    extra-class="content-placeholder-private"
    :data-line="block ? line : undefined"
  />
  <component :is="block ? 'div' : 'span'" v-else v-bind="$attrs" :class="block ? 'private-block' : 'private-inline'" :data-line="block ? (line ?? $attrs['data-line']) : undefined">
    <Brand kind="content" />
    <component :is="block ? 'div' : 'span'" class="private-content-body">
      <slot />
    </component>
  </component>
</template>

<script setup lang="ts">
import Brand from './Brand.vue'
import Placeholder from './Placeholder.vue'

defineOptions({ inheritAttrs: false })
defineProps<{ block?: boolean, denied?: boolean, line?: number }>()
</script>
