<template>
  <span v-if="rank" class="story-watermark contents" :data-rating="rank" aria-hidden="true">
    <span v-if="mounted" :key="rank" class="story-watermark-image">
      <MyIcon :name="story_rating_icon(rank)" mode="css" class="story-watermark-tiles" />
    </span>
  </span>
</template>

<script setup lang="ts">
import { story_rating_rank } from '@shared/types/content'
import { story_rating_icon } from '~/features/content/kinds/story/story-presentation'

const props = defineProps<{ labels: string[] }>()
const rank = computed(() => story_rating_rank(props.labels))
const mounted = ref(false)
onMounted(() => {
  mounted.value = true
})
</script>

<style scoped>
.story-watermark-image {
  @apply pointer-events-none absolute opacity-[0.035] dark:opacity-[0.07];
  inset: -60%;
  transform: rotate(-30deg);
  /* The layer box is 2.2× the block, so the block's edge sits at ~46% of
     it — the mask fades the tiles out right at the block's edges. */
  mask-image: radial-gradient(ellipse 46% 46% at 50% 50%, #000 20%, transparent 100%);
  animation: story-watermark-fade-in 500ms ease-out;
}

.story-watermark {
  color: var(--watermark-light-color);
}

.dark .story-watermark {
  color: var(--watermark-dark-color);
}

.story-watermark-tiles {
  @apply block size-full;
  mask: var(--svg, linear-gradient(transparent, transparent)) 0 0 / 10rem auto repeat;
}

.story-watermark[data-rating='1'] {
  --watermark-light-color: #161616;
  --watermark-dark-color: #fff;
}

.story-watermark[data-rating='2'] {
  --watermark-light-color: #001812;
  --watermark-dark-color: #01ffe4;
}

.story-watermark[data-rating='3'] {
  --watermark-light-color: #17150b;
  --watermark-dark-color: #ffff86;
}

.story-watermark[data-rating='4'] {
  --watermark-light-color: #00130a;
  --watermark-dark-color: #00ef7c;
}

.story-watermark[data-rating='5'] {
  --watermark-light-color: #1a0909;
  --watermark-dark-color: #ff6d6d;
}

@keyframes story-watermark-fade-in {
  from { opacity: 0; }
}

@media (prefers-reduced-motion: reduce) {
  .story-watermark-image {
    animation: none;
  }
}
</style>
