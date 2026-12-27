import type { AuthUser } from '@server/types/auth'
import type { ReferenceEditorRequest, ReferenceEditorTarget } from '@stupig/stml/reference-editor-types'
import type { RowDataPacket } from 'mysql2/promise'
import { ApiError } from '@server/errors/ApiError'
import { db } from '@server/lib/db'
import { attachment_object_url } from '@server/services/content-attachments.service'
import { content_name_key } from '@shared/content-reference'
import { attachment_mime_type } from '@shared/content/attachment-path'
import { content_kinds } from '@shared/content/kinds'
import { story_path } from '@shared/content/story-path'
import { has_permission } from '@shared/permissions'
import { allowsReferenceKind, hasLegalVersion, validReferenceId } from '@stupig/stml/id-references'
import { referenceLookupNameLimit } from '@stupig/stml/reference-editor-types'
import * as z from 'zod'
import { requires_original_read } from '../attachments/images/image-presentation'
import { version_path } from '../attachments/version-folders'
import { current_content_version, effective_content_version } from '../versions/selection'
import { entryReferenceKey, resolve_attachment_references, resolve_entry_references } from './targets.repository'

const identity = z.object({
  scheme: z.enum(['att', 'story', 'legal']),
  version: z.number().int().min(1).max(4_294_967_295).optional(),
  latest: z.literal(true).optional(),
})
const id = z.string().refine(validReferenceId)
export const reference_editor_input = z.strictObject({
  scope: id.nullable(),
  kind: z.enum(['story', 'legal']),
  ids: z.array(identity.extend({ id })
    .refine(ref => ref.scheme !== 'story' || ref.version === undefined)
    .refine(ref => ! ref.latest || (ref.scheme === 'legal' && ref.version === undefined))).max(256),
  names: z.array(identity.extend({ name: z.string().max(referenceLookupNameLimit), search: z.boolean().optional(), entryId: id.optional() })
    .refine(ref => ! ref.latest || (ref.scheme === 'legal' && ref.version === undefined && ! ref.search))).max(128)
    .refine(names => names.every(item => item.entryId === undefined
      || (names.length === 1 && item.scheme === 'legal' && item.search === true && item.name === '' && item.version === undefined))),
})

function editor_entry_target(ref: ReferenceEditorRequest['ids'][number], targets: Awaited<ReturnType<typeof resolve_entry_references>>): ReferenceEditorTarget | null {
  const entry = targets.get(entryReferenceKey(ref))
  if (! entry)
    return null
  return {
    ... ref,
    name: entry.title,
    policy: entry.policy,
    description: ref.scheme === 'legal' ? entry.description ?? undefined : undefined,
    key: entry.key ?? undefined,
    url: ref.scheme === 'story' ? story_path(ref.id) : `/legal/${entry.key}/${ref.version ?? 'latest'}`,
  }
}

function attachment_flags(file: Parameters<typeof requires_original_read>[0] & { is_folder: number }) {
  if (file.is_folder)
    return { image: false }
  return {
    image: !! (file.mime_type ?? attachment_mime_type(file.file_name))?.startsWith('image/'),
    ... (requires_original_read(file) ? { originalOnly: true as const } : {}),
  }
}

