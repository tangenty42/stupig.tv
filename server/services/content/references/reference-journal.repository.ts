import type { ContentReferenceChange } from '@shared/types/content-reference'
import type { Connection } from 'mysql2/promise'
import { content_reference_key } from '@shared/content-reference'
import { parseArchiveReference } from '@stupig/stml/references'

/** Caller holds the scope lock so the journal and the target update commit together. */
export async function append_reference_journal(connection: Connection, scope_id: number, revision: number, changes: ContentReferenceChange[]) {
  // Empty batches still advance catalog/representation freshness and occupy one batch.
  const entries = changes.length ? changes : [{ node_id: 0, from: null, to: null }]
  for (let offset = 0; offset < entries.length; offset += 500) {
    const batch = entries.slice(offset, offset + 500)
    const values = batch.flatMap((change, index) => [
      scope_id, revision, offset + index, change.node_id, change.from, change.to,
      change.from === null ? null : parseArchiveReference(change.from)?.key ?? content_reference_key(change.from),
      change.to === null ? null : parseArchiveReference(change.to)?.key ?? content_reference_key(change.to), Boolean(change.is_folder),
    ])
    await connection.execute(`INSERT INTO content_reference_journals
      (scope_id, revision, entry_index, node_id, from_ref, to_ref, from_key, to_key, is_folder)
      VALUES ${batch.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}`, values)
  }
}
