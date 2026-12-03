import type { ContentDeleteReference, ContentDeleteTarget } from './types/content-delete-impact'
import { parseArchive } from '../../prototypes/story-html/src/core'
import { parseArchiveReference } from '../../prototypes/story-html/src/references'
import { map_content_refs } from './content-markdown'
import { content_name_key, format_attachment_ref, parse_content_ref } from './content-reference'
import { story_html_references } from './content-story-html'

/** Uses the same reference scanner and identity as replay, including bare covers. */
export function find_delete_references(markdown: string, targets: ContentDeleteTarget[], folders: readonly string[] = []): ContentDeleteReference[] {
  const result: ContentDeleteReference[] = []
  const folder_keys = new Set([... folders, ... targets.filter(target => target.kind === 'folder').map(target => target.path)].map(content_name_key))
  map_content_refs(markdown, (destination, from, _to, image_only) => {
    const line_start = markdown.lastIndexOf('\n', from - 1) + 1
    const bare_cover = /^cover:\s*$/.test(markdown.slice(line_start, from))
    const ref = parse_content_ref(destination) ?? (bare_cover ? parse_content_ref(format_attachment_ref(destination)) : null)
    if (! ref)
      return destination
    const name = 'path' in ref ? ref.path : ref.title
    const key = content_name_key(name)
    if (ref.kind === 'attachment' && image_only && folder_keys.has(key))
      return destination
    for (const target of targets) {
      if ((target.kind === 'story') !== (ref.kind === 'story'))
        continue
      const target_key = content_name_key(target.path)
      const missing = key === target_key
        || (target.kind === 'folder' && key.startsWith(`${target_key}/`))
        || (target.kind === 'file' && target.redaction_of !== undefined && key === content_name_key(target.redaction_of))
      const contents = ! image_only && target.kind !== 'story' && target_key.startsWith(`${key}/`)
      if (missing || contents) {
        const line = markdown.slice(0, from).split('\n').length
        const entry: ContentDeleteReference = { target: name, line, effect: missing ? 'missing' : 'contents' }
        if (! result.some(item => item.target === entry.target && item.line === entry.line && item.effect === entry.effect))
          result.push(entry)
      }
    }
    return destination
  })
  return result.sort((a, b) => a.line - b.line)
}

/** Use the parsed archive ranges directly. Never reparse a serialized public body. */
export function find_story_html_delete_references(source: string, targets: readonly ContentDeleteTarget[], folders: readonly string[] = [], options: {
  public_only?: boolean
  stored_cover?: string
  private_attachment?: (name: string) => boolean
} = {}): ContentDeleteReference[] {
  const document = parseArchive(source)
  const occurrences = options.public_only && (! document.meta || ! document.structureValid || document.diagnostics.some(issue => issue.severity === 'error'))
    ? []
    : story_html_references(source, document)
  const result: ContentDeleteReference[] = []
  const directory_names = new Set([... folders, ... targets.filter(target => target.kind === 'folder').map(target => target.path)].map(content_name_key))
  function add(name: string, is_story: boolean, media: boolean, line: number) {
    const key = content_name_key(name)
    if (media && ! is_story && directory_names.has(key))
      return
    for (const target of targets) {
      if ((target.kind === 'story') !== is_story)
        continue
      const target_key = content_name_key(target.path)
      const missing = key === target_key
        || (target.kind === 'folder' && key.startsWith(`${target_key}/`))
        || (target.kind === 'file' && target.redaction_of !== undefined && key === content_name_key(target.redaction_of))
      const contents = ! media && target.kind !== 'story' && target_key.startsWith(`${key}/`)
      if (missing || contents) {
        const effect = missing ? 'missing' : 'contents'
        if (! result.some(item => content_name_key(item.target) === key && item.line === line && item.effect === effect))
          result.push({ target: name, line, effect })
      }
    }
  }
  let has_stored_cover_occurrence = false
  for (const occurrence of occurrences) {
    const ref = parseArchiveReference(occurrence.destination)!
    if (options.public_only && (occurrence.confidential || (occurrence.cover && options.private_attachment?.(ref.target))))
      continue
    if (occurrence.cover && options.stored_cover && content_name_key(options.stored_cover) === content_name_key(ref.target))
      has_stored_cover_occurrence = true
    add(ref.target, ref.scheme === 'content', occurrence.media, source.slice(0, occurrence.from).split('\n').length)
  }
  if (options.stored_cover && ! has_stored_cover_occurrence && (! options.public_only || ! options.private_attachment?.(options.stored_cover)))
    add(options.stored_cover, false, true, 0)
  return result.sort((a, b) => a.line - b.line)
}
