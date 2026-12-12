<template>
  <Placeholder v-if="resource.status === 'denied'" kind="denied" size="inline" reason="attachment_denied" />
  <Placeholder v-else-if="sourceKind !== 'link' && ! canOpen && ! captioned" kind="failed" size="inline" :reason="sourceKind === 'story' ? 'story_failed' : 'attachment_failed'" />
  <CardFrame
    v-else-if="sourceKind === 'story'"
    :tag="captioned ? captionTag : 'a'"
    :caption-tag="captionTag"
    v-bind="captioned ? $attrs : { ... $attrs, ... linkAttrs }"
    class="link-card story-card"
    :bottom-border="canOpen"
    :body-link="captioned && canOpen ? { ... linkAttrs, class: 'story-card-body', onClick: activate } : undefined"
    brand-theme="primary"
    :brand="canOpen ? { title: '蠢猪档案' } : undefined"
    :title="title"
    v-on="captioned ? {} : { click: activate }"
  >
    <template #brandIcon>
      <MyIcon name="lucide:book-open" />
    </template>
    <template v-if="canOpen && ready?.story">
      <span v-if="ready.story.cover?.status === 'ready'" class="story-card-cover">
        <StoryCover :src="ready.story.cover.url" :alt="ready.story.coverAlt ?? ready.story.title" :image="ready.story.cover.image" />
      </span>
      <span class="story-card-content">
        <span class="story-card-title">{{ ready.story.title }}</span>
        <span v-if="ready.story.desc" class="story-card-desc">{{ ready.story.desc }}</span>
        <MyIcon v-if="rating" :name="rating.icon" mode="svg" class="story-card-rating" :style="{ color: rating.color }" role="img" :aria-label="rating.alt" :aria-hidden="false" />
      </span>
    </template>
    <Placeholder v-else kind="failed" size="inline" reason="story_failed" />
    <template v-if="captioned" #caption>
      <slot />
    </template>
  </CardFrame>
  <CardFrame
    v-else-if="sourceKind === 'file' || sourceKind === 'folder'"
    :tag="captioned ? captionTag : fileTag"
    :caption-tag="captionTag"
    v-bind="captioned ? $attrs : { ... $attrs, ... fileAttrs }"
    class="link-card file-card"
    :class="[cardClasses, { 'file-card-captioned': captioned && canOpen }]"
    :bottom-border="canOpen"
    :brand-theme="ready?.privacy"
    :title="title"
    v-on="captioned ? {} : fileEvents"
  >
    <template v-if="brand" #header>
      <Brand :kind="brand" />
    </template>
    <Placeholder v-if="! canOpen" kind="failed" size="inline" reason="attachment_failed" />
    <component :is="captioned ? fileTag : 'span'" v-else v-bind="captioned ? fileAttrs : {}" class="file-card-body" v-on="captioned ? fileEvents : {}">
      <MyIcon :name="cardIcon" class="file-card-icon" />
      <span class="file-card-content">
        <span class="file-card-name">{{ cardName }}</span>
        <span v-if="cardSize" class="file-card-size">{{ cardSize }}</span>
      </span>
      <MyIcon name="lucide:external-link" class="link-card-open" />
    </component>
    <template v-if="captioned" #caption>
      <slot />
    </template>
  </CardFrame>
  <CardFrame v-else-if="nested" :tag="captionTag" class="link-card link-chip link-group" :data-line="$attrs['data-line']" :bottom-border="canOpen" :brand-theme="ready?.privacy">
    <component :is="captionTag" class="link-card-label">
      <slot />
    </component>
    <span class="link-group-action">
      <a v-bind="{ ... $attrs, ... linkAttrs }" class="link-group-target" :title="title" :data-line="undefined" aria-label="打开外层链接" @click="activate" @auxclick="onAuxclick" @keydown="onKeydown">
        <MyIcon name="lucide:external-link" class="link-card-open" />
      </a>
    </span>
  </CardFrame>
  <CardFrame v-else tag="a" v-bind="{ ... $attrs, ... linkAttrs }" class="link-card link-chip" :title="title" :bottom-border="canOpen" :brand-theme="ready?.privacy" @click="activate" @auxclick="onAuxclick" @keydown="onKeydown">
    <span class="link-card-label"><slot>{{ ready?.url ?? '链接无效' }}</slot></span>
    <MyIcon name="lucide:external-link" class="link-card-open" />
  </CardFrame>
</template>

