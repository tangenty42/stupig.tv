import type { BlockSpacingContext } from './block-spacing-lint.ts'
import type { ArchiveDocument, ArchiveNode, ArchiveSourceEdit } from './core.ts'
import { isBlockSpacingDiagnostic } from './block-spacing-lint.ts'
import { isCarouselFormattingDiagnostic } from './carousel-format.ts'
import { archiveTags, parseArchive } from './core.ts'
import { parseArchiveForEditor } from './editor-archive.ts'
import { formatLayoutKey } from './format-layout.ts'
import { archiveSuppressions, isArchiveWarningSuppressed } from './lint-suppressions.ts'
import { literalTags } from './source-format.ts'

interface ArchiveFormatPlan {
  source: string
  rounds: readonly (readonly ArchiveSourceEdit[])[]
  fixes: number
  valid: boolean
}

type FormatOptions = Pick<NonNullable<Parameters<typeof parseArchiveForEditor>[1]>, 'kind' | 'checkReference'>

const layoutWhitespace = /^[ \t\f\r\n]*$/u
const horizontalPadding = /^[ \t]+$/u
const trialHeader = '---\ntitle: Format\n---\n'

function canSave(archive: ArchiveDocument) {
  return archive.structureValid && !! archive.meta && ! archive.diagnostics.some(issue => issue.severity === 'error')
}

function contentKey(archive: ArchiveDocument, source: string, nodes = archive.nodes) {
  function shape(nodes: readonly ArchiveNode[], literal = false): unknown[] {
    return nodes.flatMap((node): unknown[] => {
      if (node.type === 'text') {
        const text = literal ? node.text : node.text.replace(/[ \t\f\r\n]/gu, '')
        return text ? [{ text }] : []
      }
      const attributes = node.attributes.map(({ name, valueFrom, valueTo }) => [name, valueFrom === undefined ? null : source.slice(valueFrom, valueTo)])
      return [[node.tag, attributes, shape(node.children, literal || literalTags.has(node.tag))]]
    })
  }
  return JSON.stringify([
    archive.meta,
    archive.frontMatter.fields.map(({ name, value }) => [name, value]),
    shape(nodes),
  ])
}

function overlaps(previous: ArchiveSourceEdit, next: ArchiveSourceEdit) {
  return next.from < previous.to || next.from === previous.from
}

function tagPaddingRanges(source: string, nodes: readonly ArchiveNode[]) {
  const ranges = new Set<string>()

  function visit(children: readonly ArchiveNode[]) {
    for (const node of children) {
      if (node.type !== 'element' || literalTags.has(node.tag))
        continue
      if (node.closeFrom !== undefined) {
        const { openTo, closeFrom } = node
        let head = openTo
        let tail = closeFrom
        while (head < closeFrom && horizontalPadding.test(source[head]!))
          head ++
        while (tail > head && horizontalPadding.test(source[tail - 1]!))
          tail --
        if (openTo < head)
          ranges.add(`${openTo}:${head}`)
        if (tail < closeFrom)
          ranges.add(`${tail}:${closeFrom}`)
      }
      visit(node.children)
    }
  }

  visit(nodes)
  return ranges
}

