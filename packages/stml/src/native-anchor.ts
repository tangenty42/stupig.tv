import type { VNodeChild } from 'vue'
import { h } from 'vue'

type AnchorChild = { type: 'text' | 'redacted' } | {
  type: 'element'
  tag: string
  children: readonly AnchorChild[]
  resource?: { status: string }
}

function containsAnchor(node: AnchorChild): boolean {
  return node.type === 'element' && node.resource?.status !== 'denied'
    && (node.tag === 'a' || node.tag === 'link-card' || node.tag === 'file-card' || node.tag === 'content-card'
      || node.children.some(containsAnchor))
}

/** Close the native anchor before a child containing another link, including during SSR. */
export function renderNativeAnchor<T extends AnchorChild>(attrs: Record<string, unknown>, children: readonly T[], render: (node: T, index: number) => VNodeChild) {
  const nested = children.findIndex(containsAnchor)
  const content = children.map(render)
  if (nested < 0)
    return h('a', attrs, content)
  return [h('a', attrs, content.slice(0, nested)), ... content.slice(nested)]
}
