<template>
  <span
    :key="src"
    ref="root"
    :class="[frame.class_name, kind === 'iframe' ? 'iframe-frame' : undefined]"
    :style="layout === 'inline' ? frame.style || undefined : frame.style"
    :data-lqip="frame.lqip ? '' : undefined"
    :data-image-sized="frame.size ? '' : undefined"
    :aria-busy="src ? 'true' : undefined"
    :data-image-error="src ? undefined : ''"
  >
    <iframe
      v-if="src && kind === 'iframe'"
      :src="src"
      :title="alt"
      loading="lazy"
      allowfullscreen
    />
    <img
      v-else-if="src"
      :class="layout !== 'inline' ? 'built-in-img' : undefined"
      :src="src"
      :alt="alt"
      :width="frame.size?.width"
      :height="frame.size?.height"
      :loading="priority ? 'eager' : 'lazy'"
      :fetchpriority="priority === 'high' ? 'high' : undefined"
      :decoding="layout !== 'inline' ? 'async' : undefined"
      :referrerpolicy="layout !== 'inline' ? 'no-referrer' : undefined"
      :data-private="privateImage ? '' : undefined"
      :data-preview-index="previewIndex"
      :role="previewIndex === undefined ? undefined : 'button'"
      :tabindex="previewIndex === undefined ? undefined : 0"
      :aria-label="previewIndex === undefined ? undefined : `预览：${alt}`"
      @click="activate"
      @keydown.enter="activate"
      @keydown.space="activate"
    >
    <span v-if="frame.lqip" class="image-lqip" aria-hidden="true" />
    <span v-if="src || kind === 'iframe'" class="image-loading-mask" role="status">
      <MyIcon name="lucide:loader-circle" />
      <span class="sr-only">{{ kind === 'iframe' ? '内容加载中' : '图片加载中' }}</span>
    </span>
    <slot name="unavailable">
      <span class="image-unavailable" role="img" aria-label="图片加载失败">
        <MyIcon name="lucide:image-off" />
      </span>
    </slot>
    <span v-if="previewIndex !== undefined" class="long-img-cover" aria-hidden="true">点击查看完整图片</span>
  </span>
</template>

<script setup lang="ts">
import type { ContentAttachment } from '@shared/types/content'
import { settings } from '@shared/settings'
import { image_frame_presentation } from '~/features/content/image-frame'
import { observe_image_placeholders } from '~/features/content/image-placeholders'
import { observe_cropped_images } from '~/features/content/stml/preview/cropped-images'

const props = withDefaults(defineProps<{
  src?: string
  alt: string
  image?: ContentAttachment['image']
  layout?: 'inline' | 'cover' | 'constrained-cover'
  kind?: 'image' | 'iframe'
  privateImage?: boolean
  previewIndex?: number
  priority?: 'high' | 'eager'
}>(), { layout: 'inline', kind: 'image' })
const emit = defineEmits<{ preview: [url: string] }>()
const root = useTemplateRef<HTMLElement>('root')
const frame = computed(() => image_frame_presentation(
  props.src && props.kind === 'image' ? { url: props.src, image: props.image } : undefined,
  settings.app.content.attachment.image.lqipMaxBytes,
  props.layout,
))

let cleanup: (() => void) | undefined
let mounted = false

function observe() {
  if (! mounted)
    return
  cleanup?.()
  const current = root.value
  if (! current)
    return
  const stopLoading = observe_image_placeholders(current)
  const stopCropping = props.previewIndex === undefined ? null : observe_cropped_images(current)
  cleanup = () => {
    stopLoading()
    stopCropping?.()
  }
}

function activate(event: MouseEvent | KeyboardEvent) {
  if (props.previewIndex === undefined || ! props.src || root.value?.hasAttribute('data-image-error'))
    return
  event.preventDefault()
  emit('preview', (event.currentTarget as HTMLImageElement).getAttribute('src') ?? props.src)
}

watch([root, () => frame.value.lqip, () => props.kind, () => props.previewIndex !== undefined], observe, { flush: 'post' })
onMounted(() => {
  mounted = true
  observe()
})
onBeforeUnmount(() => {
  mounted = false
  cleanup?.()
})
</script>
