<template>
  <span v-if="cover" ref="cover_band" class="block" :class="card ? 'story-card-cover' : 'story-cover-band'">
    <MyContentStoryCover v-if="card" v-bind="image" />
    <button
      v-else
      type="button"
      class="story-cover-button relative z-[1] block h-40 w-full cursor-zoom-in hover:brightness-90 dark:hover:brightness-125"
      :aria-label="`预览：${image.alt}`"
      @click="preview"
    >
      <MyContentStoryCover v-bind="image" constrained />
    </button>
  </span>
  <MyContentStoryWatermark v-if="card && rating" :rank="rating" />
  <component :is="card ? 'span' : MyHeightTransition" class="relative z-[2] block">
    <component :is="card ? 'span' : 'div'" class="flex flex-col items-center" :class="card ? 'gap-6 px-6 py-6' : 'gap-4 pt-8'">
      <span
        v-if="(! card && rating) || $slots.labels || labels?.length || $slots['secondary-labels'] || secondaryLabels?.length"
        class="w-full min-w-0 items-center gap-3 [overflow-wrap:anywhere] *:max-w-full empty:hidden"
        :class="[
          cover && (card ? '-mt-14' : '-mt-8'),
          ! card && rating ? 'grid min-h-8 grid-cols-[1fr_30%_1fr]' : 'flex flex-wrap',
        ]"
      >
        <span v-if="$slots.labels || labels?.length" ref="primary_labels" class="min-w-0 justify-self-start empty:hidden">
          <slot name="labels">
            <MyContentEntryLabels v-if="labels" class="gap-x-1.5" :labels="labels" />
          </slot>
        </span>
        <MyContentStoryWatermark v-if="! card && rating" ref="rating_mark" class="col-start-2 row-start-1" :rank="rating" detail />
        <span v-if="$slots['secondary-labels'] || secondaryLabels?.length" ref="secondary_labels" class="col-start-3 row-start-1 ml-auto min-w-0 empty:hidden">
          <slot name="secondary-labels">
            <MyContentEntryLabels v-if="secondaryLabels" class="justify-end" :labels="secondaryLabels" />
          </slot>
        </span>
      </span>
      <component :is="card ? 'span' : 'div'" class="flex w-full min-w-0 flex-col items-center text-center [overflow-wrap:anywhere]" :class="card ? 'gap-2' : 'gap-3'">
        <span v-if="card" class="story-card-title text-2xl font-bold text-slate-800 dark:text-slate-100">{{ title }}</span>
        <h1 v-else class="text-[2.625rem] leading-tight">
          {{ title }}
        </h1>
        <span v-if="date || views !== undefined || $slots['date-extra']" class="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs text-slate-400 dark:text-slate-500">
          <span v-if="date" :class="{ 'story-card-date': card }">{{ date }}</span>
          <MyContentStoryViews v-if="views !== undefined" :total="views" />
          <slot name="date-extra" />
        </span>
        <span v-if="desc" class="text-sm text-slate-500 dark:text-slate-400 italic" :class="card ? 'story-card-desc mt-4' : 'mt-6'">
          {{ desc }}
        </span>
      </component>
    </component>
  </component>
</template>

<script setup lang="ts">
import type { ContentAttachment } from '@shared/types/content'
import type { EntryLabel } from '~/features/content/entry-labels'
import { MyContentStoryWatermark, MyHeightTransition } from '#components'
import { cover_alt, story_front_cover_url } from '~/features/content/kinds/story/story-cover'

export interface SummaryProps {
  title: string
  desc?: string | null
  date?: string | null
  views?: number
  rating?: number
  cover?: string | null
  coverAlt?: string
  coverUrl?: string | null
  coverImage?: ContentAttachment['image']
  coverPriority?: 'high' | 'eager'
}

const props = defineProps<SummaryProps & {
  variant: 'header' | 'card'
  labels?: EntryLabel[]
  secondaryLabels?: EntryLabel[]
  toolbarTargets?: HTMLElement[]
}>()
const emit = defineEmits<{ preview: [src: string] }>()
const card = computed(() => props.variant === 'card')
const static_url = useStaticUrl()
const image = computed(() => ({
  src: props.cover ? story_front_cover_url(static_url, props.cover, props.coverUrl) : undefined,
  alt: props.coverAlt ?? cover_alt(props.cover, props.title),
  image: props.coverImage,
  priority: card.value ? props.coverPriority : 'high' as const,
}))
function preview(event: MouseEvent) {
  const src = (event.currentTarget as HTMLElement).querySelector('img')?.getAttribute('src')
  if (src)
    emit('preview', src)
}

const cover_band = useTemplateRef<HTMLElement>('cover_band')
const rating_mark = useTemplateRef<InstanceType<typeof MyContentStoryWatermark>>('rating_mark')
const primary_labels = useTemplateRef<HTMLElement>('primary_labels')
const secondary_labels = useTemplateRef<HTMLElement>('secondary_labels')
const mask_targets = computed(() => [
  ... props.toolbarTargets ?? [],
  primary_labels.value,
  rating_mark.value?.maskTarget,
  secondary_labels.value,
])

