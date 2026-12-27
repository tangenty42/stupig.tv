<template>
  <Dialog
    :visible="visible"
    modal
    :header="header"
    :aria-label="header"
    :draggable="false"
    :closable="can_dismiss"
    :dismissable-mask="can_dismiss"
    class="w-full"
    :class="fullscreen ? '!m-0 !h-dvh !max-h-dvh !max-w-none !rounded-none' : panel_class"
    :pt="fullscreen ? { header: { class: '!px-4 !py-3 shrink-0 border-b border-slate-200 dark:border-slate-700' }, content: { class: '!p-0 flex min-h-0 flex-1 flex-col overflow-hidden' }, footer: { class: '!p-3 shrink-0 border-t border-slate-200 dark:border-slate-700' } } : undefined"
    @update:visible="update_visible"
    @after-hide="after_hide"
  >
    <template v-if="$slots.default" #default>
      <slot v-if="fullscreen" />
      <MyHeightTransition v-else>
        <slot />
      </MyHeightTransition>
    </template>

    <template v-if="$slots.header" #header>
      <slot name="header" />
    </template>

    <template v-if="$slots.footer" #footer>
      <slot name="footer" />
    </template>
  </Dialog>
</template>

<script setup lang="ts">
import { blockBodyScroll } from 'primevue/utils'

const props = withDefaults(defineProps<{
  visible: boolean
  header?: string
  pending?: boolean
  closable?: boolean
  /** Tailwind max-width class for the panel; the default suits ordinary forms. */
  panel_class?: string
  fullscreen?: boolean
}>(), {
  pending: false,
  closable: true,
  panel_class: 'max-w-md',
  fullscreen: false,
})

const emit = defineEmits<{
  'update:visible': [value: boolean]
  'after-hide': []
}>()

// PrimeVue listens on document, so the same Escape reaches every open dialog.
const parent_children = inject<Ref<number> | null>('my-dialog-children', null)
const open_children = ref(0)
provide('my-dialog-children', open_children)
watch(() => props.visible, (visible, _, cleanup) => {
  if (visible && parent_children) {
    parent_children.value ++
    cleanup(() => {
      parent_children.value --
    })
  }
}, { immediate: true })

const can_dismiss = computed(() => props.closable && ! props.pending)

// PrimeVue releases the shared body lock even when an unopened dialog
// unmounts. Keep the page locked while another modal is still on screen.
function retain_modal_scroll_lock() {
  if (document.querySelector('.p-dialog[aria-modal="true"]'))
    blockBodyScroll()
}
onUnmounted(retain_modal_scroll_lock)

function after_hide() {
  retain_modal_scroll_lock()
  emit('after-hide')
}

function update_visible(value: boolean) {
  // PrimeVue binds its Escape listener when the dialog opens. Keep the listener
  // in place and check the current state here, including after pending changes.
  if (value || (can_dismiss.value && ! open_children.value))
    emit('update:visible', value)
}
</script>
