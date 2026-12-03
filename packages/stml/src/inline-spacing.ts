import type { ArchiveDocument, ArchiveNode } from './core.ts'
import type { ArchiveDiagnosticCode } from './lint-codes.ts'
import { cardTags, lintCardSpacing } from './card-spacing.ts'
import { archiveTags } from './core.ts'
import { lintProseSpacing } from './prose-spacing.ts'
import { literalTags } from './source-format.ts'

const exemptTags = new Set(['br', 'wbr', 'source', 'span', 'sub', 'sup'])
const opaqueInlineTags = new Set(['code', 'q', 'ruby'])
const spacingCodes = new Set<ArchiveDiagnosticCode>(['W27', 'W28', 'W29'])

function checkedInline(tag: string) {
  return archiveTags[tag]?.block === false && ! exemptTags.has(tag) && ! cardTags.has(tag)
}

function spacingNodes(nodes: readonly ArchiveNode[], keepScriptsAttached: boolean): ArchiveNode[] {
  return nodes.map((node) => {
    if (node.type === 'text')
      return node

    // Subscripts, superscripts and ruby annotations can touch their base.
    let tag = node.tag
    if (tag === 'rt' || tag === 'rp' || (keepScriptsAttached && (tag === 'sub' || tag === 'sup')))
      tag = 'br'
    else if (opaqueInlineTags.has(tag))
      tag = 'a'
    const children = literalTags.has(node.tag) ? [] : spacingNodes(node.children, keepScriptsAttached)
    return { ... node, tag, children }
  })
}

export function editorSpacingDiagnostics(source: string, archive: ArchiveDocument) {
  // Keep the spacing passes used by the frozen migration intact. Recalculate
  // both sets of diagnostics with the editor's inline-tag classifications.
  const diagnostics = archive.diagnostics.filter(({ source, code }) => source !== 'format' || code === undefined || ! spacingCodes.has(code))
  // Attachment suppresses missing-gap checks. Authored whitespace still goes through prose lint.
  const gapNodes = spacingNodes(archive.nodes, true)
  const proseNodes = spacingNodes(archive.nodes, false)
  return diagnostics.concat(
    lintCardSpacing(gapNodes, archiveTags, checkedInline).map(issue => ({ ... issue, message: issue.message.replace(/^卡片/u, '行内元素') })),
    lintProseSpacing(source, proseNodes, archiveTags, diagnostics),
  )
}
