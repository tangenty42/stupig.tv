import type { Diagnostic } from '@codemirror/lint'
import type { EditorState, Text } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { StoryHtmlLintConfig } from '@shared/content-story-html'
import type { ContentStoryAttachment, ContentStorySummary } from '@shared/types/content'
import type { ArchiveDiagnosticCode } from '../../../../../prototypes/story-html/src/lint-codes'
import { forceLinting, linter } from '@codemirror/lint'
import { StateEffect } from '@codemirror/state'

type CodedDiagnostic = Diagnostic & { code?: ArchiveDiagnosticCode }

export interface LintListItem {
  from: number
  line: number
  code?: ArchiveDiagnosticCode
  severity: Diagnostic['severity']
  message: string
  source: string | null
}

export interface StoryLintLimits {
  titleMaxLength: number
  labelMaxBytes: number
  descMaxBytes: number
  coverMaxBytes: number
  markdownMaxBytes: number
}

export function story_lint_config(limits: StoryLintLimits, stories: ContentStorySummary[] | null, story_id: number | null, attachments: ContentStoryAttachment[] | null = [], folders: string[] = []): StoryHtmlLintConfig {
  const attachment_targets: StoryHtmlLintConfig['attachment_targets'] = attachments === null
    ? undefined
    : [
        ... attachments.map(item => ({ path: item.file_name, kind: item.is_image ? 'image' : 'file' }) as const),
        ... folders.map(path => ({ path, kind: 'folder' }) as const),
      ]
  return {
    title_max_length: limits.titleMaxLength,
    label_max_bytes: limits.labelMaxBytes,
    desc_max_bytes: limits.descMaxBytes,
    cover_max_bytes: limits.coverMaxBytes,
    markdown_max_bytes: limits.markdownMaxBytes,
    attachment_paths: attachment_targets?.map(item => item.path),
    attachment_targets,
    private_attachment_paths: attachments?.filter(item => item.is_private).map(item => item.file_name) ?? [],
    existing_titles: stories?.filter(story => story.id !== story_id).map(story => ({ id: story.id, title: story.title })),
  }
}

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

export function create_story_lint(get_diagnostics: (state: EditorState) => readonly CodedDiagnostic[], on_issues: (items: LintListItem[]) => void) {
  return linter(({ state }) => {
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
    needsRefresh: update => update.transactions.some(tr => tr.effects.some(effect => effect.is(sources_changed))),
  })
}

export function refresh_story_lint(view: EditorView) {
  // A no-op transaction makes the otherwise idle linter see a source change.
  view.dispatch({ effects: sources_changed.of(null) })
  forceLinting(view)
}
