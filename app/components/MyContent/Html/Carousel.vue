<template>
  <component :is="tag" v-bind="$attrs" class="carousel-shell" :class="{ 'carousel-shell-inline': ! block }">
    <button type="button" class="carousel-nav carousel-prev" aria-label="上一项">
      <MyIcon name="lucide:chevron-left" />
    </button>
    <component :is="tag" ref="strip" class="image-carousel" :data-line="block ? line : undefined">
      <slot />
    </component>
    <button type="button" class="carousel-nav carousel-next" aria-label="下一项">
      <span class="carousel-hint-text" aria-hidden="true"><span>右边还有！</span><span class="carousel-hint-detail">可左右滚动</span></span>
      <MyIcon name="lucide:chevron-right" />
    </button>
    <span v-if="block && endLine !== undefined" class="carousel-end-anchor" :data-line="endLine" aria-hidden="true" />
  </component>
</template>

<script setup lang="ts">
import { setup_carousel } from '~/features/content/markdown/preview/carousel'

defineOptions({ name: 'MyContentHtmlCarousel', inheritAttrs: false })
const props = defineProps<{ block?: boolean, line?: number, endLine?: number, snapshotKey?: string }>()
const tag = computed(() => props.block ? 'div' : 'span')
const strip = useTemplateRef<HTMLElement>('strip')
let dispose: (() => void) | undefined

function wire() {
  dispose?.()
  dispose = strip.value ? setup_carousel(strip.value, undefined, props.snapshotKey) : undefined
}

onMounted(wire)
onUpdated(wire)
onBeforeUnmount(() => dispose?.())
</script>