function collectFixes(source: string, archive: ArchiveDocument) {
  const padding: ArchiveSourceEdit[][] = []
  const blockSpacing: ArchiveSourceEdit[][] = []
  const carouselSpacing = new Map<number, ArchiveSourceEdit[]>()
  const gapContexts = new Map<ArchiveSourceEdit[], BlockSpacingContext>()
  const other: ArchiveSourceEdit[][] = []
  let paddingRanges: Set<string> | undefined

  for (const issue of archive.diagnostics) {
    if ((issue.source !== 'format' && issue.source !== 'front-matter') || issue.severity !== 'warning')
      continue
    if (isArchiveWarningSuppressed(archive.suppressions, issue))
      continue
    const carousel = isCarouselFormattingDiagnostic(issue) ? issue : undefined
    if (! carousel && issue.source === 'format' && horizontalPadding.test(source.slice(issue.from, issue.to))) {
      paddingRanges ??= tagPaddingRanges(source, archive.nodes)
      if (paddingRanges.has(`${issue.from}:${issue.to}`)) {
        padding.push([{ from: issue.from, to: issue.to, insert: '' }])
        continue
      }
    }
    if (! issue.fix?.length)
      continue
    // The first SW02 carries the fix for every list item. YAML requires a common indentation.
    if (issue.code === 'SW02' && issue.fix.some(({ from }) => archive.suppressions?.(from)?.has('SW02')))
      continue
    const compactSlot = 'compactCardSlot' in issue && issue.compactCardSlot === true
    const edits = issue.fix.toSorted((a, b) => a.from - b.from || a.to - b.to)
    if (edits.some((edit, index) => edit.from < 0 || edit.to < edit.from || edit.to > source.length
      || (! compactSlot && (! layoutWhitespace.test(edit.insert) || ! layoutWhitespace.test(source.slice(edit.from, edit.to))))
      || (index > 0 && overlaps(edits[index - 1]!, edit)))) {
      continue
    }
    const changed = edits.filter(edit => source.slice(edit.from, edit.to) !== edit.insert)
    if (! changed.length)
      continue
    if (carousel) {
      // Try the shell and its item gaps together. Moving only one end can
      // leave a carousel half formatted when the public placeholder changes.
      const group = carouselSpacing.get(carousel.carouselFrom) ?? []
      group.push(... changed)
      carouselSpacing.set(carousel.carouselFrom, group)
      continue
    }
    // Tag and block spacing edits require equal presentation. Prose fixes may
    // adjust word separators. W30 checks paragraph wrapping separately.
    const preserveLayout = 'preserveLayout' in issue && issue.preserveLayout === true
    const group = preserveLayout ? blockSpacing : other
    group.push(changed)
    if (isBlockSpacingDiagnostic(issue))
      gapContexts.set(changed, issue.spacingContext)
  }
  blockSpacing.push(... carouselSpacing.values())
  return { padding, blockSpacing, gapContexts, other }
}

function nonOverlapping(candidates: ArchiveSourceEdit[][], allowInterleaved = false) {
  candidates.sort((a, b) => a[0]!.from - b[0]!.from)
  const selected: ArchiveSourceEdit[][] = []
  let active: ArchiveSourceEdit[][] = []
  for (const edits of candidates) {
    // Multi-edit groups can enclose another group's edits without touching them.
    active = active.filter(group => overlaps(group.at(- 1)!, edits[0]!))
    const conflict = active.length && (! allowInterleaved || active.some(group => group.some(previous => edits.some(next => previous.from <= next.from
      ? overlaps(previous, next)
      : overlaps(next, previous)))))
    if (! conflict) {
      active.push(edits)
      selected.push(edits)
    }
  }
  return selected
}

function applyEdits(source: string, edits: readonly ArchiveSourceEdit[]) {
  const parts: string[] = []
  let from = 0
  for (const edit of edits) {
    parts.push(source.slice(from, edit.from), edit.insert)
    from = edit.to
  }
  parts.push(source.slice(from))
  return parts.join('')
}

function keepsSuppressions(archive: ArchiveDocument, next: ArchiveDocument, edits: readonly ArchiveSourceEdit[]) {
  let index = 0
  let shift = 0
  for (const issue of archive.diagnostics) {
    if (! isArchiveWarningSuppressed(archive.suppressions, issue))
      continue
    // Locate the original diagnostic after this batch, including any lines added above it.
    let edit = edits[index]
    while (edit && edit.to <= issue.from) {
      shift += edit.insert.length - (edit.to - edit.from)
      edit = edits[++ index]
    }
    const position = Math.min(issue.from, edit?.from ?? issue.from) + shift
    if (! next.suppressions?.(position)?.has(issue.code!))
      return false
  }
  return true
}

