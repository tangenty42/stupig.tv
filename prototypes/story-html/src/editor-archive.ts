import { lintBlockSpacing } from './block-spacing-lint.ts'
import { lintCardSlots } from './card-slot.ts'
import { archiveHtmlParser, parseArchive, scanFrontMatter } from './core.ts'
import { editorSpacingDiagnostics } from './inline-spacing.ts'
import { archiveSuppressions } from './lint-suppressions.ts'
import { lintBareParagraphs } from './paragraph-lint.ts'
import { lintTagSyntax } from './tag-syntax-lint.ts'

/** Presentation lint belongs to the editor, including its pre-mount diagnostics. */
export function parseArchiveForEditor(source: string, options: Parameters<typeof parseArchive>[1] = {}) {
  const { bodyFrom } = scanFrontMatter(source)
  const body = source.slice(bodyFrom)
  const tree = body ? options.tree?.length === body.length ? options.tree : archiveHtmlParser.parse(body) : undefined
  const archive = parseArchive(source, { ... options, tree })
  const suppressions = archiveSuppressions(source, archive.frontMatter, tree)
  if (! tree || ! archive.structureValid)
    return { ... archive, suppressions }

  const diagnostics = editorSpacingDiagnostics(source, archive).concat(
    lintTagSyntax(source, tree, bodyFrom),
    lintCardSlots(source, archive.nodes),
    lintBlockSpacing(source, archive),
    lintBareParagraphs(source, archive),
  ).sort((left, right) => left.from - right.from || left.to - right.to)
  return { ... archive, diagnostics, suppressions }
}
