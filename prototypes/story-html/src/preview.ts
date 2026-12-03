import type { PropType, VNodeChild } from 'vue'
import type { ArchiveDocument, ArchiveNode, PublicArchive, PublicArchiveNode } from './core.ts'
import type { ArchiveDestinationKind } from './urls.ts'
import { defineComponent, h, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { archiveIframeUrl, archiveTags, isArchiveUrl, nativeArchiveTags } from './core.ts'
import { renderNativeAnchor } from './native-anchor.ts'
import { parseArchiveReference } from './references.ts'
import { authoredArchiveUrl, nativeWebUrl } from './urls.ts'

export type { ArchiveDestinationKind } from './urls.ts'
export type ArchiveRenderNode = ArchiveNode | PublicArchiveNode
export type ArchiveDestinationResolver = (source: string, kind: ArchiveDestinationKind) => string | null

export interface ArchiveLinkActivation {
  url: string
  node: ArchiveRenderNode
  event: MouseEvent
}

export interface ArchiveRenderContext {
  node: Extract<ArchiveRenderNode, { type: 'element' }>
  url: string | null
  renderChildren: () => VNodeChild[]
  defaultRender: () => VNodeChild
  openImage: () => void
}

export type ArchiveRenderers = Readonly<Partial<Record<string, (context: ArchiveRenderContext) => VNodeChild>>>

export interface ArchivePreviewProps {
  document: ArchiveDocument | PublicArchive | null
  resolveDestination?: ArchiveDestinationResolver
  renderers?: ArchiveRenderers
  sourceAnchors?: boolean
  stickyHeadings?: boolean
  showSummary?: boolean
  onOpenLink?: (activation: ArchiveLinkActivation) => void
}

interface GalleryImage {
  url: string
  alt: string
  node?: ArchiveRenderNode
}

type Element = Extract<ArchiveRenderNode, { type: 'element' }>

const unavailable = '资源无法打开'
const privatePlaceholder = '你无权查看此处的机密内容'
const globalAttrs = new Set(['id', 'class', 'title', 'lang', 'dir', 'aria-label', 'aria-hidden'])
const destinationAttrs = new Set(['href', 'src', 'poster'])
const booleanAttrs = new Set(['allowfullscreen', 'controls', 'loop', 'muted', 'open', 'reversed'])

function displaySource(source: string) {
  const reference = parseArchiveReference(source)
  if (reference)
    return reference.target
  const name = source.replace(/^(?:att|content):\/\//iu, '')
  try {
    return decodeURIComponent(name)
  }
  catch {
    return name
  }
}

function destination(source: string, kind: ArchiveDestinationKind, resolve?: ArchiveDestinationResolver) {
  const use = kind === 'file' ? 'attachment' : kind === 'link' ? 'link' : 'media'
  if (! isArchiveUrl(source, use))
    return null
  if (kind === 'link' && source.startsWith('#'))
    return source
  const candidate = (resolve ? resolve(source, kind) : source)?.trim()
  if (! candidate || candidate.startsWith('//') || /[\\\p{Cc}]/u.test(candidate))
    return null
  const image = kind === 'image' || kind === 'cover'
  try {
    const { protocol, username, password } = new URL(candidate, 'https://story-html.invalid/')
    if (! username && ! password && protocol === 'https:')
      return candidate
    const internal = /^att:\/\//iu.test(source) || (kind === 'link' && /^content:\/\//iu.test(source))
    if (resolve && candidate !== source && protocol === 'blob:' && internal)
      return candidate
    if (resolve && candidate !== source && image && /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[a-z\d+/]+=*$/iu.test(candidate))
      return candidate
  }
  catch {
    return null
  }
  return null
}

function plainText(nodes: readonly ArchiveRenderNode[]): string {
  return nodes.map((node) => {
    if (node.type === 'element')
      return plainText(node.children)
    return node.type === 'text' ? node.text : privatePlaceholder
  }).join('')
}

function hasCaption(nodes: readonly ArchiveRenderNode[]) {
  return nodes.some(node => node.type !== 'text' || /[^\t\n\f\r ]/u.test(node.text))
}

function isFlow(node: ArchiveRenderNode): boolean {
  return node.type === 'element' && (tagSpec(node.tag)?.block || node.children.some(isFlow))
}

function tagSpec(tag: string) {
  return Object.hasOwn(archiveTags, tag) ? archiveTags[tag] : undefined
}

function nativeAttrs(node: Element) {
  const allowed = tagSpec(node.tag)?.attrs
  return Object.fromEntries(Object.entries(node.attrs).flatMap(([name, value]) => {
    if (destinationAttrs.has(name) || ! (globalAttrs.has(name) || allowed?.includes(name)))
      return []
    return [[name, booleanAttrs.has(name) ? true : value]]
  }))
}

function renderIframe(node: Element, url: string, attrs = nativeAttrs(node)) {
  return h('iframe', {
    ... attrs,
    src: url,
    loading: 'lazy',
    title: node.attrs.title || '嵌入视频',
    allowfullscreen: true,
    referrerpolicy: 'no-referrer',
  })
}

const ArchiveGallery = defineComponent({
  props: {
    images: { type: Array as PropType<readonly GalleryImage[]>, required: true },
    initialIndex: { type: Number, required: true },
  },
  emits: ['close'],
  setup(props, { emit }) {
    const dialog = shallowRef<HTMLDialogElement>()
    const index = ref(props.initialIndex)

    function step(delta: number) {
      index.value = (index.value + delta + props.images.length) % props.images.length
    }

    onMounted(() => dialog.value?.showModal())

    return () => {
      const image = props.images[index.value]!
      return h('dialog', {
        'ref': dialog,
        'class': 'html-gallery',
        'aria-label': '图片预览',
        'onCancel': (event: Event) => {
          event.preventDefault()
          emit('close')
        },
        'onClick': (event: MouseEvent) => {
          if (event.target === dialog.value)
            emit('close')
        },
        'onKeydown': (event: KeyboardEvent) => {
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault()
            step(event.key === 'ArrowLeft' ? - 1 : 1)
          }
        },
      }, [
        h('div', { class: 'html-gallery-content' }, [
          h('div', { class: 'html-gallery-toolbar' }, [
            h('span', { role: 'status' }, `${index.value + 1} / ${props.images.length}`),
            h('button', { type: 'button', autofocus: true, onClick: () => emit('close') }, '关闭'),
          ]),
          h('img', { src: image.url, alt: image.alt }),
          props.images.length > 1
            ? h('div', { class: 'html-gallery-controls' }, [
                h('button', { type: 'button', onClick: () => step(- 1) }, '上一张'),
                h('button', { type: 'button', onClick: () => step(1) }, '下一张'),
              ])
            : null,
        ]),
      ])
    }
  },
})

const ArchiveCarousel = defineComponent({
  inheritAttrs: false,
  props: { block: Boolean },
  setup(props, { attrs, slots }) {
    const track = shallowRef<HTMLElement>()
    const content = shallowRef<HTMLElement>()
    const before = ref(false)
    const after = ref(false)
    let resize: ResizeObserver | undefined

    function measure() {
      if (! track.value)
        return
      const { scrollLeft, scrollWidth, clientWidth } = track.value
      before.value = scrollLeft > 1
      after.value = scrollLeft + clientWidth < scrollWidth - 1
    }

    function scroll(direction: number) {
      if (! track.value)
        return
      track.value.scrollBy({ left: direction * track.value.clientWidth * 0.8, behavior: 'smooth' })
    }

    onMounted(() => {
      measure()
      const Resize = track.value?.ownerDocument.defaultView?.ResizeObserver
      if (Resize && track.value && content.value) {
        resize = new Resize(measure)
        resize.observe(track.value)
        resize.observe(content.value)
      }
    })
    onBeforeUnmount(() => resize?.disconnect())

    return () => {
      const tag = props.block ? 'div' : 'span'
      return h(tag, { ... attrs, 'class': ['html-carousel', attrs.class], 'role': 'group', 'aria-label': '轮播' }, [
        h(tag, {
          ref: track,
          tabindex: before.value || after.value ? 0 : undefined,
          class: 'html-carousel-track',
          onScroll: measure,
        }, [
          h(tag, { ref: content, class: 'html-carousel-content' }, slots.default?.()),
        ]),
        ... (before.value || after.value
          ? [h('span', { class: 'html-carousel-controls' }, [
              h('button', { 'type': 'button', 'aria-label': '轮播向左滚动', 'disabled': ! before.value, 'onClick': () => scroll(- 1) }, '←'),
              h('button', { 'type': 'button', 'aria-label': '轮播向右滚动', 'disabled': ! after.value, 'onClick': () => scroll(1) }, '→'),
            ])]
          : []),
      ])
    }
  },
})

function rangeAttrs(node: ArchiveRenderNode | undefined) {
  if (node && 'from' in node)
    return { 'data-from': node.from, 'data-to': node.to }
  return {}
}

function headingLevel(node: ArchiveRenderNode) {
  return node.type === 'element' && /^h[1-6]$/u.test(node.tag) ? Number(node.tag[1]) : 0
}

function renderAnchored(nodes: readonly ArchiveRenderNode[], render: (node: ArchiveRenderNode) => VNodeChild, sticky: boolean, sourceAnchors: boolean) {
  const output: VNodeChild[] = []
  const sections: Array<{ level: number, children: VNodeChild[] }> = []
  let inline: ArchiveRenderNode[] = []

  function target() {
    return sections.at(- 1)?.children ?? output
  }

  function closeSection() {
    const { level, children } = sections.pop()!
    target().push(h('section', { 'class': 'html-heading-section', 'data-html-level': level }, children))
  }

  function flushInline() {
    if (inline.some(node => node.type !== 'text' || !! node.text.trim())) {
      const { 'data-from': from } = sourceAnchors ? rangeAttrs(inline[0]) : {}
      const { 'data-to': to } = sourceAnchors ? rangeAttrs(inline.at(- 1)) : {}
      target().push(h('div', { 'data-from': from, 'data-to': to, 'data-html-anchor': '' }, inline.map(render)))
    }
    inline = []
  }

  for (const node of nodes) {
    if (! isFlow(node)) {
      inline.push(node)
      continue
    }
    flushInline()
    const level = sticky ? headingLevel(node) : 0
    const anchor = h('div', {
      ... (sourceAnchors ? rangeAttrs(node) : {}),
      'data-html-anchor': '',
      'class': level ? 'html-section-heading' : undefined,
    }, [render(node)])

    if (level) {
      while (sections.length && sections.at(- 1)!.level >= level)
        closeSection()
      sections.push({ level, children: [anchor] })
    }
    else {
      target().push(anchor)
    }
  }

  flushInline()
  while (sections.length)
    closeSection()
  return output
}

function renderCarouselChildren(nodes: readonly ArchiveRenderNode[], render: (node: ArchiveRenderNode) => VNodeChild) {
  const children: VNodeChild[] = []
  let gap = false
  function append(item: VNodeChild) {
    if (gap && children.length)
      children.push(h('span', { 'class': 'html-carousel-gap', 'aria-hidden': 'true' }))
    children.push(item)
    gap = false
  }
  for (const node of nodes) {
    if (node.type !== 'text') {
      append(render(node))
      continue
    }
    gap ||= /^[\t\r\n ]/u.test(node.text)
    const text = node.text.replace(/^[\t\r\n ]+|[\t\r\n ]+$/gu, '')
    if (text)
      append(h('span', text))
    gap ||= /[\t\r\n ]$/u.test(node.text)
  }
  return children
}

export const ArchivePreview = defineComponent({
  inheritAttrs: false,
  props: {
    document: { type: Object as PropType<ArchivePreviewProps['document']>, default: null },
    resolveDestination: Function as PropType<ArchiveDestinationResolver>,
    renderers: Object as PropType<ArchiveRenderers>,
    sourceAnchors: Boolean,
    stickyHeadings: Boolean,
    showSummary: { type: Boolean, default: true },
    onOpenLink: Function as PropType<ArchivePreviewProps['onOpenLink']>,
  },
  setup(props, { attrs }) {
    const gallery = shallowRef<{ images: GalleryImage[], initialIndex: number }>()
    let galleryTrigger: HTMLElement | null = null

    function closeGallery(restoreFocus = true) {
      const trigger = galleryTrigger
      gallery.value = undefined
      galleryTrigger = null
      if (restoreFocus)
        void nextTick(() => trigger?.isConnected && trigger.focus())
    }

    watch(() => props.document, () => closeGallery(false))

    function imageFor(node: Element): GalleryImage | null {
      const source = authoredArchiveUrl(node.attrs.src, node.tag)
      const url = node.tag === 'image-card'
        ? destination(source ?? '', 'image', props.resolveDestination)
        : nativeWebUrl(source, 'image')
      return url ? { node, url, alt: node.attrs.alt ?? plainText(node.children).trim() } : null
    }

    function coverImage(): GalleryImage | null {
      const meta = props.document?.meta
      const url = destination(authoredArchiveUrl(meta?.cover, 'cover') ?? '', 'cover', props.resolveDestination)
      return url ? { url, alt: meta!.title } : null
    }

    function openImage(image: GalleryImage, event?: MouseEvent) {
      const images: GalleryImage[] = []
      function collect(nodes: readonly ArchiveRenderNode[]) {
        for (const node of nodes) {
          if (node.type !== 'element')
            continue
          if (node.tag === 'image-card' || node.tag === 'img') {
            const item = imageFor(node)
            if (item)
              images.push(item)
          }
          collect(node.children)
        }
      }
      if (props.showSummary) {
        const cover = coverImage()
        if (cover)
          images.push(cover)
      }
      collect(props.document?.nodes ?? [])
      const initialIndex = images.findIndex(item => item.node === image.node)
      if (initialIndex === - 1)
        return
      galleryTrigger = event?.currentTarget instanceof HTMLElement ? event.currentTarget : null
      gallery.value = { images, initialIndex }
    }

    function renderImageTrigger(image: GalleryImage) {
      return h('button', {
        'class': 'html-image-trigger',
        'type': 'button',
        'aria-label': image.alt ? `打开图片预览：${image.alt}` : '打开图片预览',
        'onClick': (event: MouseEvent) => openImage(image, event),
      }, [h('img', { src: image.url, alt: image.alt, loading: 'lazy' })])
    }

    function renderSummary() {
      const meta = props.document?.meta
      if (! props.showSummary || ! meta)
        return null
      const cover = coverImage()
      return h('header', { class: 'html-summary' }, [
        h('h1', meta.title),
        meta.time ? h('p', { class: 'html-summary-time' }, meta.time) : null,
        meta.labels?.length ? h('ul', { 'class': 'html-summary-labels', 'aria-label': '标签' }, meta.labels.map(label => h('li', label))) : null,
        meta.desc ? h('p', { class: 'html-summary-desc' }, meta.desc) : null,
        cover ? h('div', { class: 'html-summary-cover' }, [renderImageTrigger(cover)]) : null,
      ])
    }

    function renderLink(node: Element, url: string | null, label: VNodeChild[], text: string) {
      const block = node.children.some(isFlow)
      const tag = block ? 'div' : 'span'
      return h(tag, {
        ... nativeAttrs(node),
        class: [
          node.attrs.class, 'html-link-card', (node.tag === 'file-card' || node.tag === 'story-card') && 'html-file-card',
          url ? 'html-link-active' : 'html-link-unavailable',
        ],
      }, [
        url
          ? h('a', {
              'class': 'html-link-hit',
              'href': url,
              'target': url.startsWith('#') ? undefined : '_blank',
              'rel': 'noopener noreferrer',
              'aria-label': node.attrs['aria-label'] || text || '打开链接',
              'onClick': (event: MouseEvent) => props.onOpenLink?.({ url, node, event }),
              'onAuxclick': (event: MouseEvent) => {
                if (event.button === 1)
                  props.onOpenLink?.({ url, node, event })
              },
            })
          : null,
        h(tag, { class: 'html-link-content' }, [
          ... label,
          ! url ? h('small', { class: 'html-resource-status' }, unavailable) : null,
        ]),
        url ? h('span', { 'class': 'html-link-arrow', 'aria-hidden': 'true' }, '↗') : null,
      ])
    }

    function renderNode(node: ArchiveRenderNode): VNodeChild {
      if (node.type === 'text')
        return node.text
      if (node.type === 'redacted')
        return h('span', { class: 'html-redacted' }, privatePlaceholder)

      const source = authoredArchiveUrl(node.attrs[node.tag === 'a' ? 'href' : 'src'], node.tag) ?? ''
      const image = node.tag === 'img' || node.tag === 'image-card' ? imageFor(node) : null
      const linkKind = node.tag === 'file-card' ? 'file' : node.tag === 'link-card' || node.tag === 'story-card' ? 'link' : null
      const media = node.tag === 'audio' || node.tag === 'video' || node.tag === 'source'
      const iframe = node.tag === 'iframe' || node.tag === 'iframe-card'
      let url = image?.url ?? null
      if (iframe)
        url = archiveIframeUrl(source)
      else if (linkKind)
        url = destination(source, linkKind, props.resolveDestination)
      else if (node.tag === 'a')
        url = nativeWebUrl(source, 'link')
      else if (media)
        url = nativeWebUrl(source, 'media')
      const renderChildren = () => node.children.map(renderNode)
      const defaultRender = (): VNodeChild => {
        switch (node.tag) {
          case 'a':
            return renderNativeAnchor({ ... nativeAttrs(node), href: url }, node.children, renderNode)
          case 'link-card': {
            const labelled = hasCaption(node.children)
            const title = labelled ? plainText(node.children).trim() : node.attrs.title || displaySource(source)
            const label = labelled ? renderChildren() : [title || '链接']
            return renderLink(node, url, label, title)
          }
          case 'file-card':
          case 'story-card': {
            const title = node.attrs.title || displaySource(source)
            const kind = node.tag === 'story-card' ? '档案' : '附件'
            const card = renderLink(node, url, [h('span', { class: 'html-resource-kind' }, kind), title || '链接'], title)
            if (! hasCaption(node.children))
              return card
            const block = node.children.some(isFlow)
            return h(block ? 'figure' : 'span', { class: 'html-file-captioned' }, [
              card,
              h(block ? 'figcaption' : 'span', { class: 'html-file-caption' }, renderChildren()),
            ])
          }
          case 'img':
            return image ? renderImageTrigger(image) : h('span', { class: 'html-resource-status' }, '图片无法打开')
          case 'image-card': {
            const block = node.children.some(isFlow)
            return h(block ? 'figure' : 'span', { ... nativeAttrs(node), class: ['html-image-card', node.attrs.class] }, [
              image ? renderImageTrigger(image) : h('span', { class: 'html-resource-status' }, '图片无法打开'),
              hasCaption(node.children) ? h(block ? 'figcaption' : 'span', { class: 'html-image-caption' }, renderChildren()) : null,
            ])
          }
          case 'good': {
            const block = node.children.some(isFlow)
            return h(block ? 'aside' : 'span', { ... nativeAttrs(node), class: ['html-good', node.attrs.class] }, [
              h('small', { class: 'html-good-label' }, '机密内容'),
              h(block ? 'div' : 'span', { class: 'html-good-content' }, renderChildren()),
            ])
          }
          case 'carousel':
            return h(ArchiveCarousel, { ... nativeAttrs(node), block: node.children.some(isFlow) }, {
              default: () => renderCarouselChildren(node.children, renderNode),
            })
          case 'audio':
          case 'video':
            return h(node.tag, {
              ... nativeAttrs(node),
              controls: true,
              src: url ?? undefined,
              poster: node.tag === 'video' ? nativeWebUrl(authoredArchiveUrl(node.attrs.poster, node.tag), 'image') ?? undefined : undefined,
            }, renderChildren())
          case 'source':
            return url ? h('source', { ... nativeAttrs(node), src: url }) : null
          case 'iframe':
            return url ? renderIframe(node, url) : h('span', { class: 'html-resource-status' }, unavailable)
          case 'iframe-card': {
            const block = node.children.some(isFlow)
            const { width, height, ... containerAttrs } = nativeAttrs(node)
            return h(block ? 'figure' : 'span', { ... containerAttrs, class: ['html-iframe-card', node.attrs.class] }, [
              url
                ? renderIframe(node, url, { class: 'html-iframe-player', width, height })
                : h('span', { class: ['html-resource-status', 'html-iframe-placeholder'] }, '嵌入内容不可用'),
              hasCaption(node.children) ? h(block ? 'figcaption' : 'span', { class: 'html-iframe-caption' }, renderChildren()) : null,
            ])
          }
        }

        if (! Object.hasOwn(nativeArchiveTags, node.tag))
          return renderChildren()
        if (nativeArchiveTags[node.tag]?.kind === 'void')
          return h(node.tag, nativeAttrs(node))
        const flow = node.children.some(isFlow)
        const tag = flow && (node.tag === 'p' || ! nativeArchiveTags[node.tag]?.block) ? 'div' : node.tag
        if (tag !== 'table')
          return h(tag, nativeAttrs(node), renderChildren())

        // Existing source can use direct rows. Emit the same structure the browser builds for SSR.
        const blocks: VNodeChild[] = []
        let rows: VNodeChild[] = []
        for (const child of node.children) {
          if (child.type === 'element' && child.tag === 'tr') {
            rows.push(renderNode(child))
            continue
          }
          if (child.type === 'text' && ! child.text.trim())
            continue
          if (rows.length) {
            blocks.push(h('tbody', rows))
            rows = []
          }
          blocks.push(renderNode(child))
        }
        if (rows.length)
          blocks.push(h('tbody', rows))
        return h(tag, nativeAttrs(node), blocks)
      }

      const override = props.renderers && Object.hasOwn(props.renderers, node.tag) ? props.renderers[node.tag] : undefined
      return override
        ? override({
            node,
            url,
            renderChildren,
            defaultRender,
            openImage: () => {
              if (image)
                openImage(image)
            },
          })
        : defaultRender()
    }

    return () => {
      const document = props.document
      const nodes = document?.nodes ?? []
      const summary = renderSummary()
      const children = document
        ? props.sourceAnchors || props.stickyHeadings ? renderAnchored(nodes, renderNode, props.stickyHeadings, props.sourceAnchors) : nodes.map(renderNode)
        : [h('p', { class: 'html-preview-unavailable', role: 'status' }, '预览暂不可用')]
      return h('div', { ... attrs, class: ['html-document', attrs.class] }, [
        summary,
        ... children,
        gallery.value ? h(ArchiveGallery, { ... gallery.value, onClose: () => closeGallery() }) : null,
      ])
    }
  },
})
