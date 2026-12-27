import type { ArchiveDocument } from '@stupig/stml'
import type { Connection, RowDataPacket } from 'mysql2/promise'
import { content_name_key } from '@shared/content-reference'
import { story_html_references } from '@shared/content-story-html'
import { attachment_identity } from './attachments/object-identity'
import { current_content_version, effective_content_version } from './versions/selection'

type Executor = Pick<Connection, 'execute'>

export async function index_content_version(c: Executor, version_id: string, entry_id: string, source: string, document: ArchiveDocument, strict: boolean) {
  const occurrences = story_html_references(source, document)
  await c.execute('DELETE FROM content_references WHERE version_id=?', [version_id])
  const signedTargets: unknown[] = []
  const [files] = occurrences.some(({ ref }) => ref.scheme === 'att')
    ? await c.execute<RowDataPacket[]>(`SELECT CAST(id AS CHAR) id,file_name,is_folder,is_private,object_key,version,oss_version_id,storage_provider,storage_bucket,file_size,
      mime_type,original_key,display_key,fallback_key,image_metadata FROM content_attachments WHERE entry_id=? ORDER BY id`, [entry_id])
    : [[]]
  const attachmentPaths = new Map(files.map(file => [content_name_key(file.file_name), file]))
  const titles = [... new Set(occurrences.flatMap(({ ref }) => ref.scheme === 'story' ? [ref.target] : []))]
  const storyTargets = new Map((await public_story_links(c, titles)).map(target => [content_name_key(target.title), target.id]))
  const policies = occurrences.flatMap(({ ref }) => ref.scheme === 'legal' ? [ref] : [])
  const legalTargets = new Map((await legal_reference_targets(c, policies)).map(row => [`${row.key}/${row.version ?? ''}`, row]))
  const index: (number | string | boolean | null)[][] = []
  for (const occurrence of occurrences) {
    const { ref } = occurrence
    let target_entry: string | null = null
    let target_version: string | null = null
    let attachment: string | null = null
    let directory: string | null = null
    if (ref.scheme === 'story') {
      target_entry = storyTargets.get(content_name_key(ref.target)) ?? null
    }
    else if (ref.scheme === 'legal') {
      const target = legalTargets.get(`${ref.policyKey}/${ref.version ?? ''}`)
      target_entry = target?.entry_id ?? null
      target_version = ref.version === undefined ? null : target?.version_id ?? null
    }
    else {
      const target = attachmentPaths.get(content_name_key(ref.target))
      if (target && (! strict || ! target.is_private)) {
        attachment = target.id
        directory = target.is_folder ? target.file_name : null
        const members = directory ? files.filter(file => ! file.is_folder && file.file_name.startsWith(`${directory}/`)) : [target]
        if (strict && ((occurrence.media && (target.is_folder || ! String(target.mime_type).startsWith('image/')))
          || members.some(member => ! attachment_identity(member)))) {
          throw new UnresolvedContentReference(ref.target)
        }
        signedTargets.push([attachment, members.map(attachment_identity)])
      }
    }
    if (strict && (ref.scheme === 'att' ? attachment === null : target_entry === null || (ref.scheme === 'legal' && target_version === null)))
      throw new UnresolvedContentReference(ref.target)
    if (ref.scheme !== 'att')
      signedTargets.push([target_entry, target_version])
    index.push([version_id, occurrence.from, occurrence.to, ref.scheme, occurrence.destination, target_entry, target_version, attachment,
      directory, occurrence.context, occurrence.confidential])
  }
  for (let from = 0; from < index.length; from += 128) {
    const batch = index.slice(from, from + 128)
    await c.execute(`INSERT INTO content_references (version_id,source_from,source_to,scheme,destination,
      target_entry_id,target_version_id,attachment_id,directory,context,confidential) VALUES ${batch.map(() => '(?,?,?,?,?,?,?,?,?,?,?)').join(',')}`, batch.flat())
  }
  return { references: occurrences.length, signedTargets }
}

export class UnresolvedContentReference extends Error {
  constructor(target: string) {
    super(`引用「${target}」无法解析或不允许发布`)
  }
}

export async function public_legal_links(c: Executor, references: readonly { policyKey: string, version?: number }[]) {
  return (await legal_reference_targets(c, references)).map(r => ({ key: String(r.key), version: r.version === null ? undefined : Number(r.version), title: String(r.title) }))
}

async function legal_reference_targets(c: Executor, references: readonly { policyKey: string, version?: number }[]) {
  if (! references.length)
    return []
  const [rows] = await c.execute<RowDataPacket[]>(`SELECT DISTINCT e.\`key\`, requested.version, v.metadata->>'$.title' AS title,
    CAST(e.id AS CHAR) entry_id,CAST(v.id AS CHAR) version_id
    FROM JSON_TABLE(?, '$[*]' COLUMNS (policy_key VARCHAR(48) PATH '$.policyKey', version INT UNSIGNED PATH '$.version')) requested
    JOIN content_entries e ON e.kind='legal' AND e.\`key\`=requested.policy_key
    JOIN content_versions v ON v.entry_id=e.id AND ${effective_content_version('v')}
      AND (v.version=requested.version OR (requested.version IS NULL AND v.id=${current_content_version('e.id')}))`, [JSON.stringify(references)])
  return rows
}

export async function public_story_links(c: Executor, titles: readonly string[]) {
  if (! titles.length)
    return []
  const [rows] = await c.execute<RowDataPacket[]>(`SELECT CAST(e.id AS CHAR) id,v.title_lookup title FROM content_entries e
    JOIN content_versions v ON v.id=${current_content_version('e.id')} WHERE e.kind='story'
    AND v.title_lookup IN (SELECT requested.title
      FROM JSON_TABLE(?, '$[*]' COLUMNS (title VARCHAR(120) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci PATH '$')) requested)`, [JSON.stringify(titles)])
  return rows.map(r => ({ title: String(r.title), id: String(r.id) }))
}
