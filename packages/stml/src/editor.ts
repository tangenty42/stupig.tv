import type { Completion, CompletionResult } from '@codemirror/autocomplete'
import type { Extension, Transaction } from '@codemirror/state'
import type { ViewUpdate } from '@codemirror/view'
import type { Input, PartialParse, SyntaxNode, TreeFragment } from '@lezer/common'
import type { ArchiveDiagnostic, ArchiveDocument, ArchiveKind, FrontMatter, FrontMatterField, SourceRange } from './core.ts'
import type { ArchiveReferenceCheck } from './references.ts'
import { acceptCompletion, autocompletion, closeCompletion, CompletionContext, completionStatus, insertCompletionText, moveCompletionSelection, pickedCompletion, startCompletion } from '@codemirror/autocomplete'
import { cursorCharLeft, cursorCharRight, indentWithTab, insertNewline, insertNewlineAndIndent, insertNewlineKeepIndent, isolateHistory, toggleComment } from '@codemirror/commands'
import { defineLanguageFacet, highlightingFor, indentUnit, Language, languageDataProp, syntaxTree, syntaxTreeAvailable } from '@codemirror/language'
import { linter, lintGutter } from '@codemirror/lint'
import { Annotation, ChangeSet, EditorSelection, EditorState, Facet, Prec, StateEffect, StateField } from '@codemirror/state'
import { Decoration, EditorView, keymap, ViewPlugin } from '@codemirror/view'
import { NodeType, parseMixed, Parser, Tree } from '@lezer/common'
import { decodeHTMLAttribute } from 'entities'
import { isScalar, parseDocument, stringify } from 'yaml'
import { blockCompletion, indentedBlock } from './block-completion.ts'
import { isCompactBlockChild } from './block-spacing-lint.ts'
import { compactCardSlot } from './card-slot.ts'
import { archiveCardTags, archiveChildrenInline, archiveHtmlParser, archiveTags, canContainParagraph, isLegalTag, legalAddressAttribute, scanFrontMatter, splitFrontMatter } from './core.ts'
import { parseArchiveForEditor } from './editor-archive.ts'
import { planArchiveFormat } from './format-fixes.ts'
import { frontMatterKeys, yamlComments } from './front-matter.ts'
import { allowsReferenceKind, parseIdReference, referenceProtocol } from './id-references.ts'
import { archiveSpecialLabels } from './labels.ts'
import { archiveLintMessage, archiveLintRules } from './lint-codes.ts'
import { isArchiveWarningSuppressed, suppressionPrefix } from './lint-suppressions.ts'
import { archiveQuoteVariants } from './quote-variants.ts'
import { attachmentCardMarkup, attachmentGroupMarkup, canonicalArchiveReference, parseArchiveReference } from './references.ts'
import { opaqueElements, resourceQuery, resourceSlotScope } from './resource-query.ts'
import { archiveIndentUnit, sourceIndentation } from './source-indent.ts'
import { splitReferenceSuffix } from './urls.ts'
import { yamlHighlightRanges, yamlHighlightTags } from './yaml-highlights.ts'

type CompletionMenu = Pick<NonNullable<Parameters<typeof autocompletion>[0]>, 'icons' | 'tooltipClass' | 'optionClass' | 'addToOptions' | 'compareCompletions'>

export type StmlResourceOption = Omit<Completion, 'apply'> & {
  /** The logical address before HTML attribute escaping. */
  src: string
  kind?: 'file' | 'image' | 'link' | 'story' | 'legal'
  /** Opens the child level from the completed address. */
  directory?: boolean
  /** Remember the selected entry while displaying a readable path to its versions. */
  entryId?: string
  caption?: string
}

export interface ResourceCompletionContext {
  context: CompletionContext
  query: string
  from: number
  to: number
  tag?: string
  mode: 'insert' | 'src' | 'cover'
  /** Full attribute/scalar, including the part to the right of the cursor. */
  fullValue?: string
  entryId?: string
}

export interface LabelCompletionContext {
  context: CompletionContext
  query: string
  from: number
  to: number
}

export interface StmlEditorOptions {
  kind: ArchiveKind
  checkReference?: ArchiveReferenceCheck
  lint?: false
  save?: {
    write: (source: string, fixes: number) => void
    onInvalid?: () => void
  }
  completion?: {
    resources?: (context: ResourceCompletionContext) => readonly StmlResourceOption[] | Promise<readonly StmlResourceOption[]>
    labels?: (context: LabelCompletionContext) => readonly Completion[] | Promise<readonly Completion[]>
    /** Supplies the host editor's diagnostics when it adds checks beyond the archive parser. */
    diagnostics?: (state: EditorState) => readonly Pick<ArchiveDiagnostic, 'code' | 'severity' | 'from' | 'suppressionFrom'>[]
    menu?: CompletionMenu
  }
}

const languageData = defineLanguageFacet({ wordChars: '-_' })
const archiveType = NodeType.define({ id: 0, name: 'Archive', top: true, props: [[languageDataProp, languageData]] })
const headerType = NodeType.define({ id: 1, name: 'FrontMatter' })
const bodyType = NodeType.define({ id: 2, name: 'Body' })
const mountHtml = parseMixed(node => node.type === bodyType ? { parser: archiveHtmlParser } : null)

function readHeader(input: Pick<Input, 'length' | 'read'>) {
  // Real headers fit in the first few chunks. Expand the read only when a line or header runs past it.
  let length = Math.min(input.length, 512)
  while (length < input.length) {
    const prefix = input.read(0, length)
    const end = prefix.lastIndexOf('\n')
    if (end >= 0) {
      const header = scanFrontMatter(prefix.slice(0, end + 1))
      if (header.status !== 'unclosed')
        return header
    }
    length = Math.min(input.length, length * 2)
  }
  return scanFrontMatter(input.read(0, input.length))
}

class ArchiveEditorParser extends Parser {
  createParse(input: Input, fragments: readonly TreeFragment[], ranges: readonly { from: number, to: number }[]): PartialParse {
    const header = readHeader(input)
    let end = ranges.at(- 1)?.to ?? input.length
    let stoppedAt: number | null = null
    let parsedPos = 0
    return mountHtml({
      advance() {
        parsedPos = end
        const bodyFrom = Math.min(header.bodyFrom, end)
        const children = []
        const positions = []
        if (bodyFrom) {
          children.push(new Tree(headerType, [], [], bodyFrom))
          positions.push(0)
        }
        if (bodyFrom < end) {
          children.push(new Tree(bodyType, [], [], end - bodyFrom))
          positions.push(bodyFrom)
        }
        return new Tree(archiveType, children, positions, end)
      },
      get parsedPos() { return parsedPos },
      get stoppedAt() { return stoppedAt },
      stopAt(pos) {
        stoppedAt = pos
        end = Math.min(end, pos)
      },
    }, input, fragments, ranges)
  }
}

const stmlLanguage = new Language(languageData, new ArchiveEditorParser(), [], 'stml')
const archiveKind = Facet.define<ArchiveKind, ArchiveKind | undefined>({ combine: kinds => kinds[0] })
const referenceCheck = Facet.define<ArchiveReferenceCheck, ArchiveReferenceCheck | undefined>({ combine: checks => checks[0] })
export function editorKind(state: EditorState) {
  const kind = state.facet(archiveKind)
  if (! kind)
    throw new TypeError('STML editor requires an explicit archive kind')
  return kind
}
const saveConfig = Facet.define<NonNullable<StmlEditorOptions['save']>, StmlEditorOptions['save']>({ combine: configs => configs[0] })
const documents = new WeakMap<EditorState['doc'], { kind: ArchiveKind, checkReference?: ArchiveReferenceCheck, archive: ArchiveDocument }>()
const headers = new WeakMap<EditorState['doc'], { to: number, kind: ArchiveKind, frontMatter: FrontMatter }>()
const headerBoundaries = new WeakMap<EditorState['doc'], ReturnType<typeof readHeader>>()

export function readArchive(state: EditorState): ArchiveDocument | undefined {
  if (! syntaxTreeAvailable(state))
    return undefined
  const checkReference = state.facet(referenceCheck)
  const kind = editorKind(state)
  const cached = documents.get(state.doc)
  if (cached && cached.kind === kind && cached.checkReference === checkReference)
    return cached.archive
  const tree = syntaxTree(state).topNode.getChild('Document')?.tree ?? undefined
  const archive = parseArchiveForEditor(state.doc.toString(), { tree, checkReference, kind })
  documents.set(state.doc, { kind, checkReference, archive })
  return archive
}

export function formatStmlForSave(view: EditorView) {
  const { state } = view
  if (state.readOnly || view.compositionStarted)
    return null

  const plan = planArchiveFormat(state.doc.toString(), readArchive(state), {
    kind: editorKind(state), checkReference: state.facet(referenceCheck),
  })
  if (! plan.valid)
    return null
  let changes = ChangeSet.empty(state.doc.length)
  for (const round of plan.rounds)
    changes = changes.compose(ChangeSet.of(round, changes.newLength))

  if (! changes.empty) {
    const transaction = state.update({ changes, annotations: isolateHistory.of('full'), userEvent: 'input.format' })
    if (transaction.newDoc.toString() !== plan.source)
      return null
    view.dispatch(transaction)
  }
  return { source: view.state.sliceDoc(), fixes: plan.fixes }
}

export function saveStml(view: EditorView): boolean {
  const save = view.state.facet(saveConfig)
  if (! save || view.state.readOnly || view.compositionStarted)
    return false
  const result = formatStmlForSave(view)
  if (result)
    save.write(result.source, result.fixes)
  else
    save.onInvalid?.()
  return true
}

function inside(node: SyntaxNode, pos: number) {
  return node.from < pos && pos < node.to
}

function ancestors(state: EditorState, pos: number) {
  const nodes: SyntaxNode[] = []
  const tree = syntaxTree(state)
  for (const side of [1, - 1] as const) {
    for (let node: SyntaxNode | null = tree.resolveInner(pos, side); node; node = node.parent) {
      const { type, from, to } = node
      if (! nodes.some(item => item.type === type && item.from === from && item.to === to))
        nodes.push(node)
    }
  }
  return nodes.sort((a, b) => a.to - a.from - (b.to - b.from))
}

