<template>
  <div ref="body" class="story-body">
    <RenderedBody />
  </div>
  <ClientOnly>
    <MyImagePreview
      v-if="gallery_images.length"
      v-model:visible="gallery_open"
      :images="gallery_images"
      :initial-index="gallery_index"
    />
  </ClientOnly>
</template>

<script setup lang="ts">
import type { ContentHtmlNode, ContentHtmlResource, ContentHtmlView } from '@shared/content-html-view'
import type { ArchiveQuoteVariant } from '@stupig/stml/quote-variants'
import type { FunctionalComponent, VNodeChild } from 'vue'
import type { FlowScrollSpans } from '~/features/content/stml/preview/flow-scroll-anchors'
import { layoutCarouselItems } from '@stupig/stml/carousel-items'
import { mediaCaptionText } from '@stupig/stml/format-layout'
import { renderNativeAnchor } from '@stupig/stml/native-anchor'
import { isArchiveQuoteVariant } from '@stupig/stml/quote-variants'
import { createCommentVNode, Fragment, h, toRaw } from 'vue'
import MyIcon from '~/components/MyIcon.vue'
import { alert_labels } from '~/features/content/stml/alerts'
import { carousel_snapshot_key } from '~/features/content/stml/preview/carousel'
import { same_preview_data } from '~/features/content/stml/preview/data-equality'
import { flow_scroll_end, flow_scroll_start } from '~/features/content/stml/preview/flow-scroll-anchors'
import { compensate_section_push, layout_heading_offsets, observe_heading_layout, reset_heading_compensation } from '~/features/content/stml/preview/sticky-headings'
import { observe_table_widths } from '~/features/content/stml/preview/table-widths'
import HtmlCarousel from './Carousel.vue'
import LinkCard from './LinkCard.vue'
import MediaCard from './MediaCard.vue'
import Placeholder from './Placeholder.vue'
import PrivateContent from './PrivateContent.vue'

const props = defineProps<{
  view: Pick<ContentHtmlView, 'nodes'>
  viewerKey?: string
  folderOpenable?: boolean
  flowSpans?: FlowScrollSpans
}>()
const emit = defineEmits<{
  'folder-open': [path: string]
  'activate': [resource: Extract<ContentHtmlResource, { status: 'ready' }>, event: MouseEvent]
}>()

type ElementNode = Extract<ContentHtmlNode, { type: 'element' }>

const body = useTemplateRef<HTMLElement>('body')
const gallery_open = ref(false)
const gallery_index = ref(0)
const gallery_images = shallowRef<string[]>([])

const body_nodes = computed<readonly ContentHtmlNode[]>((previous) => {
  const nodes = props.view.nodes
  // The draft supplies its own stable projection, with spans keyed by node.
  return previous && ! props.flowSpans && same_preview_data(previous, nodes) ? previous : nodes
})

const media = computed(() => {
  const urls: string[] = []
  const entries = new Map<ElementNode, { index: number, key: string }>()
  const occurrences = new Map<string, number>()
  function collect(nodes: readonly ContentHtmlNode[]) {
    for (const node of nodes) {
      if (node.type !== 'element')
        continue
      if (node.tag === 'image-card' && node.resource?.status === 'ready') {
        const url = node.resource.url
        const occurrence = (occurrences.get(url) ?? 0) + 1
        occurrences.set(url, occurrence)
        entries.set(node, { index: urls.push(url) - 1, key: `image:${url}:${occurrence}` })
      }
      collect(node.children)
    }
  }
  collect(body_nodes.value)
  return { entries, urls }
})

function reset_gallery() {
  gallery_open.value = false
  gallery_index.value = 0
  gallery_images.value = []
}

watch(() => props.viewerKey, reset_gallery, { flush: 'sync' })
watch(() => media.value.urls, (current, previous) => {
  if (current.length !== previous.length || current.some((url, index) => url !== previous[index]))
    reset_gallery()
}, { flush: 'sync' })

