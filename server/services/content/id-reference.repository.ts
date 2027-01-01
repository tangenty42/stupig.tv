import type { Connection } from 'mysql2/promise'
import type { ValidatedIdReferences } from './references/targets.repository'

export async function replace_id_reference_index(c: Pick<Connection, 'execute'>, versionId: string, { references }: Pick<ValidatedIdReferences, 'references'>) {
  await c.execute('DELETE FROM content_references WHERE version_id=?', [versionId])
  for (let from = 0; from < references.length; from += 128) {
    const batch = references.slice(from, from + 128)
    await c.execute(`INSERT INTO content_references (version_id,source_from,source_to,scheme,destination,
      target_entry_id,target_version_id,attachment_id,directory,context,confidential) VALUES ${batch.map(() => '(?,?,?,?,?,?,?,?,?,?,?)').join(',')}`,
    batch.flatMap(({ occurrence, ref, entry, file }) => [versionId, occurrence.from, occurrence.to, ref.scheme, occurrence.destination,
      ref.scheme === 'att' ? null : ref.id, ref.version === undefined ? null : entry?.version_id ?? null, ref.scheme === 'att' ? ref.id : null,
      file?.is_folder && occurrence.context === 'directory' ? file.file_name : null, occurrence.context, occurrence.confidential]))
  }
}
