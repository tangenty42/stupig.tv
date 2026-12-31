<template>
  <Placeholder
    v-if="resource.status === 'denied'" kind="denied" :reason="resource.reason ?? 'attachment_denied'" size="inline"
    :extra-class="sourceKind === 'link' ? undefined : 'content-placeholder-attachment'"
  />
  <span v-else-if="resource.status === 'pending' && sourceKind === 'link'" class="link-card link-chip" role="status">
    <MyIcon name="lucide:loader-circle" class="motion-safe:animate-spin" />
    <span class="link-card-label"><slot>正在加载链接</slot></span>
  </span>
  <CardFrame
    v-else-if="sourceKind !== 'link' && ! canOpen"
    v-bind="$attrs"
    :tag="captionTag"
    class="carousel-item"
    :class="{ 'carousel-item-captioned': captioned }"
  >
    <Placeholder
      :kind="resource.status === 'pending' ? 'pending' : 'failed'"
      :reason="resource.status === 'pending' ? loadingReason : contentFailure ?? 'attachment_failed'"
      :size="contentFailure ? 'media' : 'inline'"
      :extra-class="contentFailure ? undefined : 'content-placeholder-attachment'"
    />
    <template v-if="captioned" #caption>
      <slot />
    </template>
  </CardFrame>
  <CardFrame
    v-else-if="contentFailure"
    :tag="captioned ? captionTag : 'a'"
    :caption-tag="captionTag"
    v-bind="captioned ? $attrs : { ... $attrs, ... linkAttrs }"
    class="link-card story-card"
    bottom-border
    :body-link="captioned ? { ... linkAttrs, class: 'story-card-body', onClick: activate } : undefined"
    :brand-theme="sourceKind === 'story' ? 'primary' : undefined"
    :brand="contentBrand"
    :title="title"
    v-on="captioned ? {} : { click: activate }"
  >
    <template #brandIcon>
      <MyIcon :name="sourceKind === 'legal' ? 'lucide:scroll-text' : 'lucide:book-open'" />
    </template>
    <span v-if="story" class="story-card-summary relative block min-w-0">
      <MyContentEntrySummary
        variant="card" v-bind="story_card_summary(story, timeContext.timezone)"
        :cover="cover?.url" :cover-image="cover?.image" :cover-alt="story.coverAlt ?? story.title"
      />
    </span>
    <MyContentEntrySummary
      v-else-if="ready?.legal && ready.title" variant="card"
      v-bind="policySummary({ ... ready.legal, ... ready.legal.policy, title: ready.title }, !! ready.legal.policy?.kind)"
    />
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
    :class="[cardClasses, { 'file-card-captioned': captioned }]"
    bottom-border
    :brand-theme="ready?.privacy"
    :title="title"
    v-on="captioned ? {} : fileEvents"
  >
    <template v-if="brand" #header>
      <Brand :kind="brand" />
    </template>
    <component :is="captioned ? fileTag : 'span'" v-bind="captioned ? fileAttrs : {}" class="file-card-body" v-on="captioned ? fileEvents : {}">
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
import { attachment_base_name, attachment_name_without_private_suffix } from '@shared/content/attachment-path'
import { file_icon } from '~/features/content/attachments/rules'
import { usePolicyCardSummary } from '~/features/content/kinds/legal/policy-card'
import { story_card_summary } from '~/features/content/kinds/story/story-presentation'
import { format_bytes } from '~/utils/size'
import Brand from './Brand.vue'
import CardFrame from './CardFrame'
import Placeholder from './Placeholder.vue'

type ReadyResource = Extract<ContentHtmlResource, { status: 'ready' }>

defineOptions({ inheritAttrs: false })
const props = defineProps<{
  displayPath?: string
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
const timeContext = useDisplayTimeContext()
const policySummary = usePolicyCardSummary(() => ready.value?.legal)
const story = computed(() => ready.value?.story)
const cover = computed(() => story.value?.cover?.status === 'ready' ? story.value.cover : undefined)
const loadingReason = computed(() => props.sourceKind === 'legal' ? 'legal_pending' : props.sourceKind === 'story' ? 'story_pending' : 'attachment_pending')
const contentFailure = computed(() => props.sourceKind === 'legal' ? 'legal_failed' : props.sourceKind === 'story' ? 'story_failed' : undefined)
const contentBrand = computed(() => props.sourceKind === 'legal'
  ? { title: '协议与政策', color: { light: '#2563eb', dark: '#1d4ed8', ink: '#fff' } }
  : { title: '蠢猪档案' })
const canOpen = computed(() => {
  if (props.sourceKind === 'folder')
    return !! ready.value?.folder
  if (props.sourceKind === 'legal' && ! (ready.value?.legal && ready.value.title))
    return false
  if (props.sourceKind === 'story' && ! ready.value?.story)
    return false
  return !! ready.value?.url
})
const brand = computed(() => props.sourceKind === 'folder' && ready.value?.privacy === 'private' ? 'folder' : ready.value?.privacy)
const cardClasses = computed(() => ({
  'folder-card': props.sourceKind === 'folder',
  'file-card-private': !! brand.value,
  'file-card-redacted': brand.value === 'redacted',
}))
const cardName = computed(() => {
  if (props.displayPath)
    return props.displayPath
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