const literalNodes = new Set(['Comment', 'ProcessingInst', 'DoctypeDecl', 'EntityReference', 'CharacterReference', 'InvalidEntity'])
const tagNodes = new Set(['OpenTag', 'CloseTag', 'SelfClosingTag', 'MismatchedCloseTag', 'IncompleteTag', 'IncompleteCloseTag'])
const htmlComment = { open: '<!--', close: '-->' }

function tagName(state: EditorState, tag: SyntaxNode | null | undefined) {
  const name = tag?.getChild('TagName')
  return name && state.sliceDoc(name.from, name.to).toLowerCase()
}

function textContext(state: EditorState, pos: number) {
  if (! syntaxTreeAvailable(state, pos))
    return { allowed: false }
  if (headerAt(state, pos))
    return { allowed: false }

  let parent: string | undefined
  let paragraphAllowed = true
  let inCaption = false
  let carousel = false
  let cardsAllowed = true
  for (const node of ancestors(state, pos)) {
    if (tagNodes.has(node.name) || literalNodes.has(node.name)) {
      if (inside(node, pos) || (node.to === pos && (node.type.isError || node.lastChild?.type.isError)))
        return { allowed: false }
    }
    if (node.name === 'Element') {
      const open = node.getChild('OpenTag')
      const close = node.getChild('CloseTag')
      if (! open?.getChild('EndTag') || open.to > pos || pos > (close?.from ?? node.to))
        continue
      const name = tagName(state, open) ?? undefined
      if (name && opaqueElements.has(name))
        return { allowed: false }
      if (name && ! inCaption) {
        paragraphAllowed &&= ! archiveChildrenInline(name, false)
        inCaption = archiveCardTags.has(name)
      }
      const scope = name && resourceSlotScope(name, editorKind(state))
      if (! scope || (! parent && scope !== 'direct'))
        cardsAllowed = false
      carousel ||= name === 'carousel'
      parent ??= name
    }
  }
  return { allowed: true, paragraphAllowed: paragraphAllowed && canContainParagraph(parent), carousel, cardsAllowed }
}

/** Both drop and @ require a position that can contain a card as a direct child. */
export function stmlResourceSlot(state: EditorState, pos: number) {
  if (pos < 0 || pos > state.doc.length)
    return
  const context = textContext(state, pos)
  if (context.cardsAllowed)
    return { carousel: context.carousel }
}

export function stmlSlotChange(state: EditorState, from: number, to: number, items: readonly string[], carousel = false) {
  const slot = stmlResourceSlot(state, from)
  if (slot && items.length)
    return { from, to, insert: attachmentGroupMarkup(items, carousel && ! slot.carousel) }
}

