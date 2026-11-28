<template>
  <section :aria-labelledby="id" class="min-w-0">
    <h2 :id="id" ref="heading" tabindex="-1" class="mb-4 [scroll-margin-top:calc(var(--app-header-height,0px)+1rem)]">
      {{ title }}
    </h2>
    <div class="card min-w-0 p-5 text-slate-700 dark:text-white">
      <MyHeightTransition>
        <slot />
      </MyHeightTransition>
    </div>
    <slot name="after" />
  </section>
</template>

<script setup lang="ts">
defineProps<{ title: string }>()

const id = useId()
const heading = useTemplateRef<HTMLHeadingElement>('heading')

function focusHeading() {
  heading.value?.focus({ preventScroll: true })
  heading.value?.scrollIntoView({ block: 'start' })
}

defineExpose({ focusHeading })
</script>
