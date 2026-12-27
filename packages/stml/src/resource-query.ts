import type { ArchiveDiagnostic, ArchiveKind, ArchiveNode } from './core.ts'
import { archiveTags, isLegalTag } from './core.ts'

export const resourceQuery = /@[^@\s<>"]*/u
export const opaqueElements = new Set(['code', 'pre', 'script', 'style', 'textarea'])

/** Lists and tables can contain cards in their items and cells, but not directly. */
export function resourceSlotScope(tag: string, kind: ArchiveKind) {
  if (opaqueElements.has(tag) || ! Object.hasOwn(archiveTags, tag) || (kind === 'legal' && ! isLegalTag(tag)))
    return
  return archiveTags[tag]!.children ? 'nested' : 'direct'
}

// Skip URL text in the same pass, including query strings containing @.
const tokens = new RegExp(String.raw`(?:https?://|mailto:)[^\s<>"]*|${resourceQuery.source}`, 'giu')

export function lintResourceQueries(source: string, nodes: readonly ArchiveNode[], kind: ArchiveKind = 'story') {
  const issues: ArchiveDiagnostic[] = []
  if (! source.includes('@'))
    return issues
  function visit(children: readonly ArchiveNode[], direct: boolean) {
    for (const node of children) {
      if (node.type === 'element') {
        const scope = resourceSlotScope(node.tag, kind)
        if (scope)
          visit(node.children, scope === 'direct')
      }
      else if (direct && node.text.includes('@')) {
        // Use source offsets so entities neither create a trigger nor shift the range.
        for (const match of source.slice(node.from, node.to).matchAll(tokens)) {
          if (! /^@(?:att|story|legal):\/\//iu.test(match[0]))
            continue
          const from = node.from + match.index
          issues.push({ from, to: from + match[0].length, code: 'W49', severity: 'warning', source: 'reference',
            message: '这处 @ 引用尚未完成，请选择目标或删除查询文字' })
        }
      }
    }
  }
  visit(nodes, true)
  return issues
}