function paragraphContents(nodes: readonly ArchiveNode[], added = new Map<number, number>()): readonly ArchiveNode[] {
  const result: ArchiveNode[] = []
  function append(node: ArchiveNode) {
    const last = result.at(- 1)
    if (node.type === 'text') {
      if (last?.type === 'text')
        result[result.length - 1] = { ... last, to: node.to, text: last.text + node.text }
      else
        result.push(node)
    }
    else if (node.tag === 'p' && node.attributes.length === 0 && added.get(node.openFrom) === node.to) {
      added.delete(node.openFrom)
      node.children.forEach(append)
    }
    else {
      result.push({ ... node, children: paragraphContents(node.children, added) })
    }
  }
  nodes.forEach(append)
  return result
}

function wrapBareParagraphs(source: string, archive: ArchiveDocument, options: FormatOptions) {
  const candidates = nonOverlapping(archive.diagnostics.flatMap((issue) => {
    if (isArchiveWarningSuppressed(archive.suppressions, issue))
      return []
    if (! ('wrapParagraph' in issue) || issue.wrapParagraph !== true || issue.fix?.length !== 2)
      return []
    const [open, close] = issue.fix
    return open?.insert === '<p>' && close?.insert === '</p>'
      && open.from >= archive.frontMatter.bodyFrom && open.from === open.to
      && open.to < close.from && close.from === close.to && close.to <= source.length
      ? [[open, close]]
      : []
  }))
  if (! candidates.length)
    return undefined

  const expected = contentKey(archive, source, paragraphContents(archive.nodes))
  const lineEnding = /\r\n|\n|\r/u
  let attempts = 12
  function tryWrap(groups: readonly ArchiveSourceEdit[][]): { source: string, archive: ArchiveDocument, edits: ArchiveSourceEdit[], fixes: number } | undefined {
    if (-- attempts < 0)
      return undefined
    const added = new Map<number, number>()
    const edits: ArchiveSourceEdit[] = []
    let shift = 0
    for (const [open, close] of groups) {
      const newline = lineEnding.exec(source.slice(open!.from, close!.from))?.[0] ?? ''
      const opener = { ... open!, insert: open!.insert + newline }
      const closer = { ... close!, insert: newline + close!.insert }
      const start = opener.from + shift
      shift += opener.insert.length + closer.insert.length
      added.set(start, closer.to + shift)
      edits.push(opener, closer)
    }
    const text = applyEdits(source, edits)
    const next = parseArchiveForEditor(text, options)
    if (canSave(next) && keepsSuppressions(archive, next, edits)) {
      // Only the exact paragraph ranges introduced by this pass are transparent.
      const nodes = paragraphContents(next.nodes, added)
      if (! added.size && contentKey(next, text, nodes) === expected)
        return { source: text, archive: next, edits, fixes: groups.length }
    }
    if (groups.length > 1) {
      const middle = Math.ceil(groups.length / 2)
      return tryWrap(groups.slice(0, middle)) ?? tryWrap(groups.slice(middle))
    }
  }
  return tryWrap(candidates)
}

function independentLayoutCandidates(source: string, archive: ArchiveDocument, candidates: readonly ArchiveSourceEdit[][], includeGaps: boolean, options: FormatOptions) {
  const selected: ArchiveSourceEdit[][] = []
  let index = 0
  for (const node of archive.nodes) {
    if (node.type !== 'element')
      continue
    while (index < candidates.length && candidates[index]![0]!.from < node.from) {
      if (includeGaps)
        selected.push(candidates[index]!)
      index ++
    }
    const start = index
    while (index < candidates.length && candidates[index]![0]!.from < node.to && candidates[index]!.at(- 1)!.to <= node.to)
      index ++
    if (start === index || (! includeGaps && ! archiveTags[node.tag]?.block))
      continue
    const group = candidates.slice(start, index)
    const edits = group.flat().sort((left, right) => left.from - right.from)
      .map(({ from, to, insert }) => ({ from: from - node.from, to: to - node.from, insert }))
    const trialSource = trialHeader + applyEdits(source.slice(node.from, node.to), edits)
    const trial = parseArchive(trialSource, { ... options, lintFormatting: false })
    if (canSave(trial) && formatLayoutKey(trial.nodes, trialSource) === formatLayoutKey([node], source))
      selected.push(... group)
  }
  if (includeGaps)
    selected.push(... candidates.slice(index))
  return selected
}

