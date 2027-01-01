import type { ContentDeleteReference, ContentDeleteTarget } from '../../types/content-delete-impact'
import type { ContentKind } from '../kinds'
import { parseArchive } from '@stupig/stml'
import { content_name_key } from '../../content-reference'
import { attachment_reference_issue, collect_id_references } from './id-targets'

export function find_draft_attachment_delete_references(source: string, targets: readonly ContentDeleteTarget[], nodes: readonly { id: number, path: string, kind: string, attachment?: { mime_type: string | null, is_private?: boolean, original_only?: boolean } }[], kind: ContentKind): ContentDeleteReference[] {
  if (! source || ! targets.length)
    return []
  const byId = new Map(nodes.map(node => [String(node.id), node]))
  const removed = new Set(targets.flatMap(target => [content_name_key(target.path), ... (target.redaction_of ? [content_name_key(target.redaction_of)] : [])]))
  const folders = targets.filter(target => target.kind === 'folder').map(target => `${content_name_key(target.path)}/`)
  const result = new Map<string, ContentDeleteReference>()
  const document = parseArchive(source, { kind, lintFormatting: false })
  for (const { occurrence, ref } of collect_id_references(source, document, kind)) {
    const node = ref.scheme === 'att' ? byId.get(ref.id) : undefined
    if (! node || attachment_reference_issue(occurrence, kind, {
      folder: node.kind === 'folder', name: node.path, mime: node.attachment?.mime_type, private: node.attachment?.is_private, originalOnly: node.attachment?.original_only,
    })) {
      continue
    }
    const path = content_name_key(node.path)
    const missing = removed.has(path) || folders.some(folder => path.startsWith(folder))
    const contents = node.kind === 'folder' && occurrence.context === 'directory' && [... removed].some(target => target.startsWith(`${path}/`))
    if (! missing && ! contents)
      continue
    const line = source.slice(0, occurrence.from).split('\n').length
    const key = `${ref.id}/${line}`
    if (! result.has(key))
      result.set(key, { target: node.path, line, context: occurrence.context, effect: missing ? 'missing' : 'contents' })
  }
  return [... result.values()]
}
