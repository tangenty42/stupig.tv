<template>
  <CardFrame
    :tag="block ? 'div' : 'span'"
    class="carousel-item"
    :class="{ 'carousel-item-captioned': captioned }"
    :group-class="brand ? 'private-image-block' : undefined"
    :brand-theme="brand"
    :brand="iframe_player?.provider"
  >
    <template v-if="brand" #header>
      <Brand :kind="brand" image />
    </template>
    <!-- A conditional slot loses its SVG when CardFrame forwards it during SSR. -->
    <template #brandIcon>
      <MyIcon v-if="iframe_player" :name="iframe_player.provider.icon" mode="svg" class="card-brand-logo" />
    </template>
    <MediaFrame />
    <template v-if="captioned" #caption>
      <slot />
    </template>
  </CardFrame>
</template>

<script setup lang="ts">
import type { ContentHtmlResource } from '@shared/content-html-view'
import type { FunctionalComponent } from 'vue'
import { matchArchiveIframe } from '@stupig/stml/urls'
import { h } from 'vue'
import ImageFrame from '../Story/ImageFrame.vue'
import Brand from './Brand.vue'
import CardFrame from './CardFrame'
import Placeholder from './Placeholder.vue'

const props = defineProps<{
  kind: 'image' | 'iframe'
  resource: ContentHtmlResource
  alt?: string
  captioned: boolean
  block?: boolean
  index?: number
}>()
const emit = defineEmits<{ preview: [url: string] }>()
const brand = computed(() => props.kind === 'image' && props.resource.status === 'ready' ? props.resource.privacy : undefined)
const iframe_player = computed(() => props.kind === 'iframe' && props.resource.status === 'ready' ? matchArchiveIframe(props.resource.url) : null)

const MediaFrame: FunctionalComponent = () => {
  const { resource, kind } = props
  if (resource.status === 'pending')
    return h(Placeholder, { kind: 'pending', size: 'media', reason: 'image_pending' })
  if (resource.status === 'denied') {
    return h('span', { class: 'img-frame' }, [h(Placeholder, { kind: 'denied', size: 'media', reason: resource.reason ?? 'attachment_denied' })])
  }
  if (kind === 'iframe') {
    const player = iframe_player.value
    if (! player) {
      return h('span', { class: 'iframe-fallback-frame' }, [
        h(Placeholder, { kind: 'failed', size: 'media', reason: 'embed_failed', extraClass: 'iframe-fallback' }),
      ])
    }
    return h(ImageFrame, { kind, alt: props.alt || '嵌入内容', src: player.url }, {
      unavailable: () => h(Placeholder, { kind: 'failed', size: 'media', reason: 'embed_failed', extraClass: 'image-unavailable' }),
    })
  }
  if (resource.status !== 'ready') {
    return h('span', { 'class': 'img-frame', 'data-image-error': '' }, [
      h(Placeholder, { kind: 'failed', size: 'media', reason: 'image_failed', extraClass: 'image-unavailable' }),
    ])
  }
  return h(ImageFrame, {
    src: resource.url,
    alt: props.alt || resource.title || '图片',
    image: resource.image,
    privateImage: resource.privacy === 'private',
    previewIndex: props.index ?? 0,
    onPreview: (url: string) => emit('preview', url),
  })
}
</script>
