import type { CompletionSource } from '@codemirror/autocomplete'
import type { Diagnostic } from '@codemirror/lint'
import type { EditorState } from '@codemirror/state'
import type { createMarkdown, MarkdownDocument, MarkdownNode, SourceRange } from './core.ts'
import { autocompletion, CompletionContext, completionKeymap, completionStatus, startCompletion } from '@codemirror/autocomplete'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { linter, lintGutter } from '@codemirror/lint'
import { Prec } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { pendingLinkKind } from './syntax.ts'

export { containerHighlighting } from './container-highlight.ts'
export { attachMarkdownScrollSync } from './preview-scroll.ts'

export type MarkdownCompletionContext
  = | { kind: 'text' }
    | { kind: 'literal' }
    | (SourceRange & {
      kind: 'destination'
      referenceKind: 'link' | 'image'
      prefix: string
      missingAngle: boolean
      missingParen: boolean
    })

export type MarkdownCompletionSource = (context: CompletionContext, syntax: MarkdownCompletionContext) => ReturnType<CompletionSource>

type CompletionMenu = Pick<NonNullable<Parameters<typeof autocompletion>[0]>, 'icons' | 'tooltipClass' | 'optionClass' | 'addToOptions' | 'compareCompletions'>

export interface EditorCompletionOptions {
  sources: readonly MarkdownCompletionSource[]
  menu?: CompletionMenu
  /** Decide whether deletion, paste or a click should open the menu at this position. */
  shouldResume?: (context: CompletionContext, syntax: MarkdownCompletionContext) => boolean
}

export interface EditorOptions {
  knownDestinations?: readonly string[]
  rules?: readonly MarkdownLintRule[]
  completion?: EditorCompletionOptions
}

export type MarkdownLintRule = (document: MarkdownDocument, options: EditorOptions) => readonly Diagnostic[]

const literal_nodes = new Set(['InlineCode', 'FencedCode', 'CodeBlock', 'Comment', 'CommentBlock', 'HTMLTag', 'LinkTitle'])
const emphasis_nodes = new Set(['strong', 'emphasis', 'strike'])
const completion_label = 'Alt + /'
export { completion_label as markdownCompletionShortcut }

export function lintPrivateBoundary(document: MarkdownDocument): Diagnostic[] {
  return document.unparsedPrivateBoundary
    ? [{ from: 0, to: 0, severity: 'error', source: '机密', message: '机密边界无法确认，已遮盖整篇公开预览' }]
    : []
}

