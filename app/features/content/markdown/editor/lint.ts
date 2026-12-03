// The editor's combined lint: story front-matter/schema checks
// (parse_story_markdown), raw HTML grammar checks (build_html_diagnostics)
// plus formatting checks, merged into one diagnostic list.
import type { Diagnostic } from '@codemirror/lint'
import type { Text } from '@codemirror/state'
import type { ContentMarkdownConfig } from '@shared/content-markdown'
import type { Configuration as MarkdownlintConfiguration } from 'markdownlint'
import type { LintListItem } from './diagnostics'
import { parse_story_markdown } from '@shared/content-markdown'
import { build_html_diagnostics } from '@shared/html-lint'
import { create_story_lint } from './diagnostics'
import { inline_spacing_diagnostics } from './inline-spacing-lint'
import { editor_markdown_lang } from './language'
import { lint as markdownlint } from './markdownlint'

export type { LintListItem, StoryLintLimits } from './diagnostics'
export { diagnostics_to_items, refresh_story_lint as refresh_markdown_lint, story_lint_config } from './diagnostics'

const markdownlint_config: MarkdownlintConfiguration = {
  default: 'error',
  MD012: false,
  MD013: false,
  MD025: false,
  MD026: false,
  MD028: false,
  MD033: false,
  MD040: false,
  MD045: false,
  MD052: false,
  MD053: false,
  MD054: false,
  MD060: false,
}
const link_lint_rules = new Set(['MD039', 'MD042', 'MD051', 'MD059'])
const front_matter_pattern = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/
const outer_refs_source = 'outer-refs'

export function build_diagnostics(doc_text: string, doc: Text, content_markdown_config: ContentMarkdownConfig) {
  const diagnostics: Diagnostic[] = []

  for (const issue of parse_story_markdown(doc_text, content_markdown_config).issues) {
    const line = doc.line(Math.min(issue.line, doc.lines))
    const fix = issue.fix
    diagnostics.push({
      from: fix?.from ?? line!.from,
      to: fix?.to ?? line.to,
      severity: issue.severity,
      message: issue.message,
      source: issue.source === 'at-story' || issue.source === 'content-ref' ? outer_refs_source : issue.source,
      actions: fix
        ? [{
            name: '修复引用',
            apply(view, from, to) {
              view.dispatch({ changes: { from, to, insert: fix.insert } })
            },
          }]
        : undefined,
    })
  }

  diagnostics.push(... build_html_diagnostics(doc_text))
  // CodeMirror offsets use normalized line breaks.
  const editor_source = doc.toString()
  diagnostics.push(... inline_spacing_diagnostics(editor_source))

  try {
    const results = markdownlint({
      strings: { story: doc_text },
      config: markdownlint_config,
      frontMatter: front_matter_pattern,
    })
    const has_definition_syntax = doc_text.includes(']:')
    const parser = editor_markdown_lang.language.parser
    let tree: ReturnType<typeof parser.parse> | undefined
    for (const item of results.story ?? []) {
      const line = doc.line(Math.min(item.lineNumber, doc.lines))
      const range = item.errorRange as [number, number] | null
      const from = range ? Math.min(line.from + range[0] - 1, line.to) : line.from
      const to = range ? Math.min(from + range[1], line.to) : line.to
      const rule = item.ruleNames[0] ?? 'markdownlint'
      // markdownlint still parses CommonMark references. Keep link-specific
      // diagnostics only where the editor recognizes a link in those documents.
      if (has_definition_syntax && range && link_lint_rules.has(rule)) {
        tree ??= parser.parse(editor_source)
        let node = tree.resolveInner(from, 1)
        while (node.parent && node.name !== 'Link' && node.name !== 'Autolink')
          node = node.parent
        if (node.name !== 'Link' && node.name !== 'Autolink')
          continue
      }
      diagnostics.push({
        from,
        to: Math.max(to, from),
        severity: 'warning',
        message: item.errorDetail ? `${item.ruleDescription} (${item.errorDetail})` : item.ruleDescription,
        source: rule,
      })
    }
  }
  catch {
    // markdownlint failures must never break editing
  }

  return diagnostics
}

export function create_markdown_lint(get_config: () => ContentMarkdownConfig, on_issues: (items: LintListItem[]) => void) {
  return create_story_lint(state => build_diagnostics(state.doc.toString(), state.doc, get_config()), on_issues)
}