function screenBlockGaps(source: string, candidates: ArchiveSourceEdit[][], contexts: ReadonlyMap<ArchiveSourceEdit[], BlockSpacingContext>, options: FormatOptions) {
  const unchangedLayout: ArchiveSourceEdit[][] = []
  // Bound the amount of text reparsed when gaps surround large or deeply nested elements.
  let remaining = source.length * 4
  const possible = candidates.filter((edits) => {
    const context = contexts.get(edits)
    if (! context || remaining <= 0)
      return true
    const { from, to, parent } = context
    const opening = []
    const closing = []
    // Keep container semantics, including carousel items and required table/list parents.
    for (let outer = parent; outer; outer = outer.parent) {
      opening.push(source.slice(outer.from, outer.openTo))
      closing.push(source.slice(outer.closeFrom, outer.to))
    }
    const prefix = trialHeader + opening.reverse().join('')
    const suffix = closing.join('')
    const size = prefix.length + to - from + suffix.length
    const change = edits.reduce((length, edit) => length + edit.insert.length - (edit.to - edit.from), 0)
    if (size * 2 + change > remaining)
      return true
    remaining -= size * 2 + change
    const before = prefix + source.slice(from, to) + suffix
    const shift = prefix.length - from
    const localEdits = edits.map(edit => ({ ... edit, from: edit.from + shift, to: edit.to + shift }))
    const after = applyEdits(before, localEdits)

    const original = parseArchive(before, { ... options, lintFormatting: false })
    const trial = parseArchive(after, { ... options, lintFormatting: false })
    if (! canSave(original) || ! canSave(trial))
      return true
    if (formatLayoutKey(original.nodes, before) !== formatLayoutKey(trial.nodes, after))
      return false
    unchangedLayout.push(edits)
    return true
  })
  return { possible, unchangedLayout }
}