export function lintReferences(document: MarkdownDocument, { knownDestinations }: EditorOptions): Diagnostic[] {
  const results: Diagnostic[] = []
  const known = knownDestinations && new Set(knownDestinations.map(destination => destination.normalize('NFC')))
  for (const reference of document.references) {
    const { from, to, value } = reference.destination
    let message: string | undefined
    if (! value) {
      message = '链接缺少目标'
    }
    else if (/^iframe:\/\//i.test(value)) {
      if (reference.kind !== 'image')
        message = '视频嵌入使用图片写法 ![标题](iframe://…)'
      else if (! /^iframe:\/\/player\.bilibili\.com\/player\.html(?:[?#]|$)/i.test(value))
        message = '视频地址需要指向 B 站播放器'
    }
    else if (known && /^(?:att|content):\/\//i.test(value) && ! known.has(value.normalize('NFC'))) {
      message = `当前目录找不到『${value}』`
    }
    if (message)
      results.push({ from, to, severity: 'warning', source: '引用', message })
  }
  return results
}

/** Demonstrates layout hints using confirmed nodes and one warning per source boundary. */
export function lintInlineSpacing({ nodes, source }: MarkdownDocument): Diagnostic[] {
  const results: Diagnostic[] = []
  const seen = new Set<number>()
  const startsWithWord = /^[\p{L}\p{N}]/u
  const endsWithWord = /[\p{L}\p{N}]$/u

  function add(node: MarkdownNode, edge: number, before: boolean, inner: string) {
    const hasWords = before
      ? endsWithWord.test(source.slice(Math.max(0, edge - 2), edge)) && startsWithWord.test(inner)
      : startsWithWord.test(source.slice(edge, edge + 2)) && endsWithWord.test(inner)
    if (! hasWords || seen.has(edge))
      return
    seen.add(edge)
    const from = before ? edge : edge - 1
    const to = before ? edge + 1 : edge
    results.push({ from: Math.max(from, node.from), to: Math.min(to, node.to), severity: 'warning', source: '间距', message: '格式与相邻文字之间可留一格' })
  }

  function visit(nodes: readonly MarkdownNode[]) {
    for (const node of nodes) {
      if (emphasis_nodes.has(node.kind)) {
        const markup = source.slice(node.from, node.to)
        const start = /^[*_~]+/.exec(markup)?.[0].length ?? 0
        const end = /[*_~]+$/.exec(markup)?.[0].length ?? 0
        if (start && end && start + end < markup.length) {
          add(node, node.from, true, markup.slice(start, start + 2))
          add(node, node.to, false, markup.slice(Math.max(start, markup.length - end - 2), markup.length - end))
        }
      }
      if (node.children)
        visit(node.children)
    }
  }

  visit(nodes)
  return results
}

/** Finds the full destination range, including the part after the cursor. */
export function getMarkdownCompletionContext(context: CompletionContext, document?: MarkdownDocument): MarkdownCompletionContext {
  const { state, pos } = context
  const tree = syntaxTree(state)
  for (let node: typeof tree.topNode | null = tree.resolveInner(pos, - 1); node; node = node.parent) {
    if (literal_nodes.has(node.name) || (node.name === 'HtmlWrapper' && /^<code[\s/>]/i.test(state.sliceDoc(node.from, node.from + 6))))
      return { kind: 'literal' }
  }

  const current = document?.references.find(reference => reference.destination.from <= pos && pos <= reference.destination.to)
  if (current) {
    const { from, to } = current.destination
    return { kind: 'destination', referenceKind: current.kind, from, to, prefix: state.sliceDoc(from, pos), missingAngle: false, missingParen: false }
  }

  const line = state.doc.lineAt(pos)
  const before = state.sliceDoc(line.from, pos)
  // The same bracket scanner recognizes an address before its closing delimiter exists.
  const close = before.lastIndexOf('](')
  const pending = close >= 0 && /^\]\([\t ]*(<)?([^\s()<>]*)$/u.exec(before.slice(close))
  if (pending) {
    const prefix = pending[2] ?? ''
    const referenceKind = pendingLinkKind(before, close)
    if (referenceKind) {
      const tail = state.sliceDoc(pos, line.to)
      const to = pos + (/^[^\s()<>]*/u.exec(tail)?.[0].length ?? 0)
      const rest = state.sliceDoc(to, line.to)
      const missingAngle = Boolean(pending[1]) && ! rest.startsWith('>')
      const missingParen = ! /^>?[\t ]*\)/u.test(rest)
      return { kind: 'destination', referenceKind, from: pos - prefix.length, to, prefix, missingAngle, missingParen }
    }
  }

  return { kind: 'text' }
}

export function createMarkdownEditor(markdown: ReturnType<typeof createMarkdown>, options: EditorOptions = {}) {
  type Tree = ReturnType<typeof syntaxTree>
  const snapshots = new WeakMap<EditorState['doc'], { tree: Tree, document: MarkdownDocument }>()
  const diagnosticSnapshots = new WeakMap<MarkdownDocument, Diagnostic[]>()

  function read(state: EditorState) {
    const tree = ensureSyntaxTree(state, state.doc.length, 25)
    if (! tree)
      return undefined
    const existing = snapshots.get(state.doc)
    if (existing?.tree === tree)
      return existing.document
    const document = markdown.project(state.doc.toString(), tree)
    snapshots.set(state.doc, { tree, document })
    return document
  }

  function diagnostics(document: MarkdownDocument) {
    const existing = diagnosticSnapshots.get(document)
    if (existing)
      return existing
    const results = (options.rules ?? [lintPrivateBoundary, lintReferences, lintInlineSpacing]).flatMap(rule => rule(document, options))
    diagnosticSnapshots.set(document, results)
    return results
  }

  function completionContext(context: CompletionContext) {
    return getMarkdownCompletionContext(context, read(context.state))
  }

  const completion = options.completion
  const resumeCompletion = EditorView.updateListener.of(({ state, view, transactions }) => {
    if (! completion?.shouldResume || ! state.selection.main.empty || view.composing || completionStatus(state))
      return
    // CodeMirror activates on typing. Reopen suggestions for edits and pointer moves inside a matching context.
    if (! transactions.some(tr => tr.isUserEvent('delete') || tr.isUserEvent('input.paste') || tr.isUserEvent('select.pointer')))
      return
    const context = new CompletionContext(state, state.selection.main.head, false, view)
    if (completion.shouldResume(context, completionContext(context))) {
      queueMicrotask(() => {
        if (view.state === state && view.hasFocus && ! view.composing)
          startCompletion(view)
      })
    }
  })

  const extensions = [
    markdown.language,
    lintGutter(),
    linter(({ state }) => {
      const document = read(state)
      return document ? diagnostics(document) : []
    }, { delay: 200, needsRefresh: update => syntaxTree(update.startState) !== syntaxTree(update.state) }),
  ]
  if (completion) {
    extensions.push(
      autocompletion({
        ... completion.menu,
        override: completion.sources.map(source => context => source(context, completionContext(context))),
        defaultKeymap: false,
      }),
      Prec.highest(keymap.of([
        { key: 'Alt-/', run: startCompletion, preventDefault: true },
        ... completionKeymap.filter(binding => binding.run !== startCompletion),
      ])),
      resumeCompletion,
    )
  }
  return { read, diagnostics, completionContext, extensions }
}
