import type { ArchiveDocument, ArchiveNode, ArchiveSourceEdit, SourceRange } from './core.ts'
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

const layoutWhitespace = /^[ \t\f\r\n]*$/u
const horizontalPadding = /^[ \t]+$/u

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

function styledContents(nodes: readonly ArchiveNode[]): SourceRange[] {
  return nodes.flatMap((node) => {
    if (node.type !== 'element')
      return []
    if (node.attrs.class && node.closeFrom !== undefined)
      return [{ from: node.openTo, to: node.closeFrom }]
    return styledContents(node.children)
  })
}

function affectsStyledContents(ranges: readonly SourceRange[], edit: ArchiveSourceEdit) {
  // The ranges are disjoint and in source order. Find the first one ending at
  // or after the edit, including an insertion directly at a content edge.
  const insertion = edit.from === edit.to
  let start = 0
  let end = ranges.length
  while (start < end) {
    const middle = (start + end) >>> 1
    const contentEnd = ranges[middle]!.to
    if (contentEnd < edit.from || (contentEnd === edit.from && ! insertion))
      start = middle + 1
    else
      end = middle
  }
  const range = ranges[start]
  return !! range && (insertion ? range.from <= edit.from : range.from < edit.to)
}

function collectFixes(source: string, archive: ArchiveDocument) {
  const padding: ArchiveSourceEdit[][] = []
  const blockSpacing: ArchiveSourceEdit[][] = []
  const other: ArchiveSourceEdit[][] = []
  let paddingRanges: Set<string> | undefined
  let styledRanges: SourceRange[] | undefined

  function changesStyledContent(edits: readonly ArchiveSourceEdit[]) {
    const ranges = styledRanges ??= styledContents(archive.nodes)
    // Custom classes can give whitespace meaning. Leave their raw content
    // untouched so those warnings also cannot exhaust layout repair retries.
    return edits.some(edit => affectsStyledContents(ranges, edit))
  }

  for (const issue of archive.diagnostics) {
    if ((issue.source !== 'format' && issue.source !== 'front-matter') || issue.severity !== 'warning')
      continue
    if (isArchiveWarningSuppressed(archive.suppressions, issue))
      continue
    if (issue.source === 'format' && horizontalPadding.test(source.slice(issue.from, issue.to))) {
      paddingRanges ??= tagPaddingRanges(source, archive.nodes)
      if (paddingRanges.has(`${issue.from}:${issue.to}`)) {
        const edits = [{ from: issue.from, to: issue.to, insert: '' }]
        if (! changesStyledContent(edits))
          padding.push(edits)
        continue
      }
    }
    if (! issue.fix?.length)
      continue
    // The first W03 carries the fix for every list item. YAML requires a common indentation.
    if (issue.code === 'W03' && issue.fix.some(({ from }) => archive.suppressions?.(from)?.has('W03')))
      continue
    const compactSlot = 'compactCardSlot' in issue && issue.compactCardSlot === true
    const markupOnly = compactSlot || ('tagSyntaxFix' in issue && issue.tagSyntaxFix === true)
    const edits = issue.fix.toSorted((a, b) => a.from - b.from || a.to - b.to)
    if (edits.some((edit, index) => edit.from < 0 || edit.to < edit.from || edit.to > source.length
      || (! compactSlot && (! layoutWhitespace.test(edit.insert) || ! layoutWhitespace.test(source.slice(edit.from, edit.to))))
      || (index > 0 && overlaps(edits[index - 1]!, edit)))) {
      continue
    }
    const changed = edits.filter(edit => source.slice(edit.from, edit.to) !== edit.insert)
    if (changed.length && (markupOnly || ! changesStyledContent(changed))) {
      const group = 'preserveLayout' in issue && issue.preserveLayout === true ? blockSpacing : other
      group.push(changed)
    }
  }
  return { padding, blockSpacing, other }
}

function nonOverlapping(candidates: ArchiveSourceEdit[][]) {
  candidates.sort((a, b) => a[0]!.from - b[0]!.from)
  const selected: ArchiveSourceEdit[][] = []
  for (const edits of candidates) {
    const previous = selected.at(- 1)?.at(- 1)
    if (! previous || ! overlaps(previous, edits[0]!))
      selected.push(edits)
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

function wrapBareParagraphs(source: string, archive: ArchiveDocument) {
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
    const next = parseArchiveForEditor(text)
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

function paddingInIndependentBlocks(source: string, archive: ArchiveDocument, padding: readonly ArchiveSourceEdit[][]) {
  const selected: ArchiveSourceEdit[][] = []
  const header = '---\ntitle: Format\n---\n'
  let index = 0
  for (const node of archive.nodes) {
    while (index < padding.length && padding[index]![0]!.from < node.from)
      index ++
    if (node.type !== 'element' || ! archiveTags[node.tag]?.block || node.attrs.class)
      continue
    const start = index
    while (index < padding.length && padding[index]![0]!.to <= node.to)
      index ++
    if (start === index)
      continue
    const group = padding.slice(start, index)
    const edits = group.flat().map(({ from, to, insert }) => ({ from: from - node.from, to: to - node.from, insert }))
    const trialSource = header + applyEdits(source.slice(node.from, node.to), edits)
    const trial = parseArchive(trialSource)
    if (canSave(trial) && formatLayoutKey(trial.nodes, trialSource) === formatLayoutKey([node], source))
      selected.push(... group)
  }
  return selected
}

/** If provided, `archive` must describe exactly `source`. Each round uses offsets in the previous result. */
export function planArchiveFormat(source: string, archive: ArchiveDocument = parseArchiveForEditor(source)): ArchiveFormatPlan {
  const rounds: ArchiveSourceEdit[][] = []
  let fixes = 0
  if (! canSave(archive))
    return { source, rounds, fixes, valid: false }
  if (! archive.suppressions)
    archive = { ... archive, suppressions: archiveSuppressions(source, archive.frontMatter) }

  const seen = new Set([source])
  const paragraphs = wrapBareParagraphs(source, archive)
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
    const edits = warnings.flat()
    const nextSource = applyEdits(source, edits)
    if (! seen.has(nextSource)) {
      const next = parseArchiveForEditor(nextSource)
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

  function safePaddingSubset(candidates: ArchiveSourceEdit[][], expectedLayout: string) {
    if (candidates.length < 2 || paddingBudget.remaining <= 0)
      return undefined
    // One unsafe paragraph should not spend the full-document retry budget
    // before a later paragraph can be cleaned.
    const independent = paddingInIndependentBlocks(source, archive, candidates)
    if (independent.length && independent.length < candidates.length) {
      const batch = checkBatch(independent, paddingBudget, expectedLayout)
      if (batch)
        return batch
    }
    const middle = Math.ceil(candidates.length / 2)
    return safeBatch(candidates.slice(0, middle), paddingBudget, expectedLayout) ?? safeBatch(candidates.slice(middle), paddingBudget, expectedLayout)
  }

  while (true) {
    const { padding, blockSpacing, other } = collectFixes(source, archive)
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
      ?? (paddingLayout === undefined ? undefined : safePaddingSubset(paddingCandidates, paddingLayout))
      ?? safeBatch(ordinaryCandidates)
      ?? (blockSpacing.length && blockSpacingBudget.remaining > 0
        ? safeBatch(nonOverlapping(blockSpacing), blockSpacingBudget, formatLayoutKey(archive.nodes, source))
        : undefined)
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
