import type { ArchiveDocument } from '@stupig/stml'
import type { Connection, RowDataPacket } from 'mysql2/promise'
import type { ValidatedIdReferences } from '../references/targets.repository'
import { replace_id_reference_index } from '../id-reference.repository'
import { build_stml_version } from '../stml-version'

interface SourceRevision { source: string, source_revision: string }

/** Saving again advances the draft revision, but only changed source invalidates its AST. */
export function next_source_revision(previous: SourceRevision | undefined, source: string) {
  if (! previous)
    return '1'
  return previous.source === source ? previous.source_revision : String(BigInt(previous.source_revision) + 1n)
}

interface VersionBody extends SourceRevision {
  document: ArchiveDocument
  metadata: unknown
  index: ValidatedIdReferences
  confidential: boolean
  policy_body_v1?: string
}

interface VersionAttribution {
  entry_id: string | number
  revision: number
  created_by: number | null
  updated_by: number | null
  base_id?: string | null
  restored_id?: string | null
}

interface Publication {
  version: number
  actor: number | null
  schedule?: { published_at: Date, effective_at: Date }
}

/** Retry only the version row when an optional AST fits in bytes but exceeds MySQL's JSON depth. */
async function write_stml_version(connection: Connection, body: VersionBody,
  write: (columns: (string | number | Buffer | null)[]) => Promise<unknown>, existing_id?: string) {
  const { source, source_revision, document, index } = body
  const cache = build_stml_version(source, source_revision, document)
  const metadata = JSON.stringify(body.metadata ?? null)
  function columns(cached: boolean) {
    const analysis = { confidential: body.confidential, references: index.references.length, complete: cached, policy_body_v1: body.policy_body_v1 }
    return [source, source_revision, cache.source_hash, metadata, JSON.stringify(analysis),
      cached ? cache.ast : null, cached ? cache.ast_public : null, cache.parser_version]
  }
  try {
    await write(columns(Boolean(cache.ast)))
  }
  catch (error) {
    if (! cache.ast || (error as { code?: string } | null)?.code !== 'ER_JSON_DOCUMENT_TOO_DEEP')
      throw error
    await write(columns(false))
  }
  // Read BIGINT ids on this connection before any reference insert can change LAST_INSERT_ID().
  const id = existing_id ?? String((await connection.query<RowDataPacket[]>('SELECT CAST(LAST_INSERT_ID() AS CHAR) id'))[0][0]!.id)
  await replace_id_reference_index(connection, id, index)
  return { id, source_hash: cache.source_hash }
}

/** Draft creation and publication use the same persisted body and reference bindings. */
export function insert_content_version(connection: Connection, body: VersionBody, row: VersionAttribution, publication?: Publication) {
  const schedule = publication?.schedule
  const timestamps = ! publication ? 'NULL,NULL' : schedule ? '?,?' : 'UTC_TIMESTAMP(6),UTC_TIMESTAMP(6)'
  return write_stml_version(connection, body, columns => connection.execute(`INSERT INTO content_versions
    (entry_id,version,revision,source,source_revision,source_hash,metadata,analysis,ast,ast_public,parser_version,
     created_by,updated_by,published_by,published_at,effective_at,base_version_id,restored_from)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,${timestamps},?,?)`,
  [row.entry_id, publication?.version ?? null, row.revision, ... columns, row.created_by, row.updated_by, publication?.actor ?? null,
    ... (schedule ? [schedule.published_at, schedule.effective_at] : []), row.base_id ?? null, row.restored_id ?? null]))
}

export function update_draft_version(connection: Connection, body: VersionBody, id: string, actor: number, base_id: string | null, restored_id: string | null) {
  return write_stml_version(connection, body, columns => connection.execute(`UPDATE content_versions SET source=?,source_revision=?,source_hash=?,
    metadata=?,analysis=?,ast=?,ast_public=?,parser_version=?,updated_by=?,updated_at=UTC_TIMESTAMP(6),
    revision=revision+1,restored_from=?,base_version_id=? WHERE id=? AND draft_slot=1`,
  [... columns, actor, restored_id, base_id, id]), id)
}
