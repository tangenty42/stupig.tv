<template>
  <MyDialog
    :visible="showing"
    header="人机验证"
    panel_class="max-w-sm"
    @update:visible="cancel"
    @after-hide="dispose"
  >
    <div class="relative isolate min-h-20">
      <MyLoading :active="! ready" class="absolute inset-0 flex items-center justify-center" label="正在加载验证组件…" compact />
      <div :ref="mount" class="verification relative" @load.capture="on_load" />
    </div>
  </MyDialog>
</template>

<script setup lang="ts">
const { showing, mount_widget, cancel } = useCaptcha()
let remove_widget: (() => void) | undefined
let observer: ResizeObserver | undefined
const ready = ref(false)

function reveal(el: HTMLElement) {
  observer?.disconnect()
  ready.value = true
  el.classList.add('widget-ready')
}

function on_load(event: Event) {
  if (event.target instanceof HTMLIFrameElement && event.currentTarget instanceof HTMLElement)
    reveal(event.currentTarget)
}

function dispose() {
  observer?.disconnect()
  observer = undefined
  remove_widget?.()
  remove_widget = undefined
}

function mount(el: unknown) {
  if (! (el instanceof HTMLElement) || ! showing.value)
    return
  // A new challenge can start before the previous dialog finishes leaving.
  dispose()
  ready.value = false
  el.classList.remove('widget-ready')
  // A frame inside a shadow root doesn't expose its load event to the host.
  observer = new ResizeObserver(([entry]) => {
    if (entry && entry.contentRect.height > 0 && ! el.querySelector('iframe'))
      reveal(el)
  })
  observer.observe(el)
  mount_widget(el, (remove) => {
    remove_widget = remove
  })
}

onBeforeUnmount(() => {
  cancel()
  dispose()
})
</script>

<style scoped>
  @media (prefers-reduced-motion: no-preference) {
    .widget-ready {
      animation: widget-fade 200ms ease-out;
    }
  }

  @keyframes widget-fade {
    from {
      opacity: 0;
    }

    to {
      opacity: 1;
    }
  }
</style>