<script setup lang="ts">
import type { ContentHtmlResource, ContentHtmlSourceKind } from '@shared/content-html-view'
import { attachment_base_name, attachment_name_without_private_suffix } from '@shared/content-markdown'
import { story_rating, story_rating_rank } from '@shared/types/content'
import { file_icon } from '~/features/content/attachments/rules'
import { story_rating_colors, story_rating_icon } from '~/features/content/story-presentation'
import { format_bytes } from '~/utils/size'
import StoryCover from '../Story/Cover.vue'
import Brand from './Brand.vue'
import CardFrame from './CardFrame'
import Placeholder from './Placeholder.vue'

type ReadyResource = Extract<ContentHtmlResource, { status: 'ready' }>

defineOptions({ inheritAttrs: false })
const props = defineProps<{
  sourceKind: ContentHtmlSourceKind
  resource: ContentHtmlResource
  title?: string
  captioned?: boolean
  nested?: boolean
  block?: boolean
  ariaLabel?: string
  folderOpenable?: boolean
}>()

const emit = defineEmits<{
  'folder-open': [path: string]
  'activate': [resource: ReadyResource, event: MouseEvent]
}>()

const { info } = useMyToast()
const ready = computed(() => props.resource.status === 'ready' ? props.resource : undefined)
const canOpen = computed(() => {
  if (props.sourceKind === 'folder')
    return !! ready.value?.folder
  if (props.sourceKind === 'story' && ! ready.value?.story)
    return false
  return !! ready.value?.url
})
const rating = computed(() => {
  const labels = ready.value?.story?.labels
  if (! labels)
    return undefined
  const rank = story_rating_rank(labels)
  return rank ? { icon: story_rating_icon(rank), color: story_rating_colors[rank - 1], alt: story_rating(labels) } : undefined
})
const brand = computed(() => props.sourceKind === 'folder' && ready.value?.privacy === 'private' ? 'folder' : ready.value?.privacy)
const cardClasses = computed(() => ({
  'folder-card': props.sourceKind === 'folder',
  'file-card-private': !! brand.value,
  'file-card-redacted': brand.value === 'redacted',
}))
const cardName = computed(() => {
  const name = attachment_base_name(ready.value?.title ?? ready.value?.folder ?? '')
  return props.sourceKind === 'file' ? attachment_name_without_private_suffix(name) : name
})
const cardIcon = computed(() => props.sourceKind === 'folder' ? 'lucide:folder' : file_icon({ file_name: cardName.value, mime_type: ready.value?.mime ?? null }))
const cardSize = computed(() => props.sourceKind === 'folder'
  ? `${ready.value?.itemCount ?? 0} 项`
  : ready.value?.bytes === undefined ? undefined : format_bytes(ready.value.bytes))
const folderAttrs = computed(() => ({
  'data-folder-card': ready.value?.folder,
  'role': 'button',
  'tabindex': 0,
  'aria-label': `在附件中展开：${cardName.value}`,
}))
const opensNewTab = computed(() => canOpen.value && ! ready.value?.url.startsWith('#'))
const linkAttrs = computed(() => ({
  'href': canOpen.value ? ready.value?.url : undefined,
  'target': opensNewTab.value ? '_blank' : undefined,
  'rel': opensNewTab.value ? 'noopener noreferrer' : undefined,
  'aria-label': props.ariaLabel,
  'data-attachment-url': ready.value?.attachmentUrl,
  'data-private': ready.value?.privacy === 'private' ? '' : undefined,
  ... (canOpen.value ? {} : { 'data-invalid-link': '', 'role': 'link', 'tabindex': 0 }),
}))
const fileTag = computed(() => props.sourceKind === 'folder' ? 'span' : 'a')
const fileAttrs = computed(() => props.sourceKind === 'folder' ? folderAttrs.value : linkAttrs.value)
const captionTag = computed(() => props.block ? 'div' : 'span')
const fileEvents = { click: activate, keydown: onKeydown }

function activateFolder(event: Event) {
  event.preventDefault()
  if (props.folderOpenable && ready.value?.folder)
    emit('folder-open', ready.value.folder)
  else
    info('预览中无法打开附件列表~')
}

function invalidLink(event: Event) {
  event.preventDefault()
  info('链接无效~')
}

function activate(event: MouseEvent) {
  if (! canOpen.value)
    invalidLink(event)
  else if (props.sourceKind === 'folder')
    activateFolder(event)
  else if (ready.value)
    emit('activate', ready.value, event)
}

function onAuxclick(event: MouseEvent) {
  if (event.button === 1 && ! canOpen.value)
    invalidLink(event)
}

function onKeydown(event: KeyboardEvent) {
  if (props.sourceKind === 'folder' && (event.key === 'Enter' || event.key === ' '))
    activateFolder(event)
  else if (event.key === 'Enter' && ! canOpen.value)
    invalidLink(event)
}
</script>