function open_image(node: ElementNode, src: string) {
  const entry = media.value.entries.get(node)
  if (entry) {
    const urls = media.value.urls.slice()
    urls[entry.index] = src
    gallery_images.value = urls
    gallery_index.value = entry.index
    gallery_open.value = true
  }
}

function has_caption(nodes: readonly ContentHtmlNode[]) {
  return nodes.some(node => node.type !== 'text' || /[^\t\n\f\r ]/u.test(node.text))
}

// An inline card can contain a block caption, even through another inline
// wrapper. The HTML parser would close a native <p> at that inner block.
function contains_block(node: ContentHtmlNode): boolean {
  if (node.type === 'redacted')
    return node.placement === 'block'
  return node.type === 'element' && (node.block || node.children.some(contains_block))
}

function has_control(nodes: readonly ContentHtmlNode[]): boolean {
  return nodes.some(node => node.type === 'element' && (
    (node.tag === 'a' && node.resource?.status !== 'denied')
    || (['link-card', 'file-card', 'content-card', 'image-card', 'iframe-card', 'iframe'].includes(node.tag) && node.resource?.status === 'ready')
    || ['details', 'summary', 'carousel'].includes(node.tag)
    || (['audio', 'video'].includes(node.tag) && node.attrs.controls !== undefined)
    || (node.sourceKind === 'link' && node.resource?.status === 'invalid')
    || has_control(node.children)
  ))
}

function has_table(node: ContentHtmlNode): boolean {
  return node.type === 'element' && (
    node.tag === 'table' || (node.tag !== 'carousel' && node.children.some(has_table))
  )
}

function carousel_items(nodes: readonly ContentHtmlNode[], path: string): VNodeChild[] {
  return layoutCarouselItems(nodes, node => node.type === 'element' && node.block).map((item) => {
    if (item.type === 'gap')
      return h('span', { 'class': 'carousel-space', 'aria-hidden': 'true' }, ' ')
    if (item.type === 'prose')
      return h('span', { class: 'carousel-content-item' }, item.parts.map(part => typeof part === 'string' ? part : render_node(part.node, `${path}.${part.key}`)))
    const rendered = render_node(item.node, `${path}.${item.key}`)
    return item.type === 'card'
      ? rendered
      : h('div', {
          class: ['carousel-content-item', has_table(item.node) && 'carousel-content-item-intrinsic'],
        }, [rendered])
  })
}

function render_children(nodes: readonly ContentHtmlNode[], path: string) {
  return nodes.map((node, index) => render_flow_node(node, `${path}.${index}`))
}

function render_table(nodes: readonly ContentHtmlNode[], path: string): VNodeChild[] {
  const children: VNodeChild[] = []
  let rows: VNodeChild[] = []
  for (const [index, node] of nodes.entries()) {
    if (node.type === 'text' && ! node.text.trim())
      continue
    const rendered = render_node(node, `${path}.${index}`)
    if (node.type === 'element' && node.tag === 'tr') {
      rows.push(rendered)
    }
    else {
      if (rows.length)
        children.push(h('tbody', rows))
      rows = []
      children.push(rendered)
    }
  }
  if (rows.length)
    children.push(h('tbody', rows))
  return children
}

function iframe_pixels(value: string | undefined, fallback: number) {
  return value === undefined ? fallback : Number(/^\s*(\d+(?:\.\d+)?)(?:px)?\s*$/iu.exec(value)?.[1])
}

const invalid = { status: 'invalid' } as const
const quoteStyles = {
  info: { color: 'note', icon: 'lucide:info', title: alert_labels.NOTE },
  warning: { color: 'warning', icon: 'lucide:triangle-alert', title: alert_labels.WARNING },
  error: { color: 'caution', icon: 'lucide:octagon-alert', title: '错误' },
  tip: { color: 'tip', icon: 'lucide:lightbulb', title: alert_labels.TIP },
} satisfies Record<ArchiveQuoteVariant, { color: string, icon: string, title: string }>

