<template>
  <div
    class="avatar-wrapper"
    :class="{ 'avatar-previewable cursor-zoom-in': image_previewable }"
    :style="{ width: size_computed, height: size_computed }"
    v-bind="$attrs"
    @click="on_click"
  >
    <img
      v-if="image_source"
      :key="image_source"
      ref="avatar_image"
      :src="image_source"
      :alt="`${props.user.username} 的头像`"
      :loading="lazy ? 'lazy' : 'eager'"
      class="h-full w-full object-cover"
      :class="{ 'opacity-0': image_loading, 'avatar-image-fade': fade_on_settle }"
      @load="on_image_settled"
      @error="on_image_settled"
    >
    <div
      v-if="image_previewable && ! image_loading"
      class="avatar-overlay"
      aria-hidden="true"
    >
      <MyIcon name="lucide:eye" class="avatar-overlay-icon" :style="{ fontSize: `calc(${size_computed} / 2.5)` }" />
    </div>
    <Transition name="avatar-fade" :css="image_loading || fade_on_settle">
      <div
        v-if="image_loading"
        key="loading"
        class="pointer-events-none absolute inset-0 flex items-center justify-center text-slate-500 dark:text-slate-300"
        role="status"
        aria-label="正在加载头像"
      >
        <MyIcon name="lucide:loader-circle" :size="`calc(${size_computed} / 2.5)`" class="motion-safe:animate-spin" aria-hidden="true" />
      </div>
      <div v-else-if="! image_source" key="fallback" class="avatar-fallback" :style="{ fontSize: `calc(${size_computed} / 2.5)` }">
        {{ fallback }}
      </div>
    </Transition>
  </div>

  <ClientOnly>
    <MyImagePreview v-if="previewable" v-model:visible="preview_visible" :images="preview_images" />
  </ClientOnly>
</template>

<script setup lang="ts">
import { image_load_state } from '~/features/content/image-placeholders'
import { avatar_url } from '~/utils/avatar'

export interface AvatarUser {
  id: number
  username: string
  avatar_file: string | null
  avatar_version?: string | null
}

const props = withDefaults(defineProps<{
  user: AvatarUser
  size?: 'inline' | 'xsmall' | 'small' | 'medium' | 'large' | 'xlarge'
  previewable?: boolean
  lazy?: boolean
}>(), {
  size: 'small',
  previewable: false,
  lazy: false,
})

const static_url = useStaticUrl()

const image_url = computed(() => avatar_url(static_url, props.user.avatar_file, props.user.avatar_version ?? null))
const avatar_image = useTemplateRef<HTMLImageElement>('avatar_image')
const image_state = ref<ReturnType<typeof image_load_state>>('loading')
const fade_on_settle = ref(false)
const fallback = computed(() => props.user.username.slice(0, 1).toUpperCase())
const preview_visible = ref(false)
const preview_images = computed(() => image_url.value ? [image_url.value] : [])

const image_source = computed(() => image_state.value === 'error' ? null : image_url.value)
const image_loading = computed(() => Boolean(image_source.value) && image_state.value === 'loading')
const image_previewable = computed(() => props.previewable && Boolean(image_source.value))

const size_computed = computed(() => {
  switch (props.size) {
    case 'inline': return '2em'
    case 'xsmall': return '1.25rem'
    case 'small': return '2rem'
    case 'medium': return '3rem'
    case 'large': return '4rem'
    case 'xlarge': return '8rem'
    default: return '2rem'
  }
})

watch(image_url, () => {
  fade_on_settle.value = false
  image_state.value = 'loading'
}, { flush: 'sync' })
watch(avatar_image, (image) => {
  if (image && image.getAttribute('src') === image_url.value)
    image_state.value = image_load_state(image)
}, { flush: 'post' })

function on_click() {
  if (image_previewable.value) {
    preview_visible.value = true
  }
}

function on_image_settled(event: Event) {
  const image = avatar_image.value
  if (image && event.currentTarget === image && image.getAttribute('src') === image_url.value) {
    // Images already settled at mount skip the loading layer's fade.
    fade_on_settle.value ||= image_state.value === 'loading'
    image_state.value = event.type === 'error' ? 'error' : image_load_state(image)
  }
}
</script>

<style scoped>
  .avatar-wrapper {
    @apply shrink-0 relative inline-flex overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700;
  }

  .avatar-image-fade,
  .avatar-fade-enter-active,
  .avatar-fade-leave-active {
    transition: opacity var(--image-state-duration) var(--image-state-easing);
  }

  .avatar-fade-enter-from,
  .avatar-fade-leave-to {
    @apply opacity-0;
  }

  .avatar-previewable {
    @apply transition-all duration-300 ease-in-out;
  }

  .avatar-previewable:hover {
    @apply shadow-lg shadow-slate-900/10;
  }

  .avatar-overlay {
    @apply pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-900/45 opacity-0 transition-opacity duration-200;
  }

  .avatar-previewable:hover .avatar-overlay {
    @apply opacity-100;
  }

  .avatar-overlay-icon {
    @apply text-2xl text-slate-100 drop-shadow;
  }

  .avatar-fallback {
    @apply absolute inset-0 flex items-center justify-center bg-slate-300 font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200;
  }
</style>
