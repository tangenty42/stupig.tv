import type { Diagnostic } from '@codemirror/lint'
import type { EditorState, Text } from '@codemirror/state'
import type { ContentAttachment, ContentStorySummary, ContentWorkspaceNode } from '@shared/types/content'
import type { ArchiveDiagnostic, ArchiveDocument } from '@stupig/stml'
import type { ArchiveDiagnosticCode } from '@stupig/stml/lint-codes'
import type { EditorCompletionSources } from './completions'
import { forceLinting, linter, setDiagnosticsEffect } from '@codemirror/lint'
import { EditorSelection, StateEffect, StateField } from '@codemirror/state'
import { EditorView, layer, RectangleMarker } from '@codemirror/view'

type CodedDiagnostic = Diagnostic & { code?: ArchiveDiagnosticCode }

export interface LintListItem {
  from: number
  line: number
  code?: ArchiveDiagnosticCode
  severity: Diagnostic['severity']
  message: string
  source: string | null
}

export interface DiagnosticContext {
  source: string
  archive?: ArchiveDocument
  sources: Pick<EditorCompletionSources, 'story_id' | 'folders'> & {
    stories: () => ContentStorySummary[] | null
    attachments: () => ContentAttachment[] | null
  }
  nodes?: () => ContentWorkspaceNode[]
}

export type EditorDiagnostics = (context: DiagnosticContext) => readonly (CodedDiagnostic & Pick<ArchiveDiagnostic, 'severity' | 'suppressionFrom'>)[]

export function diagnostics_to_items(diagnostics: readonly CodedDiagnostic[], doc: Text): LintListItem[] {
  return diagnostics.map(diagnostic => ({
    from: diagnostic.from,
    line: doc.lineAt(diagnostic.from).number,
    ... (diagnostic.code ? { code: diagnostic.code } : {}),
    severity: diagnostic.severity,
    message: diagnostic.message,
    source: diagnostic.source ?? null,
  }))
}

const sources_changed = StateEffect.define<null>()

// Inline widgets interrupt Chromium's IME composition at the caret. Draw the
// same triangles outside contenteditable, including newline-only diagnostics.
function point_issue(issue: Diagnostic, doc: Text) {
  // @codemirror/lint also uses a widget for short ranges made up only of line breaks.
  return issue.from === issue.to || (issue.to - issue.from < 10 && /^\n+$/u.test(doc.sliceString(issue.from, issue.to)))
}

const points = StateField.define<readonly Pick<Diagnostic, 'from' | 'severity'>[]>({
  create: () => [],
  update(previous, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setDiagnosticsEffect))
        return effect.value.filter(issue => issue.from <= tr.newDoc.length && point_issue(issue, tr.newDoc))
    }
    return tr.docChanged ? previous.map(({ from, severity }) => ({ from: tr.changes.mapPos(from), severity })) : previous
  },
})

const point_theme = EditorView.baseTheme({
  '.cm-layer > .cm-lintPoint': { position: 'absolute', pointerEvents: 'none' },
})
const point_layer = layer({
  above: true,
  update: update => update.viewportChanged || update.startState.field(points) !== update.state.field(points),
  markers(view) {
    const { from, to } = view.viewport
    return view.state.field(points).flatMap(issue => issue.from < from || issue.from > to
      ? []
      : RectangleMarker.forRange(view, `cm-lintPoint cm-lintPoint-${issue.severity}`, EditorSelection.cursor(issue.from)))
  },
})

function render_diagnostic_row(document: Document, code: ArchiveDiagnosticCode, issue: Diagnostic) {
  const row = document.createElement('span')
  row.className = 'editor-diagnostic-row'
  row.dataset.severity = issue.severity

  const number = document.createElement('span')
  number.className = 'editor-diagnostic-code'
  number.textContent = code
  const message = document.createElement('span')
  message.className = 'editor-diagnostic-message'
  message.textContent = issue.message
  row.append(number, message)

  if (issue.source) {
    const source = document.createElement('span')
    source.className = 'editor-diagnostic-source'
    source.textContent = issue.source
    row.append(source)
  }
  return row
}

export function create_stml_lint(get_diagnostics: (state: EditorState) => readonly CodedDiagnostic[], on_issues: (items: LintListItem[]) => void) {
  const lint = linter(({ state }) => {
    const diagnostics = get_diagnostics(state)
    on_issues(diagnostics_to_items(diagnostics, state.doc))
    return diagnostics.map((issue) => {
      const { code } = issue
      return code
        ? { ... issue, source: undefined, renderMessage: (view: EditorView) => render_diagnostic_row(view.dom.ownerDocument, code, issue) }
        : issue
    })
  }, {
    delay: 400,
    markerFilter: (issues, state) => issues.filter(issue => ! point_issue(issue, state.doc)),
    needsRefresh: update => update.transactions.some(tr => tr.effects.some(effect => effect.is(sources_changed))),
  })
  return [lint, points, point_theme, point_layer]
}

export function refresh_stml_lint(view: EditorView) {
  // A no-op transaction makes the otherwise idle linter see a source change.
  view.dispatch({ effects: sources_changed.of(null) })
  forceLinting(view)
}
