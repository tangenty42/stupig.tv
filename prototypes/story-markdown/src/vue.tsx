import type { FunctionalComponent, VNodeChild } from 'vue'
import type { MarkdownDocument, MarkdownNode } from './core.ts'
import { h } from 'vue'

export { attachMarkdownStickyHeadings } from './sticky-headings.ts'

export type DestinationKind = 'link' | 'image'
export type DestinationResolver = (destination: string, kind: DestinationKind) => string | null

export interface MarkdownLinkActivation {
  node: MarkdownNode
  url: string | null
  event: MouseEvent | KeyboardEvent
}

export interface MarkdownImageActivation {
  node: MarkdownNode
  url: string
  alt: string
  event: MouseEvent
}

export interface MarkdownRenderContext {
  node: MarkdownNode
  url: string | null
  masked: boolean
  renderChildren: () => VNodeChild[]
  renderTitle: () => VNodeChild
  renderMedia: (alt?: string) => VNodeChild
  defaultRender: () => VNodeChild
}

export type MarkdownRenderers = Partial<Record<MarkdownNode['kind'], (context: MarkdownRenderContext) => VNodeChild>>

export interface MarkdownViewProps {
  document: MarkdownDocument
  renderers?: MarkdownRenderers
  resolveDestination?: DestinationResolver
  showPrivate?: boolean
  sourceAnchors?: boolean
  stickyHeadings?: boolean
  onOpenLink?: (activation: MarkdownLinkActivation) => void
  onOpenImage?: (activation: MarkdownImageActivation) => void
}

const flowKinds = new Set<MarkdownNode['kind']>(['paragraph', 'heading', 'codeBlock', 'blockquote', 'list', 'listItem', 'thematicBreak', 'alert', 'table'])
const flowTags = new Set(['div', 'section', 'center', 'ul', 'ol', 'li', 'hr', 'details', 'summary', 'blockquote', 'p'])
const phrasingTags = new Set(['span', 'strong', 'em', 'b', 'i', 's', 'del', 'br', 'mark', 'code', 'kbd', 'samp', 'u', 'small', 'sub', 'sup', 'abbr'])
const voidTags = new Set(['br', 'hr'])
const alertLabels: Record<string, string> = { note: '提示', tip: 'TIP', important: '重要提示', warning: '警告', caution: '注意' }

function destinationUrl(source: string, kind: DestinationKind, resolve?: DestinationResolver) {
  const candidate = (resolve ? resolve(source, kind) : source)?.trim()
  if (! candidate || /^[\\/]{2}/u.test(candidate))
    return null
  if (kind === 'image' && /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[a-z\d+/]+=*$/iu.test(candidate))
    return candidate
  try {
    const { protocol } = new URL(candidate, 'https://markdown-prototype.invalid/')
    if (protocol === 'https:' || protocol === 'http:' || (kind === 'link' && (protocol === 'mailto:' || protocol === 'tel:')))
      return candidate
  }
  catch {
    return null
  }
  return null
}

function videoUrl(source: string) {
  if (! source.startsWith('iframe://'))
    return null
  try {
    const url = new URL(`https://${source.slice('iframe://'.length)}`)
    if (url.host === 'player.bilibili.com' && url.pathname === '/player.html' && ! url.username && ! url.password)
      return url.href
  }
  catch {
    return null
  }
  return null
}

function containsFlow(node: MarkdownNode): boolean {
  return flowKinds.has(node.kind) || (node.kind === 'html' && flowTags.has(node.tag ?? ''))
    || (node.children?.some(containsFlow) ?? false)
}

function containsAction(node: MarkdownNode, previewImages: boolean): boolean {
  const actionable = (child: MarkdownNode) => containsAction(child, previewImages)
  return node.kind === 'link' || (node.kind === 'image' && (previewImages || node.destination?.value.startsWith('iframe://') === true))
    || (node.kind === 'html' && (node.tag === 'summary' || node.tag === 'details'))
    || node.children?.some(actionable) === true || node.titleNodes?.some(actionable) === true
}

