import type { ContentKind } from '@shared/content/kinds'
import type { ArchiveDocument } from '@stupig/stml'
import type { Connection, RowDataPacket } from 'mysql2/promise'
import { has_private_story_html } from '@shared/content-story-html'
import { content_kinds } from '@shared/content/kinds'
import { validate_id_references } from '../references/targets.repository'
import { insert_content_version, next_source_revision, update_draft_version } from '../versions/write'

interface DraftVersion {
  id: string
  draft_revision: number
  source: string
  source_revision: string
}

/** The caller locks the entry and verifies the base, actor and lease before writing. */
export async function save_draft_version(connection: Connection, input: {
  kind: ContentKind
  entry_id: string
  actor: number
  existing?: DraftVersion
  source: string
  document: ArchiveDocument
  metadata: unknown
  base_id: string | null
  restored_id: string | null
}) {
  const { kind, entry_id, actor, existing, document, source, metadata, base_id, restored_id } = input
  const privateRead = content_kinds[kind].privateContent
  const index = await validate_id_references(connection, entry_id, source, document, { kind, phase: 'draft', privateRead })
  const body = {
    source, source_revision: next_source_revision(existing, source), document, metadata, index,
    confidential: privateRead && has_private_story_html(source, document),
  }
  if (existing) {
    const saved = await update_draft_version(connection, body, existing.id, actor, base_id, restored_id)
    return { ... saved, revision: Number(existing.draft_revision) + 1 }
  }
  // Scheduled and cancelled versions still occupy their old draft revision.
  const [[next]] = await connection.execute<RowDataPacket[]>(
    'SELECT COALESCE(MAX(revision),0)+1 revision FROM content_versions WHERE entry_id=?', [entry_id],
  )
  const revision = Number(next!.revision)
  const saved = await insert_content_version(connection, body, { entry_id, revision, base_id, restored_id, created_by: actor, updated_by: actor })
  return { ... saved, revision }
}