function escapeText(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

type AttributeQuote = '"' | '\''

function escapeAttribute(value: string, quote: AttributeQuote = '"') {
  return escapeText(value).replaceAll(quote, quote === '"' ? '&quot;' : '&#39;')
}

function headerAt(state: EditorState, pos: number) {
  const header = syntaxTree(state).topNode.getChild('FrontMatter')
  if (! header || pos > header.to)
    return undefined
  if (pos < header.to || state.doc.sliceString(header.to - 1, header.to) !== '\n')
    return header
  // The EOF after a closed header belongs to the body even before a body tree exists.
  if (header.to === state.doc.length && scanFrontMatter(state.doc.sliceString(0, header.to)).status === 'unclosed')
    return header
}

/** Read YAML independently of the body's incremental syntax tree. */
export function readEditorHeader(state: EditorState, to = readHeaderBoundary(state).bodyFrom): FrontMatter {
  const kind = editorKind(state)
  const ready = documents.get(state.doc)
  if (ready?.kind === kind)
    return ready.archive.frontMatter
  const cached = headers.get(state.doc)
  if (cached?.to === to && cached.kind === kind)
    return cached.frontMatter
  const frontMatter = splitFrontMatter(state.doc.sliceString(0, to), true, kind)
  headers.set(state.doc, { to, kind, frontMatter })
  return frontMatter
}

function readHeaderBoundary(state: EditorState) {
  const { doc } = state
  const cached = documents.get(doc)?.archive.frontMatter ?? headerBoundaries.get(doc)
  if (cached)
    return cached
  const boundary = readHeader({ length: doc.length, read: (from, to) => doc.sliceString(from, to) })
  headerBoundaries.set(doc, boundary)
  return boundary
}

function commentRegion(header: ReturnType<typeof readHeader>, lineFrom: number) {
  if (header.status === 'missing' || (header.status === 'complete' && lineFrom >= header.bodyFrom))
    return 'html'
  if (lineFrom < header.yamlFrom || (header.status === 'complete' && lineFrom >= header.yamlTo))
    return 'fence'
  return 'yaml'
}

const commentLanguageData = {
  html: [{ commentTokens: { block: htmlComment } }],
  yaml: [{ commentTokens: { line: '#' } }],
  fence: [],
}

function toggleArchiveComment(view: EditorView) {
  const { state } = view
  if (state.readOnly || view.compositionStarted)
    return true
  const header = readHeaderBoundary(state)
  const selectedLines = state.selection.ranges.map(({ from, to }) => ({
    first: state.doc.lineAt(from),
    last: state.doc.lineAt(Math.max(from, to - 1)),
  }))
  const region = commentRegion(header, selectedLines[0]!.first.from)
  if (region === 'fence' || selectedLines.some(({ first, last }) =>
    commentRegion(header, first.from) !== region || commentRegion(header, last.from) !== region,
  )) {
    return true
  }

  if (region === 'yaml') {
    const { literalRanges } = readEditorHeader(state, header.bodyFrom)
    const partialScalar = literalRanges.some(({ from, to }) => {
      const start = state.doc.lineAt(from).number
      const end = state.doc.lineAt(Math.max(from, to - 1)).number
      return selectedLines.some(({ first, last }) => first.number <= end && last.number >= start
        && (first.number > start || last.number < end))
    })
    if (partialScalar)
      return true
  }
  return toggleComment(view)
}

function fieldAtLine(fields: readonly FrontMatterField[], to: number) {
  return fields.findLast(field => field.nameFrom <= to)
}

function openLabelsField(state: EditorState, field: FrontMatterField) {
  const line = state.doc.lineAt(field.nameTo)
  return /^[\t ]*:[\t ]*(?:#.*)?$/u.test(state.doc.sliceString(field.nameTo, line.to))
}

interface YamlInsertion {
  quote?: 'single' | 'double'
  prefix: string
  suffix: string
}

interface YamlScalarRange {
  from: number
  to: number
  style?: 'plain' | 'single' | 'double' | 'block'
  value?: string
}

function yamlScalarText(value: string, { quote, prefix, suffix }: YamlInsertion) {
  const defaultStringType = quote === 'single' ? 'QUOTE_SINGLE' : quote === 'double' ? 'QUOTE_DOUBLE' : 'PLAIN'
  return prefix + stringify(value, { defaultStringType, lineWidth: 0, blockQuote: false }).trimEnd() + suffix
}

function yamlQuery(raw: string, quote: YamlInsertion['quote'], complete: boolean) {
  if (quote === 'single')
    return raw.slice(1, complete ? - 1 : undefined).replaceAll('\'\'', '\'')
  if (quote === 'double') {
    const parsed = parseDocument(complete ? raw : `${raw}"`)
    if (! parsed.errors.length && isScalar(parsed.contents) && typeof parsed.contents.value === 'string')
      return parsed.contents.value
    return raw.slice(1, complete ? - 1 : undefined)
  }
  return raw
}

function labelMarker(text: string) {
  return /^[\t ]*-(?=[\t ]|$)/u.exec(text)?.[0]
}

function yamlLineValue(context: CompletionContext, markerTo: number, scalar?: YamlScalarRange) {
  const { state, pos } = context
  const line = state.doc.lineAt(pos)
  const tail = state.doc.sliceString(markerTo, line.to)
  const from = markerTo + /^[\t ]*/u.exec(tail)![0].length
  if (pos < from || scalar?.style === 'block' || (scalar && (scalar.from !== from || scalar.to > line.to)))
    return undefined
  const text = state.doc.sliceString(from, line.to)
  const quote = text[0] === '\'' ? 'single' : text[0] === '"' ? 'double' : undefined
  const comment = text.startsWith('#')
  const yaml: YamlInsertion = { quote, prefix: from === markerTo ? ' ' : '', suffix: comment ? ' ' : '' }
  const to = scalar?.to ?? (comment
    ? from
    : from + (quote ? text : text.split(/[\t ]+(?=#)/u, 1)[0]!).trimEnd().length)
  if (pos > to)
    return undefined
  const raw = state.doc.sliceString(from, pos)
  return { context, from, to, query: pos === scalar?.to && scalar.value !== undefined
    ? scalar.value
    : yamlQuery(raw, quote, !! quote && raw.length > 1 && pos === to && raw.at(- 1) === text[0]), yaml }
}

function headerContext(context: CompletionContext) {
  const { state, pos } = context
  const header = headerAt(state, pos)
  if (! header)
    return undefined
  const frontMatter = readEditorHeader(state, header.to)
  const line = state.doc.lineAt(pos)
  if (pos < frontMatter.yamlFrom || pos > frontMatter.yamlTo || (frontMatter.status === 'complete' && line.from === frontMatter.yamlTo))
    return { mode: 'none' as const }
  const field = fieldAtLine(frontMatter.fields, line.to)
  if (editorKind(state) !== 'legal' && field?.name === 'cover' && field.nameTo >= line.from) {
    const assignment = /^[\t ]*:/u.exec(state.doc.sliceString(field.nameTo, line.to))
    if (assignment && pos >= field.nameTo + assignment[0].length) {
      const scalar = field.style
        ? {
            from: field.valueFrom, to: field.valueTo, style: field.style,
            value: typeof field.value === 'string' ? field.value : undefined,
          }
        : undefined
      const cover = yamlLineValue(context, field.nameTo + assignment[0].length, scalar)
      return cover ? { mode: 'cover' as const, ... cover, fullValue: scalar?.value } : { mode: 'none' as const }
    }
  }
  if (editorKind(state) !== 'legal' && field?.name === 'labels' && field.nameTo < line.from && openLabelsField(state, field)) {
    const marker = labelMarker(line.text)
    if (marker) {
      const scalar = field.items?.find(item => item.from >= line.from && item.from <= line.to)
      const label = yamlLineValue(context, line.from + marker.length, scalar)
      return label ? { mode: 'label' as const, ... label } : { mode: 'none' as const }
    }
  }
  if ((field === undefined || field.valueTo <= line.from || field.nameFrom >= line.from) && /^[a-z]*$/i.test(state.doc.sliceString(line.from, pos))) {
    const to = line.from + /^[a-z]*/i.exec(line.text)![0].length
    return { mode: 'field' as const, from: line.from, to, hasColon: /^[\t ]*:/.test(state.doc.sliceString(to, line.to)) }
  }
  return { mode: 'none' as const }
}

// Keep the policy ID while the selected key and its trailing slash remain intact.
const pendingEntry = StateField.define<{ id: string, from: number, to: number } | undefined>({
  create: () => undefined,
  update(entry, tr) {
    const choice = tr.annotation(pickedCompletion) as StmlResourceOption | undefined
    if (choice?.entryId) {
      const to = tr.newSelection.main.head
      const from = to - choice.src.length
      return from >= 0 && tr.newDoc.sliceString(from, to) === choice.src ? { id: choice.entryId, from, to } : undefined
    }
    if (! entry || ! tr.docChanged)
      return entry
    const from = tr.changes.mapPos(entry.from, 1)
    const to = tr.changes.mapPos(entry.to, - 1)
    if (to > from && tr.startState.sliceDoc(entry.from, entry.to) === tr.newDoc.sliceString(from, to))
      return { ... entry, from, to }
  },
})

type ResourceTarget = ResourceCompletionContext & {
  attribute?: { from: number, to: number, quote?: AttributeQuote }
  yaml?: YamlInsertion
}

function srcContext(context: CompletionContext): ResourceTarget | undefined {
  const { state, pos } = context
  const nodes = ancestors(state, pos)
  const attr = nodes.find(node => node.name === 'Attribute' && node.from < pos && pos <= node.to)
  const tag = tagName(state, attr?.parent) ?? undefined
  if (! attr || ! tag || ! archiveCardTags.has(tag))
    return undefined
  const name = attr.getChild('AttributeName')
  const assignment = attr.getChild('Is')
  if (! name || state.sliceDoc(name.from, name.to).toLowerCase() !== 'src' || ! assignment)
    return undefined
  const value = attr.getChild('AttributeValue') ?? attr.getChild('UnquotedAttributeValue')
  const first = value && state.sliceDoc(value.from, value.from + 1)
  const quote = first === '"' || first === '\'' ? first : undefined
  const endsWithQuote = !! (value && quote && value.to - value.from > 1 && state.sliceDoc(value.to - 1, value.to) === quote)
  const from = value ? value.from + (quote ? 1 : 0) : assignment.to
  const to = value ? value.to - (endsWithQuote ? 1 : 0) : assignment.to
  if (pos < from || pos > to)
    return undefined
  return {
    mode: 'src',
    tag,
    context,
    query: decodeHTMLAttribute(state.sliceDoc(from, pos)),
    fullValue: decodeHTMLAttribute(state.sliceDoc(from, to)),
    from,
    to,
    attribute: { from: value?.from ?? from, to: value?.to ?? to, quote },
  }
}

const resourceQueryText = /^(?: |[^\s\p{Cc}<>"])*$/u

// A typed @ owns only text entered in its active completion session.
const resourceTrigger = StateField.define<number | undefined>({
  create: () => undefined,
  update(trigger, tr) {
    const selection = tr.newSelection
    if (selection.ranges.length !== 1 || ! selection.main.empty)
      return undefined
    if (! tr.docChanged)
      return selection.eq(tr.startState.selection) ? trigger : undefined
    const picked = tr.annotation(pickedCompletion) as StmlResourceOption | undefined
    if (picked?.directory) {
      let start: number | undefined
      tr.changes.iterChanges((_from, _to, from, to, inserted) => {
        if (to === selection.main.head && inserted.sliceString(0, 1) === '@')
          start = from
      })
      return start
    }
    if (tr.isUserEvent('input.complete') || (! tr.isUserEvent('input') && ! tr.isUserEvent('delete')))
      return undefined

    const previous = tr.startState.selection.main
    const pos = selection.main.head
    let continues = trigger !== undefined && completionStatus(tr.startState) !== null
    let typedAt: number | undefined
    tr.changes.iterChanges((from, to, insertedFrom, insertedTo, inserted) => {
      if (trigger !== undefined && (from <= trigger || to > previous.head))
        continues = false
      if (inserted.length === 1 && from === previous.from && to === previous.to && insertedTo === pos && inserted.toString() === '@')
        typedAt = insertedFrom
    })
    if (continues && trigger !== undefined && pos > trigger && resourceQueryText.test(tr.newDoc.sliceString(trigger + 1, pos)))
      return trigger
    return typedAt !== undefined && stmlResourceSlot(tr.startState, previous.from) ? typedAt : undefined
  },
})

function bodyResourceContext(context: CompletionContext): ResourceTarget | undefined {
  const src = srcContext(context)
  if (src)
    return src.query.startsWith('@') ? undefined : src
  const { state, pos } = context
  if (! stmlResourceSlot(state, pos))
    return undefined
  const trigger = state.field(resourceTrigger)
  if (trigger !== undefined && trigger < pos)
    return { mode: 'insert', context, query: state.sliceDoc(trigger + 1, pos), from: trigger, to: pos }
  const match = context.matchBefore(resourceQuery)
  if (! match)
    return undefined
  return { mode: 'insert', context, query: match.text.slice(1), from: match.from, to: pos }
}

export function stmlReferenceCompletionContext(state: EditorState) {
  const context = new CompletionContext(state, state.selection.main.head, true)
  const header = headerContext(context)
  if (header)
    return header.mode === 'label' || (header.mode === 'cover' && ! header.query.startsWith('@')) ? header : undefined
  return bodyResourceContext(context)
}

function cardMarkup(option: StmlResourceOption, src: string, kind: ArchiveKind) {
  if ((option.kind === 'image' || option.kind === 'file') && ! option.caption)
    return attachmentCardMarkup(src, option.kind === 'image')
  if (option.kind === 'image')
    return `<image-card src="${src}">${escapeText(option.caption ?? '')}</image-card>`
  if (option.kind === kind)
    return `<content-card src="${src}">${escapeText(option.caption ?? '')}</content-card>`
  if (option.kind === 'link')
    return `<link-card src="${src}">${escapeText(option.caption ?? option.label)}</link-card>`
  return `<file-card src="${src}">${escapeText(option.caption ?? '')}</file-card>`
}

function assetTagNameChanges(state: EditorState, from: number, to: number, name: string) {
  const attribute = ancestors(state, from).find(node => node.name === 'Attribute' && to <= node.to)
  const attributeName = attribute?.getChild('AttributeName')
  if (! attributeName || state.sliceDoc(attributeName.from, attributeName.to).toLowerCase() !== 'src')
    return []
  const open = attribute?.parent
  const previous = tagName(state, open)
  const openName = open?.getChild('TagName')
  if (! open || ! openName || previous === name || (previous !== 'file-card' && previous !== 'image-card'))
    return []
  const opener = { from: openName.from, to: openName.to, insert: name }
  if (open.name === 'SelfClosingTag')
    return [opener]
  const close = open.parent?.getChild('CloseTag')
  const closeName = close?.getChild('TagName')
  return closeName && close?.getChild('EndTag') && tagName(state, close) === previous
    ? [opener, { from: closeName.from, to: closeName.to, insert: name }]
    : []
}

function replaceSrcCompletion(state: EditorState, from: number, to: number, insert: string, caret: number, targetTag: string | undefined, directory: boolean | undefined, name?: string) {
  const { main } = state.selection
  const previous = state.sliceDoc(from, to)
  const text = state.toText(insert)
  return state.changeByRange((range) => {
    const start = from + range.from - main.from
    const end = to + range.from - main.from
    if (range !== main) {
      const tag = srcContext(new CompletionContext(state, range.head, true))?.tag
      if (! tag || directory || state.sliceDoc(start, end) !== previous || (tag === 'content-card') !== (targetTag === 'content-card'))
        return { range }
    }
    const [opener, closer] = name ? assetTagNameChanges(state, start, end, name) : []
    const offset = opener ? opener.insert.length - (opener.to - opener.from) : 0
    const changes: { from: number, to: number, insert: string | typeof text }[] = [{ from: start, to: to === main.from ? range.to : end, insert: text }]
    if (opener)
      changes.unshift(opener)
    if (closer)
      changes.push(closer)
    return {
      changes,
      range: EditorSelection.cursor(start + offset + caret),
    }
  })
}

async function resourceOptions(target: ResourceTarget, options: StmlEditorOptions['completion']): Promise<CompletionResult | null> {
  if (! options?.resources)
    return null
  if (target.mode !== 'insert' && target.query.startsWith('@'))
    return null
  // Keep the full suffix, including invalid queries, when replacing only the target.
  const { query: typed, fullValue = typed } = target
  const { path: query } = splitReferenceSuffix(typed)
  const suffix = referenceProtocol(fullValue) ? splitReferenceSuffix(fullValue).suffix : ''
  const entry = target.context.state.field(pendingEntry)
  const pathFrom = target.from + (target.mode === 'insert' ? 1 : 0)
  const entryId = entry && entry.from === pathFrom && target.context.pos >= entry.to ? entry.id : undefined
  const available = await options.resources({ ... target, query, entryId })
  const kind = editorKind(target.context.state)
  const choices = available.filter((choice) => {
    const scheme = referenceProtocol(choice.src)
    if (target.tag === 'content-card')
      return choice.directory ? scheme === kind : (parseIdReference(choice.src) ?? parseArchiveReference(choice.src))?.scheme === kind
    return ! scheme || allowsReferenceKind(kind, scheme)
  })
  if (! choices.length || target.context.aborted)
    return null
  return {
    from: target.attribute?.from ?? target.from,
    to: target.attribute?.to ?? target.to,
    filter: false,
    options: choices.map((choice) => {
      const archiveSrc = canonicalArchiveReference(choice.src)
      const address = archiveSrc ?? choice.src
      const scheme = referenceProtocol(address)
      const base = choice.directory && ! address.endsWith('/') ? `${address}/` : address
      const src = base + suffix
      let insert = src
      let caret: number | undefined
      if (target.mode === 'insert') {
        // Until the last level, keep the entire query editable as plain text.
        if (choice.directory) {
          insert = `@${src}`
          caret = insert.length
        }
        else {
          const escaped = escapeAttribute(src)
          insert = cardMarkup(choice, escaped, kind)
          caret = insert.indexOf('"') + 1 + escaped.length
        }
      }
      if (target.yaml) {
        insert = yamlScalarText(src, target.yaml)
        if (choice.directory) {
          const prefix = yamlScalarText(base, target.yaml)
          const valueEnd = prefix.length - target.yaml.suffix.length
          caret = valueEnd - (/['"]/u.test(prefix[valueEnd - 1] ?? '') ? 1 : 0)
        }
      }
      if (target.mode === 'src') {
        const quote = archiveSrc ? '"' : target.attribute?.quote ?? '"'
        insert = `${quote}${escapeAttribute(src, quote)}${quote}`
        caret = choice.directory ? 1 + escapeAttribute(base, quote).length : insert.length - 1
      }
      if (caret === undefined)
        return { ... choice, apply: insert }
      const offset = caret
      const attachmentCard = target.tag === 'file-card' || target.tag === 'image-card'
      const assetTag = attachmentCard && scheme === 'att' && (choice.kind === 'image' || choice.kind === 'file')
        ? `${choice.kind}-card`
        : undefined
      return {
        ... choice,
        apply(view, completion, from, to) {
          const change = target.mode === 'insert' ? stmlSlotChange(view.state, from, to, [insert]) : { from, to, insert }
          if (! change)
            return
          view.dispatch({
            ... (target.mode === 'src'
              ? replaceSrcCompletion(view.state, from, to, insert, offset, target.tag, choice.directory, assetTag)
              : { changes: change, selection: { anchor: from + offset } }),
            annotations: target.mode === 'src' && ! choice.directory && (! assetTag || assetTag === target.tag)
              ? pickedCompletion.of(completion)
              : [pickedCompletion.of(completion), isolateHistory.of('full')],
            scrollIntoView: true,
            userEvent: 'input.complete',
          })
          if (choice.directory)
            startCompletion(view)
        },
      }
    }),
  }
}

const emphasis = [
  { label: '*', title: '斜体', open: '<em>', close: '</em>' },
  { label: '**', title: '粗体', open: '<strong>', close: '</strong>' },
  { label: '***', title: '粗斜体', open: '<strong><em>', close: '</em></strong>' },
] as const

const inlineCode = { label: '`', title: '行内代码', open: '<code>', close: '</code>' }

function blockCode(lineBreak: string, indent: string) {
  return { label: '```', title: '代码块', ... indentedBlock(lineBreak, indent, '<pre><code>', '</code></pre>') }
}

function markupOptions(from: number, choices: readonly { label: string, title: string, open: string, close: string }[]): CompletionResult {
  return {
    from,
    options: choices.map(({ label, title, open, close }) => ({
      label,
      detail: title,
      type: 'keyword',
      apply(view, completion, from, to) {
        view.dispatch({
          changes: { from, to, insert: open + close },
          selection: { anchor: from + view.state.toText(open).length },
          annotations: [pickedCompletion.of(completion), isolateHistory.of('full')],
          userEvent: 'input.complete',
        })
      },
    })),
  }
}

function emphasisOptions(context: CompletionContext): CompletionResult | null {
  const { state, pos } = context
  const trigger = context.matchBefore(/\*+/u)
  if (! trigger || trigger.text.length > emphasis.length || ! textContext(state, pos).allowed)
    return null
  return markupOptions(trigger.from, emphasis.slice(trigger.text.length - 1))
}

function codeOptions(context: CompletionContext): CompletionResult | null {
  const { state, pos } = context
  const trigger = context.matchBefore(/`+/u)
  if (! trigger || trigger.text.length > 3)
    return null
  const position = textContext(state, pos)
  if (! position.allowed)
    return null
  const choices = trigger.text.length === 1 ? [inlineCode] : []
  const line = state.doc.lineAt(pos)
  const indent = state.sliceDoc(line.from, trigger.from)
  if (position.paragraphAllowed && pos === line.to && /^[\t ]*$/u.test(indent))
    choices.push(blockCode(state.lineBreak, indent))
  return choices.length ? markupOptions(trigger.from, choices) : null
}

function blockOptions(context: CompletionContext): CompletionResult | null {
  const { state, pos } = context
  const last = pos > 0 ? state.sliceDoc(pos - 1, pos) : ''
  if (last !== ' ' && last !== '#')
    return null
  return blockCompletion(context, textContext(state, pos).paragraphAllowed === true)
}

function tagNameEnd(state: EditorState, pos: number) {
  return pos + (/^[\w-]*/u.exec(state.sliceDoc(pos, state.doc.lineAt(pos).to))?.[0].length ?? 0)
}

function htmlOptions(context: CompletionContext): CompletionResult | null {
  const { state, pos } = context
  const nodes = ancestors(state, pos)
  const trigger = context.matchBefore(/<\/?[a-z][\w-]*|<\/?/i)
  const tag = nodes.find(node => tagNodes.has(node.name) && node.from <= pos && pos <= node.to)
  if (trigger && tag?.from === trigger.from) {
    const closing = trigger.text.startsWith('</')
    const from = trigger.from + (closing ? 2 : 1)
    const paired = pairedTagNames(state, from, tagNameEnd(state, pos)) && readArchive(state)?.structureValid
    const elementNames = paired
      ? Object.keys(archiveTags).filter(name => archiveTags[name]?.kind === 'pair' || archiveCardTags.has(name))
      : closing
        ? [... new Set(nodes.flatMap(node => node.name === 'Element' ? [tagName(state, node.getChild('OpenTag')) ?? ''] : []).filter(Boolean))]
        : Object.keys(archiveTags)
    return {
      from,
      options: elementNames.filter(label => editorKind(state) !== 'legal' || isLegalTag(label)).map(label => ({
        label,
        type: 'tag',
        apply(view, completion, from, to) {
          view.dispatch({
            ... insertCompletionText(view.state, label, from, tagNameEnd(view.state, to)),
            annotations: pickedCompletion.of(completion),
          })
        },
      })),
    }
  }
  if (! tag || ! ['OpenTag', 'SelfClosingTag'].includes(tag.name))
    return null
  const name = tagName(state, tag)
  const address = name && legalAddressAttribute(name)
  const allowed = editorKind(state) === 'legal'
    ? address ? [address] : undefined
    : name && Object.hasOwn(archiveTags, name) ? archiveTags[name]?.attrs : undefined
  const nameNode = tag.getChild('TagName')
  if (! allowed?.length || ! nameNode || pos <= nameNode.to || ! /\s/u.test(state.sliceDoc(nameNode.to, nameNode.to + 1)))
    return null
  const attr = tag.getChildren('Attribute').find(node => node.from <= pos && pos <= node.to)
  const attrName = attr?.getChild('AttributeName')
  if (name === 'blockquote' && attr && attrName && state.sliceDoc(attrName.from, attrName.to).toLowerCase() === 'var') {
    const value = attr.getChild('AttributeValue')
    if (value) {
      const quote = state.sliceDoc(value.from, value.from + 1)
      const from = value.from + 1
      const to = value.to - (value.to > from && state.sliceDoc(value.to - 1, value.to) === quote ? 1 : 0)
      if (pos >= from && pos <= to) {
        const prefix = state.sliceDoc(from, pos).toLowerCase()
        return {
          from,
          to,
          filter: false,
          options: archiveQuoteVariants.filter(label => label.startsWith(prefix)).map(label => ({ label, type: 'keyword' })),
        }
      }
    }
  }
  if ((attrName && pos > attrName.to) || (! attrName && ! /\s/u.test(state.sliceDoc(pos - 1, pos))))
    return null
  const taken = tag.getChildren('Attribute').flatMap((node) => {
    const existing = node.getChild('AttributeName')
    return existing && ! (existing.from <= pos && pos <= existing.to) ? [state.sliceDoc(existing.from, existing.to).toLowerCase()] : []
  })
  return {
    from: attrName?.from ?? pos,
    to: attrName?.to ?? pos,
    options: allowed.filter(label => ! taken.includes(label)).map(label => ({
      label,
      type: 'property',
      apply(view, completion, from, to) {
        const assigned = !! attr?.getChild('Is')
        view.dispatch({
          changes: { from, to, insert: assigned ? label : `${label}=""` },
          selection: { anchor: from + label.length + (assigned ? 0 : 2) },
          annotations: pickedCompletion.of(completion),
          userEvent: 'input.complete',
        })
        if (! assigned && (label === 'src' || (name === 'blockquote' && label === 'var')))
          startCompletion(view)
      },
    })),
  }
}

function suppressionComment(state: EditorState, pos: number): SourceRange | undefined {
  const line = state.doc.lineAt(pos)
  const header = readHeaderBoundary(state)
  const region = commentRegion(header, line.from)
  if (region === 'yaml' && state.sliceDoc(line.from, pos).includes('#')) {
    for (const comment of yamlComments(state.sliceDoc(header.yamlFrom, header.yamlTo))) {
      const from = header.yamlFrom + comment.from
      const to = from + comment.text.length
      if (from <= pos && pos <= to)
        return { from, to }
    }
  }
  if (region !== 'html')
    return undefined
  const comment = syntaxTree(state).resolveInner(pos, - 1)
  if (comment.name !== 'Comment')
    return undefined
  for (let parent = comment.parent; parent; parent = parent.parent) {
    if (parent.name === 'Element' && opaqueElements.has(tagName(state, parent.getChild('OpenTag')) ?? ''))
      return undefined
  }
  const [open, close] = commentDelimiters(state, comment)
  if (open && close && open.to <= pos && pos <= close.from)
    return { from: open.to, to: close.from }
}

function suppressionTarget(context: CompletionContext) {
  const { state, pos } = context
  const comment = suppressionComment(state, pos)
  if (! comment)
    return undefined
  const before = state.sliceDoc(comment.from, pos)
  const after = state.sliceDoc(pos, comment.to)
  const directive = suppressionPrefix.exec(before)?.[0]
  if (! directive) {
    const word = before.trimStart()
    if (! word || ! 'suppress'.startsWith(word) || after.trim())
      return undefined
    return { from: pos - word.length, to: pos, directiveEnd: pos, query: '', existing: [], insertBeforeCode: 'suppress: ' }
  }

  const directiveEnd = comment.from + directive.length
  const left = before.slice(directive.length)
  const prefix = /\S*$/u.exec(left)![0]
  const suffix = /^\S*/u.exec(after)![0]
  const from = pos - prefix.length
  const to = pos + suffix.length
  const otherCodes = [state.sliceDoc(directiveEnd, from).trim(), after.slice(suffix.length).trim()].join(' ').trim()
  if (! /^(?:[SL]?[EW]\d{2}(?:\s+[SL]?[EW]\d{2})*)?$/u.test(otherCodes))
    return undefined
  return { from, to, directiveEnd, query: prefix.toUpperCase(), existing: otherCodes.split(/\s+/u), insertBeforeCode: from === directiveEnd ? ' ' : '' }
}

function suppressionOptions(context: CompletionContext, options: StmlEditorOptions['completion']): CompletionResult | null {
  const target = suppressionTarget(context)
  if (! target)
    return null
  const { state } = context
  const { from, to, directiveEnd, query, existing, insertBeforeCode } = target
  const archive = readArchive(state)
  const excluded = new Set<string>(archive?.suppressions?.(directiveEnd))
  for (const code of existing)
    excluded.add(code)
  const line = state.doc.lineAt(directiveEnd)
  const candidates: Completion[] = []
  for (const { code, severity, from: issueFrom, suppressionFrom = issueFrom } of options?.diagnostics?.(state) ?? archive?.diagnostics ?? []) {
    if (severity !== 'warning' || ! code || ! code.startsWith(query) || excluded.has(code)
      || suppressionFrom < line.from || suppressionFrom > line.to) {
      continue
    }
    // Adding a code at the end of a YAML comment consumes its temporary trailing space.
    if (code === 'W18' && from === line.to && issueFrom >= directiveEnd)
      continue
    excluded.add(code)
    candidates.push({
      label: code,
      detail: archiveLintRules[code],
      type: 'warning',
      apply: insertBeforeCode + code,
    })
  }
  return candidates.length ? { from, to, options: candidates, filter: false } : null
}

function completionSource(context: CompletionContext, options: StmlEditorOptions['completion']) {
  const suppressions = suppressionOptions(context, options)
  if (suppressions)
    return suppressions
  const header = headerContext(context)
  if (header?.mode === 'cover')
    return resourceOptions(header, options)
  if (header?.mode === 'label') {
    if (! options?.labels)
      return null
    return Promise.resolve(options.labels(header)).then((labels) => {
      if (context.aborted)
        return null
      const query = header.query.normalize('NFC').toLowerCase()
      const matching = labels.filter(label => label.label.normalize('NFC').toLowerCase().includes(query))
      return matching.length
        ? {
            from: header.from,
            to: header.to,
            filter: false,
            options: matching.map((label) => {
              if (typeof label.apply === 'function')
                return label
              const value = label.apply ?? label.label
              const yaml = archiveSpecialLabels.includes(value) ? { ... header.yaml, quote: undefined } : header.yaml
              return { ... label, apply: yamlScalarText(value, yaml) }
            }),
          }
        : null
    })
  }
  if (header?.mode === 'field') {
    return {
      from: header.from,
      to: header.to,
      options: [... frontMatterKeys[editorKind(context.state)]].map(label => ({
        label,
        type: 'property',
        apply: header.hasColon ? label : label === 'labels' ? `labels:${context.state.lineBreak}  - ` : `${label}: `,
      })),
    }
  }
  if (header)
    return null
  const resource = bodyResourceContext(context)
  return resource ? resourceOptions(resource, options) : blockOptions(context) ?? emphasisOptions(context) ?? codeOptions(context) ?? htmlOptions(context)
}

interface TagPair {
  open: SyntaxNode
  close: SyntaxNode
  openName: SyntaxNode
  closeName: SyntaxNode
}

function pairsAt(state: EditorState, pos: number) {
  return ancestors(state, pos).flatMap((node): TagPair[] => {
    if (node.name !== 'Element')
      return []
    const open = node.getChild('OpenTag')
    const close = node.getChild('CloseTag')
    const openName = open?.getChild('TagName')
    const closeName = close?.getChild('TagName')
    if (! open || ! close || ! openName || ! closeName || ! open.getChild('EndTag') || ! close.getChild('EndTag'))
      return []
    if (tagName(state, open) !== tagName(state, close))
      return []
    return [{ open, close, openName, closeName }]
  })
}

function pairedTagNames(state: EditorState, from: number, to: number) {
  const contains = (name: SyntaxNode) => name.from <= from && to <= name.to
  for (const { openName, closeName } of pairsAt(state, from)) {
    if (contains(openName))
      return { name: openName, other: closeName }
    if (contains(closeName))
      return { name: closeName, other: openName }
  }
  return undefined
}

function singleCaret(state: EditorState) {
  return state.selection.ranges.length === 1 && state.selection.main.empty ? state.selection.main.head : undefined
}

function whitespaceBoundary(state: EditorState, pos: number, right: boolean) {
  const { doc } = state
  const bodyFrom = syntaxTree(state).topNode.getChild('FrontMatter')?.to ?? 0
  const before = pos > bodyFrom ? doc.sliceString(pos - 1, pos) : ''
  const after = pos < doc.length ? doc.sliceString(pos, pos + 1) : ''
  if (! /\s/u.test(right ? after : before) || /\s/u.test(right ? before : after) || ! textContext(state, pos).allowed)
    return undefined

  const direction = right ? 1 : - 1
  let target = pos
  for (const chunk of doc.iterRange(pos, right ? doc.length : bodyFrom)) {
    let index = right ? 0 : chunk.length - 1
    while (index >= 0 && index < chunk.length && /\s/u.test(chunk[index]!)) {
      index += direction
      target += direction
    }
    if (index >= 0 && index < chunk.length)
      break
  }
  return target
}

function commentDelimiters(state: EditorState, node: SyntaxNode): readonly SourceRange[] {
  if (node.name !== 'Comment' || node.lastChild?.type.isError)
    return []
  const { from, to } = node
  const openEnd = from + htmlComment.open.length
  const closeStart = to - htmlComment.close.length
  if (openEnd > closeStart || state.sliceDoc(from, openEnd) !== htmlComment.open || state.sliceDoc(closeStart, to) !== htmlComment.close)
    return []
  return [{ from, to: openEnd }, { from: closeStart, to }]
}

function moveAcrossTagOrWhitespace(view: EditorView, right: boolean) {
  const { state } = view
  const pos = singleCaret(state)
  if (pos === undefined || view.compositionStarted || ! syntaxTreeAvailable(state, pos))
    return false
  const nodes = ancestors(state, pos)
  const atBoundary = (range: SourceRange) => pos === (right ? range.from : range.to)
  const tag = nodes.find(node => tagNodes.has(node.name) && atBoundary(node)
    && node.getChild('TagName') && (node.getChild('EndTag') || node.getChild('SelfClosingEndTag')),
  ) ?? nodes.flatMap(node => commentDelimiters(state, node)).find(atBoundary)
  const target = tag ? (right ? tag.to : tag.from) : whitespaceBoundary(state, pos, right)
  if (target === undefined)
    return false
  view.dispatch({ selection: { anchor: target }, scrollIntoView: true, userEvent: 'select' })
  return true
}

function moveOneCharacter(view: EditorView, right: boolean) {
  if (! view.compositionStarted)
    (right ? cursorCharRight : cursorCharLeft)(view)
  // Consume the shortcut at document edges too, where there is nowhere to move.
  return true
}

function removeTags(view: EditorView, ... tags: SourceRange[]) {
  const { state } = view
  const changes = state.changes(tags.map(({ from, to }) => ({ from, to })))
  view.dispatch({ changes, selection: state.selection.map(changes), annotations: isolateHistory.of('full'), scrollIntoView: true, userEvent: 'delete' })
  return true
}

function deleteTagDelimiter(view: EditorView, from: number) {
  const { state } = view
  const { main, ranges } = state.selection
  const removesOne = main.empty ? main.head === from || main.head === from + 1 : main.from === from && main.to === from + 1
  if (state.readOnly || view.compositionStarted || ranges.length !== 1 || ! removesOne
    || from < 0 || from >= state.doc.length) {
    return false
  }

  const char = state.sliceDoc(from, from + 1)
  const contains = (delimiter: SourceRange | null) => delimiter && delimiter.from <= from && from < delimiter.to
  if (htmlComment.open.includes(char) || htmlComment.close.includes(char)) {
    for (const node of ancestors(state, from)) {
      const delimiters = commentDelimiters(state, node)
      if (delimiters.some(contains))
        return !! readArchive(state)?.structureValid && removeTags(view, ... delimiters)
    }
  }
  if (! /^[<>/]$/u.test(char))
    return false

  const pair = pairsAt(state, from).find(({ open, close }) => [
    open.getChild('StartTag'),
    open.getChild('EndTag'),
    close.getChild('StartCloseTag'),
    close.getChild('EndTag'),
  ].some(contains))
  if (pair)
    return !! readArchive(state)?.structureValid && removeTags(view, pair.open, pair.close)

  const selfClosing = ancestors(state, from).find((node) => {
    if (node.name !== 'SelfClosingTag' || ! node.getChild('TagName'))
      return false
    const end = node.getChild('SelfClosingEndTag')
    return end && (contains(node.getChild('StartTag')) || contains(end))
  })
  return !! selfClosing && !! readArchive(state)?.structureValid && removeTags(view, selfClosing)
}

function unwrapTag(view: EditorView) {
  const { state } = view
  const { main } = state.selection
  if (state.readOnly || state.selection.ranges.length !== 1 || view.compositionStarted)
    return false
  const comment = ancestors(state, main.from).find(node => node.name === 'Comment' && (main.empty
    ? inside(node, main.from)
    : node.from <= main.from && main.to <= node.to))
  if (comment) {
    const delimiters = commentDelimiters(state, comment)
    return !! delimiters.length && !! readArchive(state)?.structureValid && removeTags(view, ... delimiters)
  }
  const pair = pairsAt(state, main.from).find(({ open, close }) => main.empty
    ? open.from < main.from && main.to < close.to
    : open.from <= main.from && main.to <= close.to,
  )
  return !! pair && removeTags(view, pair.open, pair.close)
}

function toggleCardSlot(view: EditorView) {
  const { state } = view
  const { main } = state.selection
  if (state.readOnly || state.selection.ranges.length !== 1 || view.compositionStarted || ! readArchive(state)?.structureValid)
    return false
  const element = ancestors(state, main.from).find(node => (node.name === 'Element' || node.name === 'Comment') && (main.empty
    ? inside(node, main.from)
    : node.from <= main.from && main.to <= node.to))
  const open = element?.getChild('OpenTag') ?? element?.getChild('SelfClosingTag')
  const tag = tagName(state, open)
  if (! element || ! open || ! tag || ! archiveCardTags.has(tag))
    return false

  const source = state.doc.toString()
  const close = element.getChild('CloseTag')
  const self = open.getChild('SelfClosingEndTag')
  const name = open.getChild('TagName')!
  let edit
  if (self) {
    const padding = /[ \t\f\r\n]*$/u.exec(source.slice(name.to, self.from))![0]
    edit = { from: self.from - padding.length, to: self.to, insert: `></${state.sliceDoc(name.from, name.to)}>` }
  }
  else if (close) {
    edit = compactCardSlot(source, { tag, openTo: open.to, closeFrom: close.from, closeTo: close.to })
  }
  if (! edit)
    return false
  view.dispatch({
    changes: edit,
    selection: { anchor: main.empty && main.head < edit.from && ! self ? main.head : edit.from + 1 },
    annotations: isolateHistory.of('full'),
    userEvent: 'input.card-slot',
  })
  return true
}

const setEmphasis = StateEffect.define<{ content: string, step: number }>()
const emphasisState = StateField.define<{ content: string, step: number } | null>({
  create: () => null,
  update(value, tr) {
    const next = tr.effects.find(effect => effect.is(setEmphasis))
    return next?.value ?? (tr.docChanged || ! tr.startState.selection.eq(tr.newSelection) ? null : value)
  },
})

function markEmphasis(view: EditorView, from: number, to: number) {
  const { state } = view
  const current = state.field(emphasisState)
  if (! current && (! textContext(state, from).allowed || ! textContext(state, to).allowed))
    return false
  const content = current?.content ?? state.sliceDoc(from, to)
  const step = current ? Math.min(current.step + 1, emphasis.length - 1) : 0
  if (current?.step === step)
    return true
  const { open, close } = emphasis[step]!
  const insert = open + content + close
  const anchorFirst = state.selection.main.anchor <= state.selection.main.head
  view.dispatch({
    changes: { from, to, insert },
    selection: EditorSelection.range(anchorFirst ? from : from + insert.length, anchorFirst ? from + insert.length : from),
    effects: setEmphasis.of({ content, step }),
    annotations: isolateHistory.of('full'),
    userEvent: 'input.type',
  })
  return true
}

function markCode(view: EditorView, from: number, to: number) {
  const { state } = view
  const start = textContext(state, from)
  const end = textContext(state, to)
  if (! start.allowed || ! end.allowed)
    return false

  // Turning markup or a comment into a visible code sample can expose hidden text.
  let markup = false
  syntaxTree(state).iterate({
    from,
    to,
    enter(node) {
      if (markup || node.from >= to || node.to <= from)
        return false
      if (node.name === 'Comment' || node.name === 'ProcessingInst' || node.name === 'DoctypeDecl'
        || (tagNodes.has(node.name) && (node.node.getChild('EndTag') || node.node.getChild('SelfClosingEndTag')))) {
        markup = true
        return false
      }
    },
  })
  if (markup)
    return false

  const first = state.doc.lineAt(from)
  const last = state.doc.lineAt(to)
  const indent = state.sliceDoc(first.from, from)
  const useBlock = first.number < last.number && /^[\t ]*$/u.test(indent) && to === last.to && start.paragraphAllowed && end.paragraphAllowed
  const { open, close } = useBlock ? blockCode(state.lineBreak, indent) : inlineCode
  const content = state.sliceDoc(from, to)
  const code = useBlock
    ? content.split(state.lineBreak).map((line, index) => {
        if (index === 0)
          return escapeText(line)
        const text = line.startsWith(indent) ? line.slice(indent.length) : line
        return `${indent}  ${escapeText(text)}`
      }).join(state.lineBreak)
    : escapeText(content)
  const contentStart = from + state.toText(open).length
  const contentEnd = contentStart + state.toText(code).length
  const anchorFirst = state.selection.main.anchor <= state.selection.main.head
  view.dispatch({
    changes: { from, to, insert: open + code + close },
    selection: EditorSelection.range(anchorFirst ? contentStart : contentEnd, anchorFirst ? contentEnd : contentStart),
    annotations: isolateHistory.of('full'),
    userEvent: 'input.type',
  })
  return true
}

function closeComment(view: EditorView, from: number, insert: () => Transaction) {
  const { state } = view
  const opening = from + 1 - htmlComment.open.length
  if (opening < 0 || state.sliceDoc(opening, from) !== htmlComment.open.slice(0, - 1) || ! textContext(state, opening).allowed)
    return false

  const base = insert()
  const point = from + 1
  const comment = syntaxTree(base.state).resolveInner(point, - 1)
  if (comment.name !== 'Comment' || comment.from !== opening)
    return false

  // Reuse a bare closer in the same HTML text scope. The new opener can also
  // absorb a later closer from a different comment, tag, or attribute.
  if (commentDelimiters(base.state, comment).length) {
    const previousCloser = comment.to - htmlComment.close.length - 1
    if (textContext(state, previousCloser).allowed) {
      const parent = ancestors(state, previousCloser).find(node => node.name === 'Element')
      const currentParent = comment.parent
      if (currentParent?.name === 'Element' ? parent?.from === currentParent.from : ! parent)
        return false
    }
  }

  view.dispatch(state.update(base, {
    changes: { from: point, insert: `  ${htmlComment.close}` },
    selection: { anchor: point + 1 },
    sequential: true,
    annotations: isolateHistory.of('full'),
  }))
  return true
}

function closeTag(view: EditorView, from: number, insert: () => Transaction) {
  if (headerAt(view.state, from))
    return false
  const base = insert()
  const state = base.state
  const point = state.selection.main.head
  const end = syntaxTree(state).resolveInner(point, - 1)
  if (end.name !== 'EndTag' || end.parent?.name !== 'OpenTag' || end.to !== point)
    return false
  const open = end.parent
  const nameNode = open.getChild('TagName')
  if (! nameNode)
    return false
  const originalName = state.sliceDoc(nameNode.from, nameNode.to)
  const name = originalName.toLowerCase()
  const spec = Object.hasOwn(archiveTags, name) ? archiveTags[name] : undefined
  if (spec?.kind === 'void')
    return false
  const paired = open.parent?.getChild('CloseTag')
  if (spec?.kind !== 'self-closing' && paired && tagName(state, paired) === name) {
    // The parser may associate an outer closing tag with a newly typed inner tag of the same name.
    const closesOuterTag = ancestors(state, open.from).some(node => node.name === 'Element' && node.from < open.from
      && tagName(state, node.getChild('OpenTag')) === name && ! node.getChild('CloseTag'))
    if (! closesOuterTag)
      return false
  }
  const tagInsertion = spec?.kind === 'self-closing'
    ? { from: point - 1, to: point, insert: /\s/u.test(state.sliceDoc(point - 2, point - 1)) ? '/>' : ' />' }
    : { from: point, insert: `</${originalName}>` }
  const selection = spec?.kind === 'self-closing' ? point - 1 + tagInsertion.insert.length : point
  view.dispatch(view.state.update(base, {
    changes: tagInsertion,
    selection: { anchor: selection },
    sequential: true,
    annotations: isolateHistory.of('full'),
  }))
  return true
}

const linkedRename = EditorState.transactionFilter.of((tr) => {
  const tagCompletion = tr.isUserEvent('input.complete') && tr.annotation(pickedCompletion)?.type === 'tag'
  if (! tr.docChanged || (! tagCompletion && ! tr.isUserEvent('input.type') && ! tr.isUserEvent('delete')) || tr.isUserEvent('input.type.compose'))
    return tr
  const changes: { from: number, to: number, insert: string }[] = []
  tr.changes.iterChanges((from, to, _fromB, _toB, insert) => changes.push({ from, to, insert: insert.toString() }))
  const change = changes.length === 1 ? changes[0] : undefined
  if (! change || ! /^[a-z\d-]*$/i.test(change.insert))
    return tr
  const state = tr.startState
  const pair = pairedTagNames(state, change.from, change.to)
  if (! pair || ! readArchive(state)?.structureValid)
    return tr
  const { name, other } = pair
  const insert = state.sliceDoc(name.from, change.from) + change.insert + state.sliceDoc(change.to, name.to)
  if (! /^[a-z][a-z\d-]*$/i.test(insert))
    return tr
  const known = Object.hasOwn(archiveTags, insert.toLowerCase()) && archiveTags[insert.toLowerCase()]
  if (known && known.kind !== 'pair' && ! archiveCardTags.has(insert.toLowerCase()))
    return tr
  return [tr, {
    changes: { from: tr.changes.mapPos(other.from, 1), to: tr.changes.mapPos(other.to, - 1), insert },
    annotations: tagCompletion ? isolateHistory.of('full') : undefined,
    sequential: true,
  }]
})

interface ParagraphSplit {
  from: number
  indent: string
}

const paragraphEnter = Annotation.define<ParagraphSplit>()
const paragraphState = StateField.define<{ head: number, split: ParagraphSplit } | null>({
  create: () => null,
  update(value, tr) {
    const split = tr.annotation(paragraphEnter)
    if (split) {
      const { head, empty } = tr.newSelection.main
      return empty && tr.newDoc.lines > tr.startState.doc.lines ? { head, split } : null
    }
    return tr.docChanged || ! tr.startState.selection.eq(tr.newSelection) ? null : value
  },
})

function completeElement(state: EditorState, element: SyntaxNode | null | undefined) {
  if (element?.name !== 'Element')
    return undefined
  const open = element.getChild('OpenTag')
  const close = element.getChild('CloseTag')
  const tag = tagName(state, open)
  if (! tag || ! open?.getChild('EndTag') || ! close?.getChild('EndTag') || tagName(state, close) !== tag)
    return undefined
  return { element, open, close, tag }
}

type CompleteElement = NonNullable<ReturnType<typeof completeElement>>

function editorIndentation(state: EditorState) {
  const document = syntaxTree(state).topNode.getChild('Document')
  return document?.tree && sourceIndentation(state.doc.toString(), document.from, document.tree)
}

function structuralIndent(layout: ReturnType<typeof editorIndentation>, pos: number, fallback = '') {
  return layout ? archiveIndentUnit.repeat(layout.depthAt(layout.lineIndexAt(pos))) : fallback
}

function elementIndent(state: EditorState, node: SyntaxNode) {
  const existing = /^[\t ]*/u.exec(state.doc.lineAt(node.from).text)![0]
  return structuralIndent(editorIndentation(state), node.from, existing)
}

function onlyHtmlWhitespace(source: string) {
  return /^[\t\n\f\r ]*$/u.test(source)
}

function directGap(state: EditorState, { open, close }: CompleteElement, pos: number) {
  let from = open.to
  let to = close.from
  for (let child = open.nextSibling; child && child.from < close.from; child = child.nextSibling) {
    if (child.name !== 'Element' && child.name !== 'Comment')
      continue
    if (child.to <= pos) {
      from = child.to
    }
    else if (child.from >= pos) {
      to = child.from
      break
    }
    else {
      return undefined
    }
  }
  if (onlyHtmlWhitespace(state.sliceDoc(from, to)))
    return { from, to }
}

function tableChild(state: EditorState, table: SyntaxNode, pos: number) {
  const sections = table.getChildren('Element').map(element => ({ element, tag: tagName(state, element.getChild('OpenTag')) }))
  const head = sections.find(section => section.tag === 'thead')
  const body = sections.some(section => section.tag === 'tbody' || section.tag === 'tr')
  const beforePrefix = sections.some(({ element, tag }) => (tag === 'caption' || tag === 'colgroup') && element.from >= pos)
  if (beforePrefix || sections.some(({ tag }) => ! tag))
    return undefined
  if (! head && sections.every(({ element, tag }) => tag === 'caption' || tag === 'colgroup' || element.from >= pos))
    return 'thead'
  if (head && head.element.to <= pos && ! body && sections.every(({ element, tag }) => tag !== 'tfoot' || element.from >= pos))
    return 'tbody'
}

function structuredChild(state: EditorState, { element, tag }: CompleteElement, pos: number) {
  switch (tag) {
    case 'ul':
    case 'ol': return 'li'
    case 'blockquote': return 'p'
    case 'thead':
    case 'tbody':
    case 'tfoot': return 'tr'
    case 'tr': return tagName(state, element.parent?.getChild('OpenTag')) === 'thead' ? 'th' : 'td'
    case 'table': return tableChild(state, element, pos)
  }
}

function splitCompactChild(view: EditorView, target: CompleteElement, pos: number) {
  const { state } = view
  const { tag } = target
  if (tag === 'li' || tag === 'th' || tag === 'td') {
    const parent = tagName(state, target.element.parent?.getChild('OpenTag')) ?? undefined
    const compact = isCompactBlockChild(parent, tag)
    if (parent && ! compact)
      return false
    const insert = `</${tag}>${state.lineBreak.repeat(compact ? 1 : 2)}${elementIndent(state, target.element)}<${tag}>`
    view.dispatch({
      changes: { from: pos, insert },
      selection: { anchor: pos + state.toText(insert).length },
      annotations: isolateHistory.of('full'),
      scrollIntoView: true,
      userEvent: 'input.type',
    })
    return true
  }
  return false
}

function isMultilineContainer(state: EditorState, open: SyntaxNode, textAllowed: boolean) {
  const tag = tagName(state, open)
  const spec = tag && Object.hasOwn(archiveTags, tag) ? archiveTags[tag] : undefined
  return tag === 'pre' || (textAllowed && !! tag && !! spec && tag !== 'li' && (canContainParagraph(tag) || !! spec.children?.length))
}

function emptyBlockAt(state: EditorState, pos: number, textAllowed: boolean) {
  const pair = pairsAt(state, pos).find(({ open, close }) => open.to <= pos && pos <= close.from)
  if (! pair)
    return undefined
  const { open, close } = pair
  const pre = tagName(state, open) === 'code' ? completeElement(state, open.parent?.parent) : undefined
  if (pre?.tag !== 'pre' && ! isMultilineContainer(state, open, textAllowed))
    return undefined

  const line = state.doc.lineAt(pos)
  if (open.from < line.from || close.to > line.to)
    return undefined
  let first = open.from
  let last = close.to
  for (let node = open.parent?.parent; node?.name === 'Element'; node = node.parent) {
    const outer = completeElement(state, node)
    const joinsOpen = outer?.open.to === first
    const joinsClose = outer?.close.from === last
    if (! outer || (! joinsOpen && ! joinsClose))
      break
    if (joinsOpen)
      first = outer.open.from
    if (joinsClose)
      last = outer.close.to
  }
  if (! /^[\t ]*$/u.test(state.sliceDoc(line.from, first)) || ! /^[\t ]*$/u.test(state.sliceDoc(open.to, close.from)) || state.sliceDoc(last, line.to).trim())
    return undefined
  const indent = elementIndent(state, open)
  return { from: open.to, to: close.from, indent }
}

function alignNewline(state: EditorState, tr: Transaction, pos: number, literalIndent = false) {
  const layout = editorIndentation(tr.state)
  if (! layout)
    return tr
  const point = tr.newSelection.main.head
  const line = tr.newDoc.lineAt(point)
  const inserted = tr.newDoc.sliceString(line.from, point)
  if (! /^[\t ]*$/u.test(inserted))
    return tr

  let indent = structuralIndent(layout, line.from)
  if (literalIndent && layout.leadingClosingEnd(layout.lineIndexAt(line.from)) === undefined) {
    const previous = state.doc.lineAt(pos)
    const leading = /^[\t ]*/u.exec(state.sliceDoc(previous.from, pos))![0]
    const base = structuralIndent(editorIndentation(state), previous.from)
    if (leading.startsWith(base))
      indent += leading.slice(base.length)
  }
  if (inserted === indent)
    return tr
  return state.update(tr, {
    changes: { from: line.from, to: point, insert: indent },
    selection: { anchor: line.from + indent.length },
    sequential: true,
  })
}

function enterYamlLabel(view: EditorView, pos: number, headerEnd: number) {
  const { state } = view
  const frontMatter = readEditorHeader(state, headerEnd)
  const line = state.doc.lineAt(pos)
  if (pos !== line.to || line.from >= frontMatter.yamlTo)
    return false
  const field = fieldAtLine(frontMatter.fields, line.to)
  if (field?.name !== 'labels' || ! openLabelsField(state, field))
    return false
  if (field.nameFrom < line.from && (! labelMarker(line.text)
    || ! field.items?.some(item => item.from >= line.from && item.to <= line.to && item.style !== 'block'))) {
    return false
  }
  const insert = `${state.lineBreak}  - `
  view.dispatch({
    changes: { from: pos, insert },
    selection: { anchor: pos + state.toText(insert).length },
    scrollIntoView: true,
    userEvent: 'input.type',
  })
  return true
}

function insertOnBlankRun(tr: Transaction) {
  const state = tr.state
  const { doc } = state
  const caret = doc.lineAt(state.selection.main.head)
  const isBlank = (number: number) => number > 0 && number <= doc.lines && /^[\t ]*$/u.test(doc.line(number).text)
  const seed = isBlank(caret.number) ? caret.number : caret.number - 1
  if (! isBlank(seed))
    return tr
  let first = seed
  let last = seed
  while (isBlank(first - 1))
    first --
  while (isBlank(last + 1))
    last ++
  if (last === first)
    return tr

  const threeOrMore = last - first >= 2
  const number = threeOrMore ? Math.max(first + 1, Math.min(seed, last - 1)) : last
  const line = doc.line(number)
  const context = textContext(state, line.to)
  if (! context.allowed)
    return tr
  const current = ancestors(state, line.to).find(node => node.name === 'Element' && inside(node, line.to))
  const parent = completeElement(state, current)
  const child = parent && directGap(state, parent, line.to) && structuredChild(state, parent, line.to)
  const tag = child ?? (context.paragraphAllowed ? 'p' : undefined)
  if (! tag)
    return tr

  const layout = editorIndentation(state)
  if (! threeOrMore && last < doc.lines) {
    const following = doc.line(last + 1)
    const start = following.from + /^[\t ]*/u.exec(following.text)![0].length
    const inParent = ! parent || start < parent.close.from
    if (inParent && (! layout || layout.depthAt(last) === layout.depthAt(number - 1)))
      return tr
  }

  const indent = structuralIndent(layout, line.from, line.text)
  const opening = `${indent}<${tag}>`
  const trailingBreak = number === doc.lines ? state.lineBreak : ''
  const changes = [{ from: line.from, to: line.to, insert: `${opening}</${tag}>${trailingBreak}` }]
  const clearCaretIndent = caret.number !== number && isBlank(caret.number) && caret.text.length > 0
  if (clearCaretIndent)
    changes.push({ from: caret.from, to: caret.to, insert: '' })
  const removedBefore = clearCaretIndent && caret.from < line.from ? caret.text.length : 0
  return tr.startState.update(tr, {
    changes,
    selection: { anchor: line.from + opening.length - removedBefore },
    annotations: isolateHistory.of('full'),
    scrollIntoView: true,
    sequential: true,
  })
}

function enterParagraph(view: EditorView) {
  const { state } = view
  if (view.compositionStarted || state.readOnly || completionStatus(state) === 'active')
    return false
  const pos = singleCaret(state)
  if (pos === undefined)
    return false
  const header = headerAt(state, pos)
  if (header && enterYamlLabel(view, pos, header.to))
    return true
  const context = textContext(state, pos)
  const element = context.allowed ? ancestors(state, pos).find(node => node.name === 'Element' && inside(node, pos)) : undefined
  const target = completeElement(state, element)
  if (target && target.open.to <= pos && pos <= target.close.from && splitCompactChild(view, target, pos))
    return true

  const previous = state.field(paragraphState)
  const line = state.doc.lineAt(pos)
  if (previous?.head === pos) {
    const { split } = previous
    const prefix = `</p>${state.lineBreak.repeat(2)}${split.indent}<p>`
    view.dispatch({
      changes: { from: split.from, to: pos, insert: prefix },
      selection: { anchor: split.from + state.toText(prefix).length },
      annotations: isolateHistory.of('full'),
      scrollIntoView: true,
      userEvent: 'input.type',
    })
    return true
  }

  const empty = emptyBlockAt(state, pos, context.allowed)
  if (empty) {
    const { open, close } = indentedBlock(state.lineBreak, empty.indent, '', '')
    view.dispatch({
      changes: { from: empty.from, to: empty.to, insert: open + close },
      selection: { anchor: empty.from + state.toText(open).length },
      scrollIntoView: true,
      userEvent: 'input',
    })
    return true
  }
  if (target?.tag === 'p' && target.open.to <= pos && pos <= target.close.from) {
    const indent = elementIndent(state, target.open)
    // Preserve the exact split point and the spaces after it if the next key is Enter.
    const split = state.update({
      changes: { from: pos, insert: state.lineBreak },
      selection: { anchor: pos + 1 },
      annotations: paragraphEnter.of({ from: pos, indent }),
      scrollIntoView: true,
      userEvent: 'input',
    })
    view.dispatch(alignNewline(state, split, pos))
    return true
  }
  const enclosing = pairsAt(state, pos).filter(({ open, close }) => open.to <= pos && pos <= close.from)
  const pre = enclosing.find(({ open }) => tagName(state, open) === 'pre')
  const inCode = !! pre && ! ancestors(state, pos).some(node => (tagNodes.has(node.name) || literalNodes.has(node.name)) && inside(node, pos))
  const codeOpening = inCode && (enclosing.find(({ open }) => tagName(state, open) === 'code')?.open ?? pre?.open)
  const literalIndent = !! codeOpening && state.doc.lineAt(codeOpening.to).number < line.number
  const column = pos - line.from
  // The generic newline command trims Unicode whitespace, including authored NBSP.
  const preserveWhitespace = ! header && (/^[\t ]*[^\S\t ]/u.test(line.text.slice(column)) || /^[\t ]*[^\S\t ]\s*$/u.test(line.text.slice(0, column)))
  const newline = inCode ? insertNewlineKeepIndent : preserveWhitespace ? insertNewline : insertNewlineAndIndent
  return newline({
    state,
    dispatch: (tr) => {
      const aligned = header ? tr : alignNewline(state, tr, pos, literalIndent)
      view.dispatch(! header && context.allowed ? insertOnBlankRun(aligned) : aligned)
    },
  })
}

function yamlHighlightClasses(state: EditorState) {
  return new Map(yamlHighlightTags.map(tag => [tag, highlightingFor(state, [tag])]))
}

function frontMatterMarks(view: EditorView, yamlClasses = yamlHighlightClasses(view.state)) {
  const { state } = view
  const header = syntaxTree(state).topNode.getChild('FrontMatter')
  if (! header || ! view.visibleRanges.some(viewport => viewport.from < header.to))
    return Decoration.none
  const frontMatter = readEditorHeader(state, header.to)
  const fence = Decoration.mark({ class: 'cm-story-html-metadata-fence' })
  const key = Decoration.mark({ class: 'cm-story-html-metadata-key' })
  const sequence = Decoration.mark({ class: 'cm-story-html-metadata-sequence' })
  const first = state.doc.lineAt(frontMatter.headerFrom)
  const ranges = [fence.range(frontMatter.headerFrom, first.to)]
  if (frontMatter.status === 'complete')
    ranges.push(fence.range(frontMatter.yamlTo, frontMatter.headerTo))
  for (const field of frontMatter.fields) {
    if (field.nameFrom < field.nameTo)
      ranges.push(key.range(field.nameFrom, field.nameTo))
    for (const item of field.items ?? []) {
      const line = state.doc.lineAt(item.from)
      const marker = labelMarker(line.text)
      if (marker)
        ranges.push(sequence.range(line.from + marker.length - 1, line.from + marker.length))
    }
  }
  const { yamlFrom, yamlTo } = frontMatter
  for (const { from, to, tag } of yamlHighlightRanges(frontMatter, state.sliceDoc(yamlFrom, yamlTo))) {
    const className = yamlClasses.get(tag)
    if (className)
      ranges.push(Decoration.mark({ class: className }).range(yamlFrom + from, yamlFrom + to))
  }
  return Decoration.set(ranges, true)
}

const highlights = ViewPlugin.fromClass(class {
  decorations

  constructor(view: EditorView) {
    this.decorations = frontMatterMarks(view)
  }

  update({ view, viewportChanged, docChanged, startState, state }: ViewUpdate) {
    const classes = yamlHighlightClasses(state)
    if (docChanged || viewportChanged || syntaxTree(startState) !== syntaxTree(state)
      || [... classes].some(([tag, value]) => value !== highlightingFor(startState, [tag]))) {
      this.decorations = frontMatterMarks(view, classes)
    }
  }
}, { decorations: plugin => plugin.decorations })

const highlightTheme = EditorView.baseTheme({
  '.cm-story-html-metadata-key, .cm-story-html-metadata-fence, .cm-story-html-metadata-sequence': { color: '#526b86', fontWeight: '700' },
  '&dark .cm-story-html-metadata-key, &dark .cm-story-html-metadata-fence, &dark .cm-story-html-metadata-sequence': { color: '#a2bfd5' },
})

export const stmlCompletionShortcut = 'Alt + /'

export function stmlEditor(options: StmlEditorOptions): Extension {
  return [
    stmlLanguage,
    archiveKind.of(options.kind),
    indentUnit.of(archiveIndentUnit),
    EditorState.tabSize.of(2),
    emphasisState,
    paragraphState,
    resourceTrigger,
    pendingEntry,
    highlights,
    highlightTheme,
    EditorState.languageData.of((state, pos) => commentLanguageData[commentRegion(readHeaderBoundary(state), state.doc.lineAt(pos).from)]),
    options.checkReference ? referenceCheck.of(options.checkReference) : [],
    options.save ? saveConfig.of(options.save) : [],
    options.lint === false
      ? []
      : [lintGutter(), linter(({ state }) => {
          const archive = readArchive(state)
          return archive?.diagnostics.filter(issue => ! isArchiveWarningSuppressed(archive.suppressions, issue))
            .map(issue => ({ ... issue, message: archiveLintMessage(issue) })) ?? []
        }, {
          needsRefresh: ({ startState, state }) => syntaxTree(startState) !== syntaxTree(state) || startState.facet(referenceCheck) !== state.facet(referenceCheck),
        })],
    linkedRename,
    // History checks the *next* edit for adjacency, so a quick keystroke or
    // backspace can otherwise undo together with the entire clipboard edit.
    EditorState.transactionExtender.of(tr => tr.docChanged && (tr.isUserEvent('input.paste') || tr.isUserEvent('delete.cut'))
      ? { annotations: isolateHistory.of('full') }
      : null),
    EditorView.inputHandler.of((view, from, to, text, insert) => {
      if (view.compositionStarted || view.state.readOnly || view.state.selection.ranges.length !== 1)
        return false
      if (! text && to === from + 1)
        return deleteTagDelimiter(view, from)
      if (text === '*' && from !== to)
        return markEmphasis(view, from, to)
      if (text === '`' && from !== to)
        return markCode(view, from, to)
      if (text === '-' && from === to)
        return closeComment(view, from, insert)
      return text === '>' && from === to && closeTag(view, from, insert)
    }),
    autocompletion({ ... options.completion?.menu, defaultKeymap: false, override: [context => completionSource(context, options.completion)] }),
    Prec.highest(keymap.of([
      { key: 'Alt-/', run: startCompletion, preventDefault: true },
      ... (options.save ? [{ key: 'Mod-s', run: saveStml, preventDefault: true }] : []),
      { key: 'Escape', run: closeCompletion },
      { key: 'ArrowDown', run: moveCompletionSelection(true) },
      { key: 'ArrowUp', run: moveCompletionSelection(false) },
      { key: 'Enter', run: acceptCompletion },
    ])),
    Prec.high(keymap.of([
      {
        ... indentWithTab,
        run: view => ! view.compositionStarted && (indentWithTab.run?.(view) ?? false),
        shift: view => ! view.compositionStarted && (indentWithTab.shift?.(view) ?? false),
      },
      { key: 'ArrowLeft', run: view => moveAcrossTagOrWhitespace(view, false) },
      { key: 'ArrowRight', run: view => moveAcrossTagOrWhitespace(view, true) },
      { key: 'Alt-ArrowLeft', run: view => moveOneCharacter(view, false) },
      { key: 'Alt-ArrowRight', run: view => moveOneCharacter(view, true) },
      {
        key: 'Backspace',
        run: (view) => {
          const { from, empty } = view.state.selection.main
          return deleteTagDelimiter(view, empty ? from - 1 : from)
        },
      },
      { key: 'Delete', run: view => deleteTagDelimiter(view, view.state.selection.main.from) },
      { key: 'Ctrl-Shift-Backspace', run: unwrapTag },
      { key: 'Ctrl-Shift-Enter', run: toggleCardSlot },
      { key: 'Mod-/', run: toggleArchiveComment },
      { key: 'Enter', run: enterParagraph },
      { key: 'Shift-Enter', run: view => ! view.compositionStarted && insertNewlineKeepIndent(view) },
    ])),
    EditorView.updateListener.of(({ state, view, transactions }) => {
      const pos = singleCaret(state)
      if (pos === undefined || view.compositionStarted || completionStatus(state) || ! transactions.some(tr =>
        tr.docChanged && (tr.isUserEvent('delete') || tr.isUserEvent('input.paste')),
      )) {
        return
      }
      const context = new CompletionContext(state, pos, false, view)
      const header = headerContext(context)
      const resume = suppressionTarget(context) || (header?.mode === 'label'
        ? options.completion?.labels
        : options.completion?.resources && (header?.mode === 'cover' || bodyResourceContext(context)))
      if (resume) {
        queueMicrotask(() => {
          if (view.state === state && view.hasFocus && ! view.compositionStarted)
            startCompletion(view)
        })
      }
    }),
  ]
}