function plainText(nodes: readonly MarkdownNode[]): string {
  return nodes.map(node => node.text ?? plainText(node.children ?? [])).join('')
}

function rangeAttrs(node: MarkdownNode) {
  return { 'data-from': node.from, 'data-to': node.to }
}

function maskPrivateNodes(nodes: readonly MarkdownNode[]): MarkdownNode[] {
  return nodes.map((node) => {
    if (node.kind === 'good')
      return { kind: 'good', from: node.from, to: node.to }
    if (! node.children && ! node.titleNodes)
      return node
    return {
      ... node,
      children: node.children && maskPrivateNodes(node.children),
      titleNodes: node.titleNodes && maskPrivateNodes(node.titleNodes),
    }
  })
}

function publicNodes(document: MarkdownDocument): MarkdownNode[] {
  if (document.unparsedPrivateBoundary)
    return [{ kind: 'good', from: 0, to: document.source.length }]
  return maskPrivateNodes(document.nodes)
}

function renderAnchoredBlocks(nodes: readonly MarkdownNode[], renderNodes: (nodes: readonly MarkdownNode[]) => VNodeChild[], sticky: boolean) {
  const output: VNodeChild[] = []
  const sections: { level: number, children: VNodeChild[] }[] = []
  const target = () => sections.at(- 1)?.children ?? output
  function closeSection() {
    const { level, children } = sections.pop()!
    target().push(h('section', { 'class': 'md-heading-section', 'data-md-level': level }, children))
  }
  for (const node of nodes) {
    const heading = sticky && node.kind === 'heading'
    const anchor = h('div', {
      ... rangeAttrs(node),
      'data-md-anchor': '',
      'class': heading ? 'md-section-heading' : undefined,
    }, renderNodes([node]))
    if (heading) {
      const level = Math.min(6, Math.max(1, node.level ?? 1))
      while (sections.length && sections.at(- 1)!.level >= level)
        closeSection()
      sections.push({ level, children: [anchor] })
    }
    else {
      target().push(anchor)
    }
  }
  while (sections.length)
    closeSection()
  return output
}

