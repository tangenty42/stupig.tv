import { archiveCardTags } from './core.ts'

type CarouselNode<Node>
  = | { type: 'text', text: string }
    | { type: 'element', tag: string, children: readonly Node[] }
    | { type: 'redacted' }

interface Part<Node> {
  node: Node
  key: string
}

type CarouselItem<Node>
  = | { type: 'gap' }
    | { type: 'prose', parts: (string | Part<Node>)[], first: Node, last: Node }
    | ({ type: 'card' | 'block' } & Part<Node>)

const cardTags = new Set([... archiveCardTags, 'carousel', 'good'])

/** Group prose and keep authored gaps only where they separate carousel items. */
export function layoutCarouselItems<Node extends CarouselNode<Node>>(nodes: readonly Node[], isBlock: (node: Node) => boolean): CarouselItem<Node>[] {
  const items: CarouselItem<Node>[] = []
  let prose: Extract<CarouselItem<Node>, { type: 'prose' }> | undefined
  let pendingGap = false
  let proseGap = false

  function append(item: CarouselItem<Node>) {
    if (pendingGap && items.length)
      items.push({ type: 'gap' })
    pendingGap = false
    items.push(item)
  }

  function flush() {
    if (prose) {
      append(prose)
      prose = undefined
    }
    pendingGap ||= proseGap
    proseGap = false
  }

  function appendProse(node: Node, part: string | Part<Node>) {
    const item = prose ??= { type: 'prose', parts: [], first: node, last: node }
    item.parts.push(part)
    item.last = node
  }

  function push(node: Node, key: string) {
    if (node.type === 'text') {
      const value = node.text.trim()
      if (! value) {
        proseGap = true
        return
      }
      const leading = proseGap || /^\s/u.test(node.text)
      if (prose && leading)
        prose.parts.push(' ')
      else if (leading)
        pendingGap = true
      appendProse(node, value)
      proseGap = /\s$/u.test(node.text)
      return
    }

    const card = node.type === 'redacted' || cardTags.has(node.tag)
    if (card || isBlock(node)) {
      flush()
      append({ type: card ? 'card' : 'block', node, key })
    }
    else {
      if (prose && proseGap)
        prose.parts.push(' ')
      else if (proseGap)
        pendingGap = true
      proseGap = false
      appendProse(node, { node, key })
    }
  }

  for (const [index, node] of nodes.entries()) {
    const key = String(index)
    if (node.type === 'element' && node.tag === 'p') {
      flush()
      pendingGap = items.length > 0
      node.children.forEach((part, offset) => push(part, `${key}.${offset}`))
      flush()
      pendingGap = true
    }
    else {
      push(node, key)
    }
  }
  flush()
  return items
}
