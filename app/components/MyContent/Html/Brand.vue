<template>
  <CardBrand :class="classes" :title="labels[kind]">
    <template #icon>
      <MyIcon :name="kind === 'redacted' ? REDACTION_ICON : PRIVATE_ICON" />
    </template>
  </CardBrand>
</template>

<script setup lang="ts">
import { PRIVATE_ICON, REDACTION_ICON } from '~/features/content/privacy-marker'
import CardBrand from './CardBrand.vue'

const props = defineProps<{
  kind: 'private' | 'redacted' | 'folder' | 'content'
  image?: boolean
}>()

const labels = { private: '机密附件', redacted: '机密附件删减版', folder: '机密文件夹', content: '机密内容' }
const classes = computed(() => ({
  'attachment-privacy-brand': true,
  'attachment-privacy-brand-redacted': props.kind === 'redacted',
  'private-image-block-brand': props.image,
  'private-image-block-brand-redacted': props.image && props.kind === 'redacted',
}))
</script>
