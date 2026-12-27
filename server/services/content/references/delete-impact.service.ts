import type { ContentDeleteImpact, ContentDeleteSource, ContentDeleteTarget } from '@shared/types/content-delete-impact'
import type { RowDataPacket } from 'mysql2/promise'
import { ApiError } from '@server/errors/ApiError'
import { db } from '@server/lib/db'
import { redaction_rows } from '@server/services/content-attachments.service'
import { content_name_key } from '@shared/content-reference'
import { attachment_ancestor_folders } from '@shared/content/attachment-path'
import { version_path } from '../attachments/version-folders'
import { current_content_version, effective_content_version } from '../versions/selection'

interface DeleteAttachmentRow extends RowDataPacket {
  id: number
  file_name: string
  is_folder: number
  is_private: number
  object_key: string | null
}

/** A read-only preview, limited to the caller's visible representation. */
export async function get_delete_impact(input: { kind: 'story', id: number } | { kind: 'attachment', id: number, targets: number[] }, can_private: boolean, can_manage_legal = false, can_manage_story = true): Promise<ContentDeleteImpact> {
  const [[entry]] = await db.execute<RowDataPacket[]>(`SELECT e.kind,v.title_lookup title
    FROM content_entries e LEFT JOIN content_versions v ON v.id=${current_content_version('e.id')}
    WHERE e.id=? AND (e.kind='legal' OR (e.kind='story' AND v.id IS NOT NULL
      AND EXISTS (SELECT 1 FROM content_stories s WHERE s.id=e.id)))`, [input.id])
  if (! entry || (entry.kind === 'legal' && (input.kind !== 'attachment' || ! can_manage_legal)))
    throw new ApiError(404, '档案不存在或已被删除')
  const legal = entry.kind === 'legal'
  if (! legal && ! can_manage_story)
    throw new ApiError(403, '你没有执行此档案操作的权限')
  let targets: ContentDeleteTarget[]
  let selector = 'r.target_entry_id=? AND r.scheme=\'story\''
  let parameters: (string | number)[] = [input.id]
  const affected = new Map<string, { path: string, private: boolean, directoryOnly: boolean }>()
  if (input.kind === 'story') {
    targets = [{ path: String(entry.title), kind: 'story' }]
  }
  else {
    const [attachments] = await db.execute<(DeleteAttachmentRow & { frozen_at_version: number | null })[]>('SELECT id,file_name,is_folder,is_private,object_key,frozen_at_version FROM content_attachments WHERE entry_id=?', [input.id])
    if (legal) {
      for (const node of attachments) {
        if (node.file_name)
          node.file_name = version_path(node)
      }
    }
    const selected = new Set(input.targets)
    const nodes = attachments.filter(node => selected.has(Number(node.id)))
    if (nodes.length !== selected.size || nodes.some(node => ! node.file_name))
      throw new ApiError(409, '附件已变化，请刷新后重试')
    const selectedFolders = new Set(nodes.filter(node => node.is_folder).map(node => content_name_key(node.file_name)))
    const removed = attachments.filter(node => selected.has(Number(node.id)) || attachment_ancestor_folders(content_name_key(node.file_name)).some(parent => selectedFolders.has(parent)))
    if (legal && removed.some(node => node.frozen_at_version !== null))
      throw new ApiError(409, '已冻结的协议附件不能删除')
    const redactions = redaction_rows(attachments)
    const removedIds = new Set(removed.map(node => Number(node.id)))
    const parentPaths = new Set(removed.flatMap(node => attachment_ancestor_folders(content_name_key(node.file_name))))
    const sources = new Map<number, string>()
    for (const attachment of attachments) {
      const id = Number(attachment.id)
      const redaction = redactions.get(Number(attachment.id))
      if (redaction)
        sources.set(Number(redaction.id), attachment.file_name)
      const direct = removedIds.has(id)
      const paired = redaction && removedIds.has(Number(redaction.id))
      const directory = !! attachment.is_folder && parentPaths.has(content_name_key(attachment.file_name))
      if (direct || paired || directory) {
        const visible = can_private || ! attachment.is_private ? attachment : redaction
        if (visible)
          affected.set(String(id), { path: visible.file_name, private: !! visible.is_private, directoryOnly: ! direct && ! paired })
      }
    }
    targets = nodes.filter(node => can_private || ! node.is_private).map((node) => {
      const redaction_of = can_private ? sources.get(Number(node.id)) : undefined
      return { path: node.file_name, kind: node.is_folder ? 'folder' : 'file', ... (redaction_of ? { redaction_of } : {}) }
    })
    selector = `r.attachment_id IN (SELECT selected.id FROM JSON_TABLE(?, '$[*]' COLUMNS (id BIGINT UNSIGNED PATH '$')) selected) AND r.scheme='att'`
    parameters = [JSON.stringify([... affected.keys()])]
  }
  const sources = new Map<number, ContentDeleteSource>()
  if (! legal) {
    const prefix = 'CONVERT(LEFT(CAST(CONVERT(v.source USING utf16) AS BINARY),2*r.source_from) USING utf16)'
    const [rows] = await db.execute<RowDataPacket[]>(`SELECT s.id,v.title_lookup title,r.source_from,r.context,CAST(r.attachment_id AS CHAR) attachment,
      1+CHAR_LENGTH(${prefix})-CHAR_LENGTH(REPLACE(${prefix},CHAR(10),'')) line
      FROM content_references r JOIN content_versions v ON v.id=r.version_id
      JOIN content_entries e ON e.id=v.entry_id AND e.kind='story' AND v.id=${current_content_version('e.id')}
      JOIN content_stories s ON s.id=e.id
      WHERE ${selector} AND ${input.kind === 'story' ? 's.id<>?' : 's.id=?'} ${can_private ? '' : 'AND r.confidential=0'}
      ORDER BY s.id,r.source_from`, [... parameters, input.id])
    for (const row of rows) {
      const target = input.kind === 'story' ? { path: targets[0]!.path, directoryOnly: false } : affected.get(String(row.attachment))
      if (! target || (target.directoryOnly && row.context !== 'directory'))
        continue
      const id = Number(row.id)
      const source = sources.get(id) ?? { story_id: id, title: String(row.title), references: [] }
      source.references.push({ target: target.path, line: Number(row.line), context: row.context, effect: target.directoryOnly ? 'contents' : 'missing' })
      sources.set(id, source)
    }
  }
  let cloud_draft_references = false
  if (can_private || legal) {
    const idsOnly = [... affected].filter(([, target]) => ! target.directoryOnly).map(([id]) => id)
    const [drafts] = await db.execute<RowDataPacket[]>(`SELECT 1 found FROM content_references r JOIN content_versions v ON v.id=r.version_id AND v.draft_slot=1
      JOIN content_entries e ON e.id=v.entry_id WHERE ${selector} AND ${input.kind === 'attachment'
        ? '(r.context=\'directory\' OR r.attachment_id IN (SELECT exact.id FROM JSON_TABLE(?, \'$[*]\' COLUMNS (id BIGINT UNSIGNED PATH \'$\')) exact))'
        : `v.entry_id<>? ${can_manage_legal ? '' : 'AND e.kind=\'story\''}`} LIMIT 1`, [... parameters, input.kind === 'attachment' ? JSON.stringify(idsOnly) : input.id])
    cloud_draft_references = drafts.length > 0
  }
  const frozen = input.kind === 'story' ? await frozen_policy_versions(input.id, can_manage_legal) : 0
  return { targets, sources: [... sources.values()], cloud_draft_references,
    ... (frozen ? { frozen_policy_versions: frozen } : {}) }
}

async function frozen_policy_versions(entry_id: number, can_manage_legal: boolean) {
  const [[row]] = await db.execute<RowDataPacket[]>(`SELECT COUNT(DISTINCT r.version_id) total
    FROM content_references r JOIN policy_version_settings ps ON ps.version_id=r.version_id JOIN content_versions v ON v.id=r.version_id
    WHERE r.scheme='story' AND r.target_entry_id=? ${can_manage_legal ? '' : `AND ${effective_content_version('v')}`}`, [entry_id])
  return Number(row?.total ?? 0)
}
