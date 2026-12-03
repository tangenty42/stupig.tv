<template>
  <component :is="size === 'block' ? 'div' : 'span'" :class="content_placeholder_classes(kind, size, extraClass)" role="img" :aria-label="text">
    <MyIcon :name="kind === 'denied' ? 'lucide:ban' : 'lucide:triangle-alert'" />
    <span class="content-placeholder-text">{{ text }}</span>
  </component>
</template>

<script setup lang="ts">
import type { ContentPlaceholderKind, ContentPlaceholderSize } from '@shared/content-placeholder'
import { content_placeholder_classes, CONTENT_PLACEHOLDER_TEXT } from '@shared/content-placeholder'

const props = defineProps<{
  kind: ContentPlaceholderKind
  size: ContentPlaceholderSize
  reason: keyof typeof CONTENT_PLACEHOLDER_TEXT
  extraClass?: string
}>()

const text = computed(() => CONTENT_PLACEHOLDER_TEXT[props.reason])
</script>