/** If provided, `archive` must describe exactly `source`. Each round uses offsets in the previous result. */
export function planArchiveFormat(source: string, initial?: ArchiveDocument, options: FormatOptions = {}): ArchiveFormatPlan {
  let archive: ArchiveDocument = initial ?? parseArchiveForEditor(source, options)
  const rounds: ArchiveSourceEdit[][] = []
  let fixes = 0
  if (! canSave(archive))
    return { source, rounds, fixes, valid: false }
  if (! archive.suppressions)
    archive = { ... archive, suppressions: archiveSuppressions(source, archive.frontMatter) }

  const seen = new Set([source])
  const paragraphs = wrapBareParagraphs(source, archive, options)
  if (paragraphs) {
    source = paragraphs.source
    archive = paragraphs.archive
    seen.add(source)
    rounds.push(paragraphs.edits)
    fixes += paragraphs.fixes
  }
  let expectedContent: string | undefined
  // A batch usually needs one reparse. Cap retries so one questionable warning in
  // a large archive cannot turn saving into a reparse for every diagnostic.
  const ordinaryBudget = { remaining: 20 }
  const paddingBudget = { remaining: 10 }
  const blockSpacingBudget = { remaining: 10 }

  function checkBatch(warnings: readonly ArchiveSourceEdit[][], budget = ordinaryBudget, expectedLayout?: string) {
    if (! warnings.length || budget.remaining <= 0)
      return undefined
    budget.remaining --
    const edits = warnings.flat().sort((left, right) => left.from - right.from)
    const nextSource = applyEdits(source, edits)
    if (! seen.has(nextSource)) {
      const next = parseArchiveForEditor(nextSource, options)
      if (canSave(next) && keepsSuppressions(archive, next, edits) && contentKey(next, nextSource) === expectedContent
        && (expectedLayout === undefined || formatLayoutKey(next.nodes, nextSource) === expectedLayout)) {
        return { source: nextSource, archive: next, edits, fixes: warnings.length }
      }
    }
  }

  function safeBatch(warnings: readonly ArchiveSourceEdit[][], budget = ordinaryBudget, expectedLayout?: string): ReturnType<typeof checkBatch> {
    const batch = checkBatch(warnings, budget, expectedLayout)
    if (batch)
      return batch
    if (warnings.length > 1 && budget.remaining > 0) {
      const middle = Math.ceil(warnings.length / 2)
      return safeBatch(warnings.slice(0, middle), budget, expectedLayout) ?? safeBatch(warnings.slice(middle), budget, expectedLayout)
    }
  }

  function safeLayoutSubset(candidates: ArchiveSourceEdit[][], budget: { remaining: number }, expectedLayout: string, includeGaps = false) {
    if (candidates.length < 2 || budget.remaining <= 0)
      return undefined
    // Check within each element first so a sensitive layout doesn't spend the
    // full-document budget. Gaps between elements still need the global check.
    const independent = independentLayoutCandidates(source, archive, candidates, includeGaps, options)
    if (independent.length && independent.length < candidates.length) {
      const batch = checkBatch(independent, budget, expectedLayout)
      if (batch)
        return batch
    }
    const middle = Math.ceil(candidates.length / 2)
    return safeBatch(candidates.slice(0, middle), budget, expectedLayout) ?? safeBatch(candidates.slice(middle), budget, expectedLayout)
  }

  function safeBlockSpacing(warnings: ArchiveSourceEdit[][], contexts: ReadonlyMap<ArchiveSourceEdit[], BlockSpacingContext>) {
    if (! warnings.length || blockSpacingBudget.remaining <= 0)
      return undefined
    const candidates = nonOverlapping(warnings, true)
    const layout = formatLayoutKey(archive.nodes, source)
    const batch = checkBatch(candidates, blockSpacingBudget, layout)
    if (batch || candidates.length < 2 || blockSpacingBudget.remaining <= 0)
      return batch
    const { possible, unchangedLayout } = screenBlockGaps(source, candidates, contexts, options)
    return (possible.length < candidates.length ? checkBatch(possible, blockSpacingBudget, layout) : undefined)
      ?? (unchangedLayout.length < possible.length ? checkBatch(unchangedLayout, blockSpacingBudget, layout) : undefined)
      ?? safeLayoutSubset(candidates, blockSpacingBudget, layout, true)
  }

  while (true) {
    const { padding, blockSpacing, gapContexts, other } = collectFixes(source, archive)
    if (! padding.length && ! blockSpacing.length && ! other.length)
      break
    expectedContent ??= contentKey(archive, source)
    const paddingCandidates = nonOverlapping(padding)
    const paddingLayout = paddingCandidates.length && paddingBudget.remaining > 0 ? formatLayoutKey(archive.nodes, source) : undefined
    const ordinaryCandidates = nonOverlapping(other)
    const missingSpaces = paddingLayout === undefined
      ? []
      : ordinaryCandidates.filter((edits) => {
          const [edit] = edits
          return edits.length === 1 && edit && edit.from === edit.to && edit.insert === ' '
        })
    // A missing exterior separator can make padding safe to remove. Defer
    // other edits while trying padding so they cannot consume that separator.
    const batch = (paddingLayout === undefined ? undefined : checkBatch(paddingCandidates, paddingBudget, paddingLayout))
      ?? safeBatch(missingSpaces)
      ?? (paddingLayout === undefined ? undefined : safeLayoutSubset(paddingCandidates, paddingBudget, paddingLayout))
      ?? safeBatch(ordinaryCandidates)
      ?? safeBlockSpacing(blockSpacing, gapContexts)
    if (! batch)
      break
    source = batch.source
    archive = batch.archive
    seen.add(source)
    rounds.push(batch.edits)
    fixes += batch.fixes
  }

  return { source, rounds, fixes, valid: true }
}
