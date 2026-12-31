import type { ArchiveDiagnostic, ArchiveDocument, FrontMatter } from './core.ts'
import { lintBlockSpacing } from './block-spacing-lint.ts'
import { lintCardSlots } from './card-slot.ts'
import { carouselFormatting } from './carousel-format.ts'
import { archiveHtmlParser, parseArchive, scanFrontMatter } from './core.ts'
import { parseDisplayReference, parseIdReference, referenceQueryIssue } from './id-references.ts'
import { editorSpacingDiagnostics } from './inline-spacing.ts'
import { archiveSuppressions, isArchiveWarningSuppressed } from './lint-suppressions.ts'
import { lintBareParagraphs } from './paragraph-lint.ts'
import { referenceOccurrences } from './reference-occurrences.ts'
import { lintResourceQueries } from './resource-query.ts'
import { sourceLines } from './source-indent.ts'
import { lintTagSyntax } from './tag-syntax-lint.ts'

const horizontalSpace = /^[\t ]*$/u

function lintFrontMatterLayout(source: string, frontMatter: FrontMatter, body: string): ArchiveDiagnostic[] {
  const { status, diagnostics, yamlFrom, yamlTo, headerTo, bodyFrom, literalRanges } = frontMatter
  if (status !== 'complete' || diagnostics.some(issue => issue.severity === 'error'))
    return []

  const warnings: ArchiveDiagnostic[] = []
  function warn(from: number, to: number, message: string, insert = '') {
    warnings.push({ from, to, message, fix: [{ from, to, insert }], code: 'W45', severity: 'warning', source: 'format' })
  }

  const { lines } = sourceLines(source.slice(yamlFrom, yamlTo))
  for (let index = 0; index + 1 < lines.length; index ++) {
    const line = lines[index]!
    const from = yamlFrom + line.from
    const to = yamlFrom + lines[index + 1]!.from
    if (horizontalSpace.test(source.slice(from, yamlFrom + line.to))
      && ! literalRanges.some(range => range.from < to && range.to > from)) {
      warn(from, to, 'Front Matter 内不能有空行')
    }
  }

  const gap = /^([\t ]*\r?\n)?(?:[\t ]*\r?\n)*/u.exec(body)!
  const end = gap[0].length
  if (! horizontalSpace.test(body.slice(end))) {
    if (! gap[1]) {
      warn(bodyFrom, bodyFrom, 'Front Matter 与正文之间须空一行', source.slice(headerTo, bodyFrom))
    }
    else if (end > gap[1].length) {
      warn(bodyFrom + gap[1].length, bodyFrom + end, 'Front Matter 与正文之间须空一行')
    }
  }

  return warnings
}

function lintFinalBlankLine(source: string, archive: ArchiveDocument): ArchiveDiagnostic | undefined {
  if (! archive.structureValid || ! archive.meta)
    return

  let end = source.length
  while (end > 0 && /[\t \r\n]/u.test(source[end - 1]!))
    end --
  const tail = source.slice(end)
  const lineEnding = /\r\n|\r|\n/gu
  const first = lineEnding.exec(tail)
  if (first) {
    // The editor displays the final row even without a terminator of its own.
    const second = lineEnding.exec(tail)
    if (! second)
      return
    return {
      from: end + second.index + second[0].length, to: source.length,
      severity: 'warning', source: 'format', code: 'W17',
      message: '文件末尾只能留一个空行',
      fix: [{ from: end + first.index + first[0].length, to: source.length, insert: '' }],
    }
  }

  const newline = /\r\n|\r|\n/u.exec(source)?.[0] ?? '\n'
  return {
    from: end,
    to: end,
    severity: 'warning',
    source: 'format',
    code: 'W46',
    message: '文件末尾须留一个空行',
    fix: [{ from: source.length, to: source.length, insert: newline }],
  }
}

/** Presentation lint belongs to the editor, including its pre-mount diagnostics. */
export function parseArchiveForEditor(source: string, options: Parameters<typeof parseArchive>[1] = {}) {
  const { bodyFrom } = scanFrontMatter(source)
  const body = source.slice(bodyFrom)
  const tree = body ? options.tree?.length === body.length ? options.tree : archiveHtmlParser.parse(body) : undefined
  const archive = parseArchive(source, { ... options, tree })
  const suppressions = archiveSuppressions(source, archive.frontMatter, tree)
  let presentation = archive.diagnostics
  if (tree && archive.structureValid) {
    const carousel = carouselFormatting(source, archive.nodes)
    const spacing = editorSpacingDiagnostics(source, archive).filter((issue) => {
      if (issue.code === 'W27')
        return ! carousel.itemStarts.has(issue.from)
      if (issue.code === 'W22' || issue.code === 'W23')
        return ! carousel.shellEdges.has(issue.from)
      return true
    })
    presentation = spacing.concat(
      lintTagSyntax(source, tree, bodyFrom),
      lintCardSlots(source, archive.nodes),
      lintBlockSpacing(source, archive, suppressions, carousel.blockGapStarts),
      lintBareParagraphs(source, archive),
      options.lintFormatting === false ? [] : carousel.diagnostics,
    )
  }
  const headerLayout = options.lintFormatting === false ? [] : lintFrontMatterLayout(source, archive.frontMatter, body)
  const finalBlankLine = options.lintFormatting === false ? undefined : lintFinalBlankLine(source, archive)
  // W17 already checks repeated blank lines throughout the source. The header
  // rule owns those same lines when they are part of the Front Matter layout.
  const coveredBlankLines = new Set(headerLayout.map(issue => issue.from))
  const removedFinalBlankLines = finalBlankLine?.code === 'W17' ? finalBlankLine.fix?.[0] : undefined
  const fixed: ArchiveDiagnostic[] = []
  if (options.kind === 'legal' && /legal(?:-id)?:\/\//iu.test(source)) {
    for (const { destination, value } of referenceOccurrences(source, archive)) {
      const ref = parseIdReference(destination) ?? parseDisplayReference(destination)
      if (ref?.scheme === 'legal' && ref.version !== undefined && ! referenceQueryIssue(destination)) {
        fixed.push({ ... value, code: 'W48', severity: 'warning', source: 'reference',
          message: `此链接固定指向协议第 ${ref.version} 版，请检查版号是否正确` })
      }
    }
  }
  const queries = lintResourceQueries(source, archive.nodes, options.kind)
  const ordered = [... presentation, ... fixed, ... queries, ... headerLayout, ... (finalBlankLine ? [finalBlankLine] : [])].sort((left, right) => left.from - right.from || left.to - right.to)
  const carouselGaps = ordered.filter(issue => issue.code === 'SW05' && ! isArchiveWarningSuppressed(suppressions, issue))
  let gapIndex = 0
  const diagnostics = ordered.filter((issue) => {
    if (issue.code === 'W17' && coveredBlankLines.has(issue.from))
      return false
    if (removedFinalBlankLines && issue !== finalBlankLine && (issue.code === 'W17' || issue.code === 'W18') && issue.from >= removedFinalBlankLines.from)
      return false
    if ((issue.code !== 'W17' && issue.code !== 'W29') || isArchiveWarningSuppressed(suppressions, issue))
      return true
    while (carouselGaps[gapIndex] && carouselGaps[gapIndex]!.to <= issue.from)
      gapIndex ++
    const gap = carouselGaps[gapIndex]
    return ! gap || issue.from < gap.from || issue.to > gap.to
  })
  return { ... archive, diagnostics, suppressions }
}
