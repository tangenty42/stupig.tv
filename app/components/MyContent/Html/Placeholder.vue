<template>
  <component :is="size === 'block' ? 'div' : 'span'" :class="content_placeholder_classes(kind, size, extraClass)" :role="kind === 'pending' ? 'status' : 'img'" :aria-label="text">
    <MyIcon :name="content_placeholder_icons[kind]" :class="{ 'motion-safe:animate-spin': kind === 'pending' }" />
    <span class="content-placeholder-text">{{ text }}</span>
  </component>
</template>

<script setup lang="ts">
import type { ContentPlaceholderKind, ContentPlaceholderSize } from '@shared/content-placeholder'
import { content_placeholder_classes, CONTENT_PLACEHOLDER_TEXT } from '@shared/content-placeholder'

const props = defineProps<{
  kind: ContentPlaceholderKind | 'pending'
  size: ContentPlaceholderSize
  reason: keyof typeof labels
  extraClass?: string
}>()
const content_placeholder_icons = { denied: 'lucide:ban', failed: 'lucide:triangle-alert', pending: 'lucide:loader-circle' }
const labels = {
  ... CONTENT_PLACEHOLDER_TEXT,
  original_denied: '你无权查看此处的原图',
  legal_failed: '渲染失败：协议版本不存在',
  attachment_pending: '正在加载附件',
  image_pending: '正在加载图片',
  story_pending: '正在加载档案',
  legal_pending: '正在加载协议',
}

const text = computed(() => labels[props.reason])
</script>
