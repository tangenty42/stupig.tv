<template>
  <div
    ref="containerRef"
    class="my-height-transition"
    @transitionend.self="onTransitionEnd"
  >
    <div ref="innerRef" class="my-height-transition-inner">
      <slot />
    </div>
  </div>
</template>

<script lang="ts">
// Share a single preference listener across lists with many transitions.
const useHeightMotionPreference = createSharedComposable(usePreferredReducedMotion)
</script>

<script setup lang="ts">
const props = withDefaults(defineProps<{
  active?: boolean
  animateFromZero?: boolean
  duration?: number
  easing?: string
  threshold?: number
  keepExplicitHeight?: boolean
}>(), {
  active: true,
  duration: 300,
  easing: 'cubic-bezier(0.4, 0, 0.2, 1)',
  threshold: 0.5,
  keepExplicitHeight: true,
})

const containerRef = ref<HTMLElement | null>(null)
const innerRef = ref<HTMLElement | null>(null)
const motionPreference = useHeightMotionPreference()
const canAnimate = computed(() => props.active && props.duration > 0 && motionPreference.value !== 'reduce')

let observer: ResizeObserver | undefined
let cleanupTimer: ReturnType<typeof setTimeout> | undefined
let targetHeight = 0

function settle(container: HTMLElement) {
  clearTimeout(cleanupTimer)
  cleanupTimer = undefined
  delete container.dataset.heightAnimating
  container.style.transition = ''
  container.style.overflow = ''
  container.style.height = canAnimate.value && props.keepExplicitHeight ? `${targetHeight}px` : ''
}

function onTransitionEnd(event: TransitionEvent) {
  const container = containerRef.value
  if (! container || event.propertyName !== 'height' || ! cleanupTimer)
    return

  // A previous transition can finish in the same frame as a new resize.
  if (Math.abs(container.getBoundingClientRect().height - targetHeight) <= props.threshold)
    settle(container)
}

function resize(container: HTMLElement, nextHeight: number) {
  const previousHeight = targetHeight
  if (nextHeight === previousHeight || Math.abs(nextHeight - previousHeight) < props.threshold)
    return
  targetHeight = nextHeight

  // The first moving box owns the transition along this DOM path. Follow a
  // moving child frame by frame, or let a moving parent retarget smoothly.
  // DOM ancestry also keeps teleported dialogs independent.
  const moving = '[data-height-animating]'
  // A lazy cover can arrive while the surrounding loading region is moving.
  const opening = props.animateFromZero && (previousHeight === 0 || cleanupTimer !== undefined)
  if ((! opening && container.parentElement?.closest(moving)) || container.querySelector(moving)) {
    settle(container)
    return
  }

  if (! cleanupTimer) {
    // In auto mode the browser has already laid out the new content by the
    // time ResizeObserver runs. Restore the last size before the next paint.
    if (! props.keepExplicitHeight) {
      container.style.height = `${previousHeight}px`
      void container.offsetHeight
    }
    container.dataset.heightAnimating = ''
    // Avoid creating a scroll container around sticky headings.
    container.style.overflow = 'clip'
    container.style.transition = `height ${props.duration}ms ${props.easing}`
  }

  // Native CSS retargets a running transition from its interpolated height.
  container.style.height = `${nextHeight}px`
  clearTimeout(cleanupTimer)
  cleanupTimer = setTimeout(settle, props.duration + 150, container)
}

function observeHeight() {
  observer?.disconnect()
  observer = undefined
  const container = containerRef.value
  const inner = innerRef.value
  if (! container || ! inner)
    return

  if (canAnimate.value) {
    // Use layout pixels even inside a scaled dialog.
    targetHeight = Number.parseFloat(getComputedStyle(inner).height) || inner.offsetHeight
    observer = new ResizeObserver(([entry]) => {
      if (entry && canAnimate.value)
        resize(container, entry.contentRect.height)
    })
    observer.observe(inner)
  }
  settle(container)
}

onMounted(observeHeight)
watch([canAnimate, () => props.keepExplicitHeight], observeHeight, { flush: 'post' })

onBeforeUnmount(() => {
  observer?.disconnect()
  clearTimeout(cleanupTimer)
})
</script>

<style scoped>
  .my-height-transition {
    flex-shrink: 0;
    width: 100%;
  }

  .my-height-transition-inner {
    width: 100%;
    /* Establish a flow-root formatting context so child vertical margins
       (my-4, last-card mb-4, ...) do not collapse out of the measured box.
       Without this, a child's margin-top escapes the ResizeObserver-measured
       height and renders as no visible gap. */
    display: flow-root;
  }
</style>
