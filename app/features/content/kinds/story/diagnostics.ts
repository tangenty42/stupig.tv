import type { StoryHtmlLintConfig, StoryLintLimits } from '@shared/content-story-html'
import type { ContentAttachment, ContentStorySummary } from '@shared/types/content'
import type { EditorDiagnostics } from '../../stml/editor/diagnostics'
import { parse_story_html, story_lint_limits } from '@shared/content-story-html'
import { link_file_name_byte_length } from '@shared/content/attachment-path'
import { settings } from '@shared/settings'
import { parseArchiveForEditor } from '@stupig/stml/editor-archive'
import { parseIdReference } from '@stupig/stml/id-references'
import { isArchiveWarningSuppressed } from '@stupig/stml/lint-suppressions'
import { referenceOccurrences } from '@stupig/stml/reference-occurrences'

export function story_lint_config(limits: StoryLintLimits, stories: ContentStorySummary[] | null, story_id: number | null, attachments: ContentAttachment[] | null = [], folders: string[] = []): StoryHtmlLintConfig {
  const attachment_targets: StoryHtmlLintConfig['attachment_targets'] = attachments === null
    ? undefined
    : [
        ... attachments.map(item => ({ path: item.file_name, kind: item.is_image ? 'image' : 'file' }) as const),
        ... folders.map(path => ({ path, kind: 'folder' }) as const),
      ]
  return {
    ... story_lint_limits(limits),
    attachment_targets,
    private_attachment_paths: attachments?.filter(item => item.is_private).map(item => item.file_name) ?? [],
    existing_titles: stories?.filter(story => story.id !== story_id).map(story => ({ id: story.id, title: story.title })),
  }
}

export const story_diagnostics: EditorDiagnostics = ({ source, archive, sources, nodes }) => {
  const config = story_lint_config(
    settings.app.content.kinds.story,
    sources.stories(),
    sources.story_id(),
    sources.attachments(),
    sources.folders(),
  )
  const parsed = archive ?? (link_file_name_byte_length(source) <= config.source_max_bytes ? parseArchiveForEditor(source, { kind: 'story' }) : undefined)
  const { issues } = parse_story_html(source, config, parsed)
  if (parsed && source.includes('att-id://')) {
    const folders = new Map(nodes?.().filter(node => node.kind === 'folder').map(node => [String(node.id), node.path]))
    for (const occurrence of referenceOccurrences(source, parsed)) {
      const id = parseIdReference(occurrence.destination)
      const folder = id?.scheme === 'att' && occurrence.context === 'link' && folders.get(id.id)
      if (folder) {
        const { from, to } = occurrence
        issues.push({ from, to, line: source.slice(0, from).split('\n').length, code: 'W44', severity: 'warning', source: 'reference',
          message: `链接卡无法打开文件夹『${folder}』，请改用附件卡片` })
      }
    }
    issues.sort((a, b) => a.from - b.from)
  }
  return issues.filter(issue => ! isArchiveWarningSuppressed(parsed?.suppressions, issue))
}