function render_flow_node(node: ContentHtmlNode, path: string) {
  const rendered = render_node(node, path)
  const span = props.flowSpans?.get(toRaw(node))
  return span
    ? h(Fragment, { key: path }, [createCommentVNode(flow_scroll_start(span)), rendered, createCommentVNode(flow_scroll_end)])
    : rendered
}

function render_node(node: ContentHtmlNode, path: string): VNodeChild {
  if (node.type === 'text')
    return node.text
  if (node.type === 'redacted')
    return h(PrivateContent, { key: path, denied: true, block: node.placement === 'block', line: props.flowSpans ? undefined : node.line })
  const resource = node.resource ?? invalid
  const attrs = { ... node.attrs, key: path }
  const line = props.flowSpans ? undefined : node.line
  const children = () => render_children(node.children, path)
  if (node.tag === 'p' && node.children.some(contains_block))
    return h('div', { ... attrs, 'role': 'paragraph', 'data-line': line }, children())
  switch (node.tag) {
    case 'a':
      if (resource.status === 'denied')
        return h(Placeholder, { key: path, kind: 'denied', size: 'inline', reason: resource.reason ?? 'attachment_denied' })
      return renderNativeAnchor({ ... attrs, 'data-line': line, 'href': resource.status === 'ready' ? resource.url : undefined }, node.children,
        (child, index) => render_flow_node(child, `${path}.${index}`))
    case 'image-card':
    case 'iframe-card': {
      const entry = media.value.entries.get(node)
      const captioned = has_caption(node.children)
      return h(MediaCard, {
        ... attrs,
        'key': entry?.key ?? path,
        'data-line': line,
        'kind': node.tag === 'image-card' ? 'image' : 'iframe',
        resource,
        'alt': node.attrs.alt || node.attrs.title || (captioned && mediaCaptionText(node.children)) || (resource.status === 'ready' ? resource.title : undefined),
        captioned,
        'block': node.block,
        'index': entry?.index,
        'onPreview': (src: string) => open_image(node, src),
      }, { default: children })
    }
    case 'link-card':
    case 'file-card':
    case 'content-card': {
      const hasContent = has_caption(node.children)
      const captioned = node.tag !== 'link-card' && hasContent
      return h(LinkCard, {
        ... attrs,
        'data-line': line,
        resource,
        'sourceKind': node.sourceKind ?? (node.tag === 'content-card' ? 'story' : node.tag === 'file-card' ? 'file' : 'link'),
        'title': node.attrs.title,
        captioned,
        'nested': has_control(node.children),
        'block': node.block || (captioned && node.children.some(child => child.type === 'element' && child.block)),
        'folderOpenable': props.folderOpenable,
        'onFolderOpen': (folder: string) => emit('folder-open', folder),
        'onActivate': (item, event) => emit('activate', item, event),
      }, { default: hasContent ? children : () => [] })
    }
    case 'good':
      return h(PrivateContent, { ... attrs, block: node.block, line }, { default: children })
    case 'carousel':
      return h(HtmlCarousel, { ... attrs, block: node.block, line, endLine: props.flowSpans ? undefined : node.endLine, snapshotKey: carousel_snapshot_key(node, path) }, { default: () => carousel_items(node.children, path) })
    case 'img':
      if (resource.status === 'pending')
        return h(Placeholder, { ... attrs, kind: 'pending', size: 'media', reason: 'image_pending' })
      return resource.status === 'ready'
        ? h('img', { ... attrs, src: resource.url })
        : h(Placeholder, { ... attrs, kind: resource.status === 'denied' ? 'denied' : 'failed', size: 'media', reason: resource.status === 'denied' ? resource.reason ?? 'attachment_denied' : 'image_failed' })
    case 'iframe': {
      if (resource.status !== 'ready')
        return h(Placeholder, { ... attrs, kind: 'failed', size: 'media', reason: 'embed_failed' })
      const frame = h('iframe', { ... attrs, 'data-line': line, 'src': resource.url })
      const width = iframe_pixels(node.attrs.width, 300)
      const height = iframe_pixels(node.attrs.height, 150)
      const percent = height / width * 100
      // Relative HTML dimensions resolve against the authored containing block.
      if (! Number.isFinite(percent) || percent <= 0)
        return frame
      return h('div', { key: path, class: 'native-iframe-frame', style: { 'width': `${width}px`, '--iframe-height': `${percent}%` } }, [frame])
    }
    case 'audio':
    case 'video':
    case 'source':
      return h(node.tag, {
        ... attrs,
        'data-line': line,
        'src': resource.status === 'ready' ? resource.url : undefined,
        'poster': node.poster?.status === 'ready' ? node.poster.url : undefined,
      }, node.tag === 'source' ? undefined : children())
    case 'table':
      return h('table', { ... attrs, 'data-line': line }, render_table(node.children, path))
    case 'caption':
      return h('caption', { ... attrs, style: node.attrs.class?.split(/\s+/u).includes('archive-caption-bottom') ? { captionSide: 'bottom' } : undefined }, children())
    case 'pre':
      return h('pre', { ... attrs, 'class': [node.attrs.class, 'code-block-frame'], 'data-line': line }, [
        h('span', { class: 'code-scroll' }, children()),
      ])
    case 'th':
    case 'td':
      return h(node.tag, attrs, children())
    case 'blockquote': {
      const { var: variant, title: customTitle, ... quoteAttrs } = node.attrs
      const alert = isArchiveQuoteVariant(variant) ? quoteStyles[variant] : undefined
      const title = customTitle?.replace(/\r\n?/gu, '\n').trim() ?? alert?.title
      return h('blockquote', {
        ... quoteAttrs,
        'key': path,
        'class': [quoteAttrs.class, alert && ['markdown-alert', `markdown-alert-${alert.color}`]],
        'data-line': line,
      }, [
        ... (title
          ? [h('p', { class: 'markdown-alert-title' }, [alert ? h(MyIcon, { name: alert.icon }) : null, h('span', title)])]
          : []),
        ... children(),
      ])
    }
  }
  return h(node.tag, { ... attrs, 'data-line': line }, ['br', 'hr', 'col', 'wbr'].includes(node.tag) ? undefined : children())
}

