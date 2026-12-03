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
    | { type: 'prose', parts: (string | Part<Node>)[] }
    | ({ type: 'card' | 'block' } & Part<Node>)

const cardTags = new Set([... archiveCardTags, 'carousel', 'good'])

/** Group prose and keep authored gaps only where they separate carousel items. */
export function layoutCarouselItems<Node extends CarouselNode<Node>>(nodes: readonly Node[], isBlock: (node: Node) => boolean): CarouselItem<Node>[] {
  const items: CarouselItem<Node>[] = []
  let prose: (string | Part<Node>)[] = []
  let pendingGap = false
  let proseGap = false

  function append(item: CarouselItem<Node>) {
    if (pendingGap && items.length)
      items.push({ type: 'gap' })
    pendingGap = false
    items.push(item)
  }

  function flush() {
    if (prose.length) {
      append({ type: 'prose', parts: prose })
      prose = []
    }
    pendingGap ||= proseGap
    proseGap = false
  }

  function push(node: Node, key: string) {
    if (node.type === 'text') {
      const value = node.text.trim()
      if (! value) {
        proseGap = true
        return
      }
      const leading = proseGap || /^\s/u.test(node.text)
      if (prose.length && leading)
        prose.push(' ')
      else if (leading)
        pendingGap = true
      prose.push(value)
      proseGap = /\s$/u.test(node.text)
      return
    }

    const card = node.type === 'redacted' || cardTags.has(node.tag)
    if (card || isBlock(node)) {
      flush()
      append({ type: card ? 'card' : 'block', node, key })
    }
    else {
      if (prose.length && proseGap)
        prose.push(' ')
      else if (proseGap)
        pendingGap = true
      proseGap = false
      prose.push({ node, key })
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
