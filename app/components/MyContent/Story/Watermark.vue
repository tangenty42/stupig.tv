<template>
  <span ref="layer" class="story-watermark" :class="{ 'story-watermark-detail': detail }" :data-rating="rank" aria-hidden="true">
    <span ref="mark" class="story-watermark-image" :style="{ '--rating-ratio': ratios[rank - 1] }">
      <span class="story-watermark-mask" :style="{ '--rating-mask': mask }" />
    </span>
  </span>
</template>

<script setup lang="ts">
import { story_rating_src } from '~/features/content/kinds/story/story-presentation'
import { useStoryWatermark } from '~/features/content/kinds/story/watermark'

const props = defineProps<{ rank: number, detail?: boolean }>()
// Cropped SVG viewBox ratios, from the lowest rating to the highest.
const ratios = [526 / 182, 448 / 169, 581 / 163, 421 / 196, 265 / 223]
const static_url = useStaticUrl()
const mask = computed(() => `url("${static_url(story_rating_src(props.rank))}")`)
const layer = useTemplateRef<HTMLElement>('layer')
const mark = useTemplateRef<HTMLElement>('mark')
const detail_visible = useStoryWatermark(layer, props.detail)
const maskTarget = computed(() => detail_visible?.value ? mark.value : null)
defineExpose({ maskTarget })
</script>

<style scoped>
.story-watermark {
  @apply pointer-events-none absolute inset-x-0 z-[1] block select-none;
  --rating-gap: 0.875rem;
  inset-block: var(--rating-gap);
  --rating-height: 3.5rem;
}

.story-watermark-detail {
  /* The metadata row centres this zero-height anchor without moving the title. */
  --rating-height: 3rem;
  position: relative;
  inset-block: auto;
  height: 0;
}

.story-watermark-image {
  @apply absolute block opacity-0;
  width: min(30%, calc(var(--rating-height) * var(--rating-ratio)));
  top: var(--rating-top, 50%);
  filter: blur(10px);
  transition: opacity 320ms ease, filter 320ms ease;
}

/* Size the box to the ink, including on narrow cards and pre-aspect-ratio browsers. */
.story-watermark-image::before {
  content: '';
  display: block;
  padding-top: calc(100% / var(--rating-ratio));
}

.story-watermark-detail .story-watermark-image {
  width: min(100%, calc(var(--rating-height) * var(--rating-ratio)));
  left: 50%;
  transform: translate(-50%, -50%);
}

.story-watermark:not(.story-watermark-detail) .story-watermark-image {
  position: sticky;
  max-height: 100%;
  margin-left: auto;
  margin-right: var(--rating-gap);
}

.story-watermark[data-visible] .story-watermark-image {
  opacity: 1;
  filter: blur(0);
}

/* Blur the parent so the SVG's alpha mask doesn't cut off the soft edges. */
.story-watermark .story-watermark-mask {
  @apply absolute inset-0 block size-full bg-black opacity-[0.11] dark:bg-white dark:opacity-[0.18];
  mask: var(--rating-mask) right center / contain no-repeat;
}

@media (prefers-reduced-motion: reduce) {
  .story-watermark-image {
    transition: none;
  }
}
</style>