interface HeadingSection { level: number, children: VNodeChild[] }

const RenderedBody: FunctionalComponent = () => {
  const output: VNodeChild[] = []
  const sections: HeadingSection[] = []
  for (const [index, node] of body_nodes.value.entries()) {
    const rendered = render_flow_node(node, String(index))
    const level = node.type === 'element' ? Number(/^h([1-6])$/u.exec(node.tag)?.[1]) : NaN
    if (level) {
      while ((sections.at(- 1)?.level ?? 0) >= level)
        sections.pop()
      const children = [rendered]
      const destination = sections.at(- 1)?.children ?? output
      destination.push(h('section', { class: 'story-section', key: `heading:${index}` }, children))
      sections.push({ level, children })
    }
    else {
      (sections.at(- 1)?.children ?? output).push(rendered)
    }
  }
  return output
}

let cleanup: (() => void) | undefined
function refresh_layout() {
  cleanup?.()
  if (! body.value)
    return
  const element = body.value
  const release_tables = observe_table_widths(element)
  compensate_section_push(element)
  layout_heading_offsets(element)
  const release_headings = observe_heading_layout(element)
  cleanup = () => {
    release_tables?.()
    release_headings()
  }
}
onMounted(refresh_layout)
watch(body_nodes, () => {
  if (body.value)
    reset_heading_compensation(body.value)
}, { flush: 'pre' })
watch(body_nodes, refresh_layout, { flush: 'post' })
onBeforeUnmount(() => cleanup?.())
</script>

<style scoped src="../Stml/story-body.css"></style>
