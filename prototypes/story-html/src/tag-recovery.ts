import type { SyntaxNode, Tree } from '@lezer/common'

interface OpeningTag {
  node: SyntaxNode
  tag: string
}

/** Use authored pairs only to explain parser recovery. The original tree still drives rendering. */
export function collectTagRecovery(tree: Tree, body: string, isVoidTag: (tag: string) => boolean) {
  const stack: OpeningTag[] = []
  const activeTags = new Map<string, number>()
  const starts = new Map<number, OpeningTag>()
  const interrupted: { open: OpeningTag, closeFrom: number, parsedEnd: number }[] = []
  const voidClosings = new Map<number, string>()
  const strayClosings = new Set<number>()

  function clearPairs() {
    stack.length = 0
    activeTags.clear()
  }

  tree.iterate({
    enter({ name, node }) {
      const opening = name === 'OpenTag' || name === 'SelfClosingTag'
      if (! opening && name !== 'CloseTag' && name !== 'MismatchedCloseTag')
        return

      const tagName = node.getChild('TagName')
      const end = node.getChild('EndTag') ?? node.getChild('SelfClosingEndTag')
      if (! tagName || end?.to !== node.to) {
        clearPairs()
        return false
      }
      const tag = body.slice(tagName.from, tagName.to).toLowerCase()

      if (opening) {
        const open = { node, tag }
        starts.set(node.from, open)
        if (name === 'OpenTag') {
          stack.push(open)
          activeTags.set(tag, (activeTags.get(tag) ?? 0) + 1)
        }
      }
      else if (name === 'MismatchedCloseTag' && isVoidTag(tag)) {
        voidClosings.set(node.from, tag)
        strayClosings.add(node.from)
      }
      else if (name === 'MismatchedCloseTag' && ! activeTags.has(tag)) {
        // Keep matching the enclosing tags after a genuinely extra closer.
        strayClosings.add(node.from)
      }
      else {
        const open = stack.at(- 1)
        if (open?.tag !== tag) {
          // A crossing or missing tag makes the remaining source pairs ambiguous.
          clearPairs()
        }
        else {
          stack.pop()
          const count = activeTags.get(tag)!
          if (count === 1)
            activeTags.delete(tag)
          else
            activeTags.set(tag, count - 1)
          const element = open.node.parent
          if (element && element.to < node.from) {
            // A displaced close can be taken by an enclosing element of the same name.
            const parsedEnd = element.getChild('CloseTag')?.from ?? element.to
            interrupted.push({ open, closeFrom: node.from, parsedEnd })
          }
        }
      }
      return false
    },
  })

  const openings = new Map<number, OpeningTag | null>() // Null means another diagnostic covers this opener.
  const closings = new Set<number>()
  const explained = new Set<number>()
  // Authored close tags arrive in source order. A stray close from one
  // repaired pair can cause enclosing elements (e.g. a table row) to end too.
  for (const { open, closeFrom, parsedEnd } of interrupted) {
    const trigger = starts.get(parsedEnd)
    if (! trigger && ! closings.has(parsedEnd) && ! strayClosings.has(parsedEnd))
      continue
    openings.set(open.node.from, explained.has(parsedEnd) || ! trigger ? null : trigger)
    closings.add(closeFrom)
    explained.add(parsedEnd)
  }

  return { openings, closings, voidClosings }
}
