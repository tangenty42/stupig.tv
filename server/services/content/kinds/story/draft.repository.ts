import type { ArchiveDocument } from '@stupig/stml'
import type { Connection, RowDataPacket } from 'mysql2/promise'
import type { DraftLeaseRow } from '../../drafts/lease.repository'
import { ApiError } from '@server/errors/ApiError'
import { has_private_story_html } from '@shared/content-story-html'
import { parseArchive } from '@stupig/stml'
import { replace_id_reference_index } from '../../id-reference.repository'
import { read_id_references, validate_id_references } from '../../references/targets.repository'
import { stml_source_hash } from '../../stml-version'
import { current_content_version } from '../../versions/selection'
import { write_stml_version } from '../../versions/write'
import { story_publication } from './story-version.repository'

export interface DraftRow extends DraftLeaseRow {
  story_id: number | null
  entry_id: string
  version_id: string
  source_revision: string
  source: string
  draft_revision: number
  namespace_revision: number
  title_revision: number
  live_namespace_revision: number | null
  live_title_revision: number
  published_main_revision: number | null
  unpublished_changes: number
  updated_at: string | Date
  last_command_seq: number
  last_command_hash: string | null
  last_command_result: unknown
}

export const story_drafts = `content_story_drafts d JOIN content_entries draft_entry ON draft_entry.id=d.entry_id AND draft_entry.kind='story'
  JOIN content_versions v ON v.entry_id=d.entry_id AND v.draft_slot=1`
export const draft_select = `SELECT d.id,d.story_id,d.namespace_revision,d.title_revision,d.published_main_revision,d.unpublished_changes,
  d.lease_epoch,d.lease_actor_id,d.lease_session_id,d.lease_page_id,d.lease_token_hash,
  d.last_command_seq,d.last_command_hash,d.last_command_result,
  CAST(d.entry_id AS CHAR) entry_id,CAST(v.id AS CHAR) version_id,
  CAST(v.source_revision AS CHAR) source_revision,v.source,v.revision draft_revision,v.updated_at,
  (SELECT s.namespace_revision FROM content_stories s WHERE s.id=d.story_id) live_namespace_revision,
  (SELECT t.revision FROM content_title_namespace t WHERE t.id=1) live_title_revision,
  UNIX_TIMESTAMP(d.lease_until) * 1000 AS until_ms FROM ${story_drafts}`

export async function write_story_draft(connection: Connection, row: DraftRow, source: string, actor?: number, base_id?: string) {
  const document = parseArchive(source, { lintFormatting: false })
  const index = await validate_id_references(connection, row.entry_id, source, document, { kind: 'story', phase: 'draft', privateRead: true })
  await replace_id_reference_index(connection, row.version_id, index)
  const revision = (BigInt(row.source_revision) + BigInt(row.source !== source)).toString()
  const sql = `UPDATE content_versions SET source=?,revision=revision+1,source_revision=?,source_hash=?,
    metadata=?,analysis=?,ast=?,ast_public=?,parser_version=?,updated_by=COALESCE(?,updated_by),
    updated_at=${actor === undefined ? 'updated_at' : 'UTC_TIMESTAMP(6)'},base_version_id=COALESCE(?,base_version_id) WHERE id=?`
  const confidential = has_private_story_html(source, document)
  return write_stml_version(source, revision, document, cache => connection.execute(sql, [
    source, revision, cache.source_hash, JSON.stringify(document.meta),
    JSON.stringify({ confidential, complete: Boolean(cache.ast), references: index.references.length }),
    cache.ast, cache.ast_public, cache.parser_version, actor ?? null, base_id ?? null, row.version_id,
  ]))
}

/** Check the publication's stored bindings without requiring its targets to still exist. */
async function verify_published_reference_index(c: Connection, publicationId: string, scope: string,
  source: string, document: ArchiveDocument) {
  const items = read_id_references(source, document, 'story', 'restore')
  const [rows] = await c.execute<RowDataPacket[]>(`SELECT r.source_from,r.source_to,r.scheme,r.destination,r.context,r.confidential,r.directory,
    CAST(r.target_entry_id AS CHAR) entry_id,CAST(r.attachment_id AS CHAR) attachment_id,CAST(r.target_version_id AS CHAR) target_version_id,
    e.kind,CAST(a.entry_id AS CHAR) attachment_owner,CAST(v.entry_id AS CHAR) version_owner,v.version
    FROM content_references r LEFT JOIN content_entries e ON e.id=r.target_entry_id
    LEFT JOIN content_attachments a ON a.id=r.attachment_id LEFT JOIN content_versions v ON v.id=r.target_version_id
    WHERE r.version_id=? ORDER BY r.source_from,r.source_to FOR SHARE`, [publicationId])
  if (rows.length !== items.length || ! items.every(({ occurrence, ref }, index) => {
    const row = rows[index]!
    return row.source_from === occurrence.from && row.source_to === occurrence.to && row.destination === occurrence.destination
      && row.scheme === ref.scheme && row.context === occurrence.context && Boolean(row.confidential) === occurrence.confidential
      && row.entry_id === (ref.scheme === 'att' ? null : ref.id) && (row.kind === null || row.kind === ref.scheme)
      && row.attachment_id === (ref.scheme === 'att' ? ref.id : null) && (row.attachment_owner === null || row.attachment_owner === scope)
      && (row.directory === null || (ref.scheme === 'att' && occurrence.context === 'directory'))
      && (ref.version === undefined
        ? row.target_version_id === null
        : row.target_version_id !== null && (row.version_owner === null || (row.version_owner === ref.id && row.version === ref.version)))
  })) {
    throw new ApiError(409, '正式版引用记录与正文不一致，请联系管理员')
  }
}

export async function reset_story_draft(connection: Connection, row: DraftRow, actor: number, title_revision: number) {
  const [[main]] = await connection.execute<RowDataPacket[]>(`SELECT v.source,v.source_hash,CAST(v.id AS CHAR) id,v.version,s.namespace_revision
    FROM ${story_publication} WHERE s.id=? AND e.id=? FOR UPDATE`, [row.story_id, row.entry_id])
  if (! main)
    throw new ApiError(409, '找不到此草稿对应的正式版，请联系管理员')
  const document = parseArchive(main.source, { lintFormatting: false, historicalReferences: true })
  if (! document.meta || ! document.structureValid || document.diagnostics.some(issue => issue.severity === 'error'))
    throw new ApiError(409, '正式版正文校验失败，请联系管理员')
  if (! stml_source_hash(main.source).equals(main.source_hash))
    throw new ApiError(409, '正式版正文摘要不一致，请联系管理员')
  await verify_published_reference_index(connection, main.id, row.entry_id, main.source, document)
  // Keep the exact published source, but only index targets still valid for an editable draft.
  await write_story_draft(connection, row, main.source, actor, main.id)
  await connection.execute(`UPDATE content_story_drafts SET published_main_revision=?,namespace_revision=?,title_revision=?,unpublished_changes=0 WHERE id=?`,
    [main.version, main.namespace_revision, title_revision, row.id])
}

export async function update_draft_navigation(connection: Connection, id: string, entry_id: string, namespace: number, title: number, hash: Buffer) {
  await connection.execute(`UPDATE content_story_drafts d SET namespace_revision=?,title_revision=?,
    unpublished_changes=NOT EXISTS (SELECT 1 FROM content_versions main WHERE main.id=${current_content_version('d.entry_id')} AND main.source_hash=?)
    WHERE d.id=? AND d.entry_id=?`, [namespace, title, hash, id, entry_id])
}