export async function editor_reference_targets(actor: AuthUser, input: ReferenceEditorRequest): Promise<{ ids: (ReferenceEditorTarget | null)[], names: ReferenceEditorTarget[][] }> {
  const { kind } = input
  const profile = content_kinds[kind]
  const versioned = profile.attachments === 'versioned'
  if (! has_permission(actor, profile.access, 'full'))
    throw new ApiError(403, '你没有此编辑器的使用权限')
  const privateRead = profile.privateContent && has_permission(actor, 'story_access', 'private_read')
  if (input.scope !== null) {
    const [[scope]] = await db.execute<RowDataPacket[]>('SELECT kind FROM content_entries WHERE id=?', [input.scope])
    if (scope?.kind !== kind)
      throw new ApiError(404, '编辑空间已变化')
  }
  const allowedIds = input.ids.filter(ref => allowsReferenceKind(kind, ref.scheme))
  const entryTargets = await resolve_entry_references(db, allowedIds.map(ref => ({ ... ref, suffix: '' })), kind === 'legal' ? 'managed' : undefined)
  const attachments = input.scope ? await resolve_attachment_references(db, input.scope, input.ids.flatMap(ref => ref.scheme === 'att' ? [ref.id] : [])) : new Map()
  const ids = input.ids.map((ref): ReferenceEditorTarget | null => {
    if (ref.scheme === 'att') {
      const file = attachments.get(ref.id)
      if (! file || (file.is_private && ! privateRead) || (! file.is_folder && ! file.object_key))
        return null
      const url = file.object_key && file.version ? attachment_object_url({ ... file, id: 0, reference_id: file.id, version: file.version }) : undefined
      return { ... ref, name: versioned ? version_path(file) : file.file_name, folder: !! file.is_folder, ... attachment_flags(file), private: !! file.is_private, url }
    }
    return editor_entry_target(ref, entryTargets)
  })
  const names: ReferenceEditorTarget[][] = input.names.map(() => [])
  // Preserve the original result positions even when an old document mixes kinds.
  const requests = input.names.flatMap((request, index) => allowsReferenceKind(kind, request.scheme) ? [{ ... request, index }] : [])
  if (! requests.length)
    return { ids, names }
  const entryId = requests[0]!.entryId
  const path = versioned ? 'CONCAT(IF(a.frozen_at_version IS NULL,\'current\',CONCAT(\'v\',a.frozen_at_version)),\'/\',a.file_name)' : 'a.file_name'
  // A selected policy can have more than 30 editions and different titles across editions.
  const [rows] = entryId
    ? await db.execute<RowDataPacket[]>(`SELECT 0 position,CAST(e.id AS CHAR) id,e.kind,v.title_lookup name,e.\u0060key\u0060 policy_key,v.version,
      v.id=${current_content_version('e.id')} is_current
      FROM content_entries e JOIN content_versions v ON v.entry_id=e.id
      WHERE e.id=CAST(? AS UNSIGNED) AND e.kind='legal' AND ${effective_content_version('v')}
      ORDER BY v.version DESC`, [entryId])
    : await db.execute<RowDataPacket[]>(`WITH requested AS (
    SELECT * FROM JSON_TABLE(?, '$[*]' COLUMNS (position INT PATH '$.index', kind VARCHAR(5) PATH '$.scheme',
      name VARCHAR(${referenceLookupNameLimit}) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci PATH '$.name', wanted INT UNSIGNED PATH '$.version', fuzzy TINYINT PATH '$.search')) terms
    ), matches AS (
      SELECT r.position,CAST(e.id AS CHAR) id,e.kind,v.title_lookup name,e.\u0060key\u0060 policy_key,IF(e.kind='legal' AND r.fuzzy=1,v.version,r.wanted) version,0 folder,0 private_file,
        NULL mime_type,NULL object_key,NULL original_key,NULL display_key,NULL fallback_key,0 exact_attachment
      FROM requested r JOIN content_entries e ON e.kind=r.kind
      JOIN content_versions v ON v.entry_id=e.id AND ${effective_content_version('v')} AND (v.version=r.wanted OR (r.wanted IS NULL AND v.id=${current_content_version('e.id')}))
      WHERE (r.fuzzy=1 AND (LOCATE(r.name,v.title_lookup)>0 OR (e.kind='legal' AND LOCATE(r.name,CONVERT(e.\u0060key\u0060 USING utf8mb4) COLLATE utf8mb4_unicode_ci)>0)))
        OR (COALESCE(r.fuzzy,0)=0 AND ((e.kind='legal' AND CAST(r.name AS BINARY)=e.\u0060key\u0060)
          OR (e.kind='story' AND r.name=v.title_lookup)))
      UNION ALL
      SELECT r.position,CAST(a.id AS CHAR),'att',${path},NULL,NULL,a.is_folder,a.is_private,
        a.mime_type,a.object_key,a.original_key,a.display_key,a.fallback_key,COALESCE(r.fuzzy,0)=0
      FROM requested r JOIN content_attachments a ON a.entry_id=? AND r.kind='att' AND a.file_name<>''
      WHERE (a.is_folder=1 OR a.object_key IS NOT NULL) AND (a.is_private=0 OR ?)
        AND ((r.fuzzy=1 AND LOCATE(r.name,${path} COLLATE utf8mb4_unicode_ci)>0) OR (COALESCE(r.fuzzy,0)=0 AND r.name=${path} COLLATE utf8mb4_unicode_ci))
    ) SELECT * FROM (SELECT matches.*,ROW_NUMBER() OVER (PARTITION BY position ORDER BY name,id,version DESC) ordering FROM matches) ranked
      WHERE ordering<=30 OR exact_attachment=1 ORDER BY position,ordering`, [JSON.stringify(requests), input.scope, privateRead])
  const editions: { position: number, ref: ReferenceEditorRequest['ids'][number] }[] = []
  for (const row of rows) {
    const scheme = row.kind as ReferenceEditorTarget['scheme']
    const version = row.version === null ? undefined : Number(row.version)
    const position = Number(row.position)
    const request = input.names[position]!
    // unicode_ci also matches accent variants. Keep all exact candidates until
    // the workspace's NFC, case-insensitive comparison has selected the path.
    if (scheme === 'att' && ! request.search && content_name_key(request.name) !== content_name_key(row.name))
      continue
    if (scheme === 'legal' && ! request.search && hasLegalVersion(request)) {
      editions.push({ position, ref: { scheme, id: String(row.id), version: request.version, latest: request.latest } })
      continue
    }
    const flags = scheme === 'att'
      ? attachment_flags({ file_name: row.name, is_folder: row.folder, mime_type: row.mime_type, object_key: row.object_key,
          original_key: row.original_key, display_key: row.display_key, fallback_key: row.fallback_key })
      : {}
    names[position]!.push({ scheme, id: String(row.id), name: String(row.name), version, ... flags,
      ... (entryId ? { current: !! row.is_current } : {}),
      key: row.policy_key ?? undefined, folder: !! row.folder, private: !! row.private_file,
      url: scheme === 'story' ? story_path(row.id) : scheme === 'legal' ? `/legal/${row.policy_key}/${version ?? 'latest'}` : undefined })
  }
  // A completed policy path needs the same card data as an ID, including the
  // effective edition behind /latest. Picker searches only need the summaries.
  if (editions.length) {
    const targets = await resolve_entry_references(db, editions.map(({ ref }) => ({ ... ref, suffix: '' })), 'managed')
    for (const { position, ref } of editions) {
      const target = editor_entry_target(ref, targets)
      if (target && target.key === input.names[position]!.name)
        names[position]!.push(target)
    }
  }
  return { ids, names }
}
