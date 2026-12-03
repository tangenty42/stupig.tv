import type { ArchiveDiagnostic, ArchiveElement, ArchiveNode, ArchiveSourceEdit } from './core.ts'
import { archiveCardTags, htmlWhitespaceOnly } from './core.ts'
import { literalTags } from './source-format.ts'

export function compactCardSlot(source: string, element: Pick<ArchiveElement, 'tag' | 'openTo' | 'closeFrom' | 'closeTo'>): ArchiveSourceEdit | undefined {
  const { tag, openTo, closeFrom, closeTo } = element
  if (! archiveCardTags.has(tag) || closeFrom === undefined || closeTo === undefined
    || closeFrom < openTo || closeTo <= closeFrom || source[openTo - 1] !== '>'
    || ! htmlWhitespaceOnly.test(source.slice(openTo, closeFrom))) {
    return undefined
  }
  let from = openTo - 1
  while (from > 0 && htmlWhitespaceOnly.test(source[from - 1]!))
    from --
  return { from, to: closeTo, insert: ' />' }
}

export function lintCardSlots(source: string, nodes: readonly ArchiveNode[]) {
  const diagnostics: (ArchiveDiagnostic & { compactCardSlot: true })[] = []

  function walk(children: readonly ArchiveNode[]) {
    for (const node of children) {
      if (node.type !== 'element' || literalTags.has(node.tag))
        continue
      const fix = compactCardSlot(source, node)
      if (fix) {
        diagnostics.push({
          from: node.openFrom,
          to: node.openTo,
          source: 'format',
          severity: 'warning',
          code: 'W32',
          message: `<${node.tag}> 的插槽为空，请使用自闭合写法`,
          fix: [fix],
          compactCardSlot: true,
        })
      }
      walk(node.children)
    }
  }

  walk(nodes)
  return diagnostics
}
