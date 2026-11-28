import type { RenderEnvironment, StoryMarkdownOptions } from '~/features/content/markdown/render/types'
import { front_matter_line_count, strip_front_matter } from '@shared/content-markdown'
import { redact_private_content_with_source_map } from '@shared/content-private'
import { public_preview_attachments } from '~/features/content/attachments/rules'
import { create_story_markdown } from '~/features/content/markdown/render'

/** Owns reactive Markdown rendering; no DOM or interaction state. */
export function useStoryPreview(markdown: () => string, options: StoryMarkdownOptions & { public_view?: () => boolean }) {
  const can_read_private = computed(() => ! options.public_view?.() && (options.can_read_private?.() ?? false))
  const body_representation = computed(() => {
    const source = markdown()
    if (can_read_private.value)
      return { markdown: strip_front_matter(source) }
    // The current audience may have changed before the cached Markdown refreshes.
    const visible = redact_private_content_with_source_map(source)
    const original_prefix = front_matter_line_count(source)
    const visible_prefix = front_matter_line_count(visible.markdown)
    return {
      markdown: strip_front_matter(visible.markdown),
      source_lines: visible.source_lines?.slice(visible_prefix).map(line => Math.max(0, line - original_prefix)),
    }
  })
  const body_markdown = computed(() => body_representation.value.markdown)
  const preview_attachments = computed(() => can_read_private.value ? options.attachments() : public_preview_attachments(options.attachments()))
  const md = create_story_markdown({
    ... options,
    attachments: () => preview_attachments.value,
    can_read_private: () => can_read_private.value,
  })
  const render_result = computed(() => {
    const environment: RenderEnvironment = { images: [] }
    const html = md.render(body_markdown.value, environment)
    const source_lines = 'source_lines' in body_representation.value ? body_representation.value.source_lines : undefined
    return {
      // Only renderer-owned source annotations change; public pixels and text
      // stay identical to the unprivileged representation used by the server.
      html: source_lines ? html.replace(/ data-line="(\d+)"/g, (_attribute, line: string) => ` data-line="${source_lines[Number(line)] ?? line}"`) : html,
      images: environment.images,
    }
  })

  return { body_markdown, render_result, preview_attachments }
}
