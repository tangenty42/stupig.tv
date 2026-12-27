<template>
  <ImageFrame :src="src" :alt="alt" :image="image" :layout="constrained ? 'constrained-cover' : 'cover'" />
</template>

<script setup lang="ts">
import type { ContentAttachment } from '@shared/types/content'
import ImageFrame from './ImageFrame.vue'

defineProps<{ src?: string, alt: string, image?: ContentAttachment['image'], constrained?: boolean }>()
</script>
