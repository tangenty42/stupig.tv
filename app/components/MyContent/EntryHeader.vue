<template>
  <MyContentEntryToolbar v-if="$slots.actions" ref="toolbar" v-bind="toolbarProps" :text="!! cover">
    <slot name="actions" :text="!! cover" />
  </MyContentEntryToolbar>
  <section class="story-header story-header-band relative mt-5">
    <MyContentEntrySummary
      variant="header" v-bind="summary" :labels="visible_labels" :toolbar-targets="toolbar?.maskTargets"
      @preview="preview"
    >
      <template v-if="$slots.labels" #labels>
        <slot name="labels" />
      </template>
      <template v-if="$slots['secondary-labels']" #secondary-labels>
        <slot name="secondary-labels" />
      </template>
      <template v-if="$slots['date-extra']" #date-extra>
        <slot name="date-extra" />
      </template>
    </MyContentEntrySummary>
    <ClientOnly>
      <MyImagePreview v-if="cover" v-model:visible="preview_visible" :images="preview_images" :initial-index="0" />
    </ClientOnly>
  </section>
</template>

<script setup lang="ts">
import type { SummaryProps } from './EntrySummary.vue'
import type EntryToolbar from './EntryToolbar.vue'
import { story_labels } from '~/features/content/kinds/story/story-presentation'

const { toolbarProps, labels, ... summary } = defineProps<SummaryProps & {
  toolbarProps?: InstanceType<typeof EntryToolbar>['$props']
  labels?: string[]
}>()
const visible_labels = computed(() => story_labels(labels ?? []))
const toolbar = useTemplateRef<InstanceType<typeof EntryToolbar>>('toolbar')
const preview_visible = ref(false)
const preview_images = ref<string[]>([])
function preview(src: string) {
  preview_images.value = [src]
  preview_visible.value = true
}
</script>
