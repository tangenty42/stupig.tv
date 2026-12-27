import type { ArchiveDocument, ArchiveMeta } from '@stupig/stml'
import type { Connection, RowDataPacket } from 'mysql2/promise'
import { ApiError } from '@server/errors/ApiError'
import { has_private_story_html } from '@shared/content-story-html'
import { replace_id_reference_index } from '../../id-reference.repository'
import { validate_id_references } from '../../references/targets.repository'
import { current_content_version } from '../../versions/selection'
import { write_stml_version } from '../../versions/write'

export const story_publication = `content_stories s JOIN content_entries e ON e.id=s.id AND e.kind='story'
  JOIN content_versions v ON v.id=${current_content_version('e.id')}`
export const story_title = 'v.title_lookup'
export const story_summary = `s.id,${story_title} AS title,v.metadata->>'$.label' AS label,v.metadata->>'$.description' AS description,
  v.metadata->>'$.cover' AS cover,NULLIF(v.metadata->>'$.cover_version','null') AS cover_version,
  v.metadata->>'$.event_precision' AS event_precision,v.metadata->'$.event_dates' AS event_dates,e.created_at,v.updated_at`

export interface StoryVersionMeta {
  archive: ArchiveMeta | null
  title: string
  label: string
  description: string
  cover: string
  cover_version: string | null
  event_precision: 'day' | 'month'
  event_dates: readonly string[]
}

export async function insert_story_version(connection: Connection, id: number, version: number, source_revision: string, source: string, metadata: StoryVersionMeta,
  document: ArchiveDocument, actor: number | null, previous?: string) {
  if (! document.meta || ! document.structureValid || document.diagnostics.some(issue => issue.severity === 'error'))
    throw new ApiError(400, '正文无法安全投影')
  const index = await validate_id_references(connection, String(id), source, document, { kind: 'story', phase: 'publish', privateRead: true })
  const confidential = has_private_story_html(source, document)
  const cover = index.references.find(item => item.occurrence.context === 'cover')?.file
  const stored = JSON.stringify({ ... metadata, cover_version: cover?.version ?? null })
  await write_stml_version(source, source_revision, document, cache => connection.execute(`INSERT INTO content_versions (entry_id,version,revision,source,source_revision,source_hash,metadata,analysis,ast,ast_public,
    parser_version,created_by,updated_by,published_by,published_at,effective_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP(6),UTC_TIMESTAMP(6))`,
  [id, version, version, source, source_revision, cache.source_hash, stored,
    JSON.stringify({ confidential, references: index.references.length, complete: Boolean(cache.ast) }),
    cache.ast, cache.ast_public, cache.parser_version, actor, actor, actor]))
  const [[row]] = await connection.query<RowDataPacket[]>('SELECT CAST(LAST_INSERT_ID() AS CHAR) id')
  const version_id = String(row!.id)
  await replace_id_reference_index(connection, version_id, index)
  if (previous) {
    await connection.execute('UPDATE content_versions SET base_version_id=? WHERE entry_id=? AND draft_slot=1 AND base_version_id=?', [version_id, id, previous])
    await connection.execute('DELETE FROM content_versions WHERE id=? AND entry_id=?', [previous, id])
  }
  return version_id
}