function createRenderer(options: MarkdownViewProps) {
  const previewImages = Boolean(options.onOpenImage)

  function renderNodes(nodes: readonly MarkdownNode[]): VNodeChild[] {
    return nodes.map(renderNode)
  }

  function renderTitle(node: MarkdownNode): VNodeChild {
    if (node.titleNodes?.length)
      return renderNodes(node.titleNodes)
    return alertLabels[node.alertType ?? ''] ?? node.alertType?.toUpperCase()
  }

  function renderCarousel(children: readonly MarkdownNode[]): VNodeChild[] {
    const items: VNodeChild[] = []
    let pendingGap = false
    const append = (child: VNodeChild) => {
      if (pendingGap && items.length)
        items.push(<span class="md-carousel-gap" aria-hidden="true" />)
      items.push(child)
      pendingGap = false
    }
    for (const child of children) {
      if (child.kind === 'lineBreak') {
        pendingGap = true
        continue
      }
      if (child.kind !== 'text') {
        append(renderNode(child))
        continue
      }
      const text = child.text ?? ''
      const content = text.replace(/^[\t\r\n ]+|[\t\r\n ]+$/gu, '')
      pendingGap ||= /^[\t\r\n ]/u.test(text)
      if (content)
        append(<span>{renderNode({ ... child, text: content })}</span>)
      pendingGap ||= /[\t\r\n ]$/u.test(text)
    }
    return items
  }

  function renderNode(node: MarkdownNode): VNodeChild {
    const masked = node.kind === 'good' && ! options.showPrivate
    const children = node.children ?? []
    const destination = node.destination?.value ?? ''
    const embed = node.kind === 'image' && destination.startsWith('iframe://')
    const url = node.kind === 'link' || node.kind === 'image'
      ? embed ? videoUrl(destination) : destinationUrl(destination, node.kind, options.resolveDestination)
      : null
    const renderChildren = () => renderNodes(children)
    const renderMedia = (alt?: string) => node.kind === 'image' ? renderImageMedia(node, url, embed, alt ?? plainText(children)) : null
    const defaultRender = () => renderDefault(node, children, url, masked, renderMedia)
    const override = options.renderers?.[node.kind]
    return override ? override({ node, url, masked, renderChildren, renderTitle: () => renderTitle(node), renderMedia, defaultRender }) : defaultRender()
  }

  function renderLink(node: MarkdownNode, url: string | null, attrs: Record<string, unknown>, label: VNodeChild): VNodeChild {
    const open = options.onOpenLink
    if (! url && ! open)
      return h('span', attrs, [label])
    const notify = (event: MouseEvent | KeyboardEvent) => open?.({ node, url, event })
    return h('a', {
      ... attrs,
      href: url ?? undefined,
      role: url ? undefined : 'link',
      tabindex: url ? undefined : 0,
      onClick: open ? notify : undefined,
      onAuxclick: open
        ? (event: MouseEvent) => {
            if (event.button === 1)
              notify(event)
          }
        : undefined,
      onKeydown: ! url
        ? (event: KeyboardEvent) => {
            if (event.key === 'Enter' && ! event.repeat)
              notify(event)
          }
        : undefined,
    }, [label])
  }

  function renderImageMedia(node: MarkdownNode, url: string | null, embed: boolean, alt: string): VNodeChild {
    if (! url)
      return <span class="md-image-unavailable">{node.destination?.value || '图片地址不可用'}</span>
    if (embed)
      return <iframe loading="lazy" title={alt || '嵌入视频'} src={url} allowfullscreen={true} />
    const image = <img loading="lazy" alt={alt} src={url} />
    const open = options.onOpenImage
    if (! open)
      return image
    return (
      <button
        {...rangeAttrs(node)}
        type="button"
        class="md-image-trigger"
        aria-label={alt ? `打开图片预览：${alt}` : '打开图片预览'}
        onClick={(event: MouseEvent) => open({ node, url, alt, event })}
      >
        {image}
      </button>
    )
  }

  function renderDefault(node: MarkdownNode, children: readonly MarkdownNode[], url: string | null, masked: boolean, renderMedia: () => VNodeChild): VNodeChild {
    const attrs = rangeAttrs(node)
    switch (node.kind) {
      case 'text':
        return node.text ?? ''
      case 'paragraph':
        return h(children.some(containsFlow) ? 'div' : 'p', { ... attrs, class: 'md-paragraph' }, renderNodes(children))
      case 'heading':
        return h(`h${Math.min(6, Math.max(1, node.level ?? 1))}`, attrs, renderNodes(children))
      case 'emphasis':
      case 'strong':
      case 'strike':
        return h(node.kind === 'emphasis' ? 'em' : node.kind === 'strike' ? 's' : 'strong', attrs, renderNodes(children))
      case 'inlineCode':
        return <code {...attrs}>{node.text ?? ''}</code>
      case 'codeBlock':
        return <pre {...attrs} class="md-code"><code data-language={node.language}>{node.text ?? ''}</code></pre>
      case 'lineBreak':
        return <br />
      case 'blockquote':
        return <blockquote {...attrs}>{renderNodes(children)}</blockquote>
      case 'list':
        return h(node.ordered ? 'ol' : 'ul', { ... attrs, start: node.ordered ? node.start : undefined }, renderNodes(children))
      case 'listItem':
        return <li {...attrs}>{renderNodes(children)}</li>
      case 'thematicBreak':
        return <hr {...attrs} />
      case 'link': {
        if (children.some(child => containsAction(child, previewImages))) {
          const action = url || options.onOpenLink
            ? renderLink(node, url, { 'class': ['md-link-action', ! url && 'md-link-invalid'], 'aria-label': '打开外层链接' }, '打开外层 ↗')
            : null
          return h(children.some(containsFlow) ? 'div' : 'span', { ... attrs, class: 'md-link-card' }, [... renderNodes(children), action])
        }
        const destination = node.destination?.value ?? ''
        const resource = children.length ? null : /^(att|content):\/\/(.+)$/u.exec(destination)
        const label = resource
          ? [<small class="md-resource-type">{resource[1] === 'att' ? '附件' : '档案'}</small>, <span>{resource[2]}</span>]
          : children.length ? renderNodes(children) : destination || '链接'
        const classes = ['md-link', ! url && 'md-link-invalid', resource && 'md-resource-card']
        return renderLink(node, url, { ... attrs, class: classes }, label)
      }
      case 'image': {
        const blockCaption = children.some(containsFlow)
        const caption = children.length
          ? h(blockCaption ? 'figcaption' : 'span', { class: 'md-image-caption' }, renderNodes(children))
          : null
        return h(blockCaption ? 'figure' : 'span', { ... attrs, class: 'md-image' }, [renderMedia(), caption])
      }
      case 'html': {
        const tag = node.tag?.toLowerCase() ?? ''
        if (! phrasingTags.has(tag) && ! flowTags.has(tag))
          return renderNodes(children)
        if (voidTags.has(tag))
          return h(tag, attrs)
        const renderedTag = tag === 'p' && children.some(containsFlow) ? 'div' : tag
        return h(renderedTag, attrs, renderNodes(children))
      }
      case 'good': {
        const label = masked ? '你无权查看此处的机密内容' : '机密内容'
        const block = children.some(containsFlow)
        const props = { ... attrs, class: ['md-good', masked && 'md-good-placeholder'] }
        return h(block ? 'aside' : 'span', props, [<small class="md-good-label">{label}</small>, ... renderNodes(children)])
      }
      case 'carousel':
        return h(children.some(containsFlow) ? 'div' : 'span', { ... attrs, 'class': 'md-carousel', 'role': 'group', 'aria-label': '轮播' }, renderCarousel(children))
      case 'alert':
        return (
          <aside {...attrs} class="md-alert" data-alert={node.alertType}>
            <strong>{renderTitle(node)}</strong>
            {renderNodes(children)}
          </aside>
        )
      case 'table': {
        const body = children.filter(child => child.kind === 'tableRow')
        const groups = children.filter(child => child.kind !== 'tableRow')
        return (
          <table {...attrs}>
            {renderNodes(groups)}
            {body.length ? <tbody>{renderNodes(body)}</tbody> : null}
          </table>
        )
      }
      case 'tableHead':
        return <thead {...attrs}>{renderNodes(children)}</thead>
      case 'tableRow':
        return <tr {...attrs}>{renderNodes(children)}</tr>
      case 'tableCell':
        return h(node.header ? 'th' : 'td', attrs, renderNodes(children))
      case 'custom':
        return children.length ? renderNodes(children) : node.text ?? ''
    }
  }

  return renderNodes
}

export const MarkdownView: FunctionalComponent<MarkdownViewProps> = (props, { attrs }) => {
  const nodes = props.showPrivate ? props.document.nodes : publicNodes(props.document)
  const renderNodes = createRenderer(props)
  const children = props.sourceAnchors || props.stickyHeadings ? renderAnchoredBlocks(nodes, renderNodes, Boolean(props.stickyHeadings)) : renderNodes(nodes)
  return <div {...attrs} class={['md-document', attrs.class]}>{children}</div>
}

MarkdownView.props = ['document', 'renderers', 'resolveDestination', 'showPrivate', 'sourceAnchors', 'stickyHeadings', 'onOpenLink', 'onOpenImage']
MarkdownView.inheritAttrs = false