function measure_cover() {
  const band = cover_band.value
  if (! band)
    return

  const bounds = band.getBoundingClientRect()
  const above = card.value ? 0 : Math.max(0, bounds.top + window.scrollY)
  const patches: string[] = []
  for (const group of mask_targets.value) {
    const rect = group?.getBoundingClientRect()
    if (! rect?.width || ! rect.height)
      continue
    // The image starts above the button. Pad the text before blurring its outline.
    const x = rect.left - bounds.left - 16
    const y = rect.top - bounds.top + above - 8
    patches.push(`<rect x="${x}" y="${y}" width="${rect.width + 32}" height="${rect.height + 16}" rx="14"/>`)
  }
  if (! card.value)
    band.style.setProperty('--cover-above', `${above}px`)
  if (! patches.length) {
    band.style.removeProperty('--cover-content-mask')
    return
  }
  // Blur the union so adjacent labels share a single soft edge.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%">
    <filter id="soft" filterUnits="userSpaceOnUse" x="0" y="0" width="100%" height="100%">
      <feGaussianBlur stdDeviation="16"/>
    </filter>
    <g filter="url(#soft)" opacity=".9">${patches.join('')}</g>
  </svg>`
  band.style.setProperty('--cover-content-mask', `url("data:image/svg+xml,${encodeURIComponent(svg)}")`)
}

watchPostEffect((on_cleanup) => {
  const band = cover_band.value
  if (! band)
    return
  const targets = mask_targets.value.filter((target): target is HTMLElement => !! target)
  if (card.value && ! targets.length) {
    band.style.removeProperty('--cover-content-mask')
    return
  }
  const observer = new ResizeObserver(measure_cover)
  observer.observe(band)
  if (! card.value && band.parentElement?.parentElement)
    observer.observe(band.parentElement.parentElement)
  for (const target of targets)
    observer.observe(target)
  on_cleanup(() => observer.disconnect())
})
</script>

<style scoped>
.story-card-cover {
  @apply relative block min-h-12 w-full overflow-hidden;
}

.story-card-cover :deep(.content-cover),
.story-card-cover :deep(.content-cover > img) {
  max-height: 16rem;
}

.story-card-cover :deep(.content-cover > img) {
  object-fit: cover;
}

.story-cover-band {
  margin-inline: calc(50% - var(--app-half-viewport, 50vw));
}

/* The image reaches the page top without extending the button over the toolbar. */
@supports (mask-image: linear-gradient(black, transparent)) or (-webkit-mask-image: linear-gradient(black, transparent)) {
  .story-cover-button :deep(.content-cover-constrained) {
    --above: var(--cover-above, 14.75rem);
    --below: 3.5rem;
    --shift: calc((var(--above) - var(--below)) / 2);
    --peak: calc(50% + var(--shift));
    --tail: calc(100% - var(--peak));
    position: absolute;
    inset-inline: 0;
    top: calc(-1 * var(--above));
    height: calc(var(--above) + 100% + var(--below));
    pointer-events: none;
    /* Keep the navigation faintly backed and ease into the button's centre. */
    --cover-fade: linear-gradient(
      transparent,
      #00000008 calc(var(--peak) * 0.25),
      #00000029 calc(var(--peak) * 0.5),
      #00000066 calc(var(--peak) * 0.65),
      #000000bf calc(var(--peak) * 0.8),
      #000000ef calc(var(--peak) * 0.9),
      black var(--peak),
      #000000e5 calc(100% - var(--tail) * 0.8),
      #000000a6 calc(100% - var(--tail) * 0.6),
      #00000059 calc(100% - var(--tail) * 0.4),
      #0000001a calc(100% - var(--tail) * 0.2),
      transparent
    );
  }

  .story-card-cover :deep(.content-cover) {
    --cover-fade: linear-gradient(black max(0%, 100% - 6rem), #000a 78%, #0003 92%, transparent);
  }

  .story-cover-button :deep(.content-cover-constrained),
  .story-card-cover :deep(.content-cover) {
    mask-image: var(--cover-fade);
  }

  @supports (mask-composite: subtract) {
    .story-cover-button :deep(.content-cover-constrained),
    .story-card-cover :deep(.content-cover) {
      mask-image: var(--cover-fade), var(--cover-content-mask, none);
      mask-composite: subtract;
    }
  }

  .story-cover-button :deep(.content-cover-constrained > img) {
    /* Shift the crop only as far as the source image allows. */
    object-position: center min(0px, calc(50% + var(--shift)));
  }
}

html .story-cover-button {
  transition: filter 300ms ease;
}

@media (prefers-reduced-motion: reduce) {
  html .story-cover-button {
    transition: none;
  }
}
</style>
