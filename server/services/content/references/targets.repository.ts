import type { ContentKind } from '@shared/content/kinds'
import type { ArchiveDocument } from '@stupig/stml'
import type { IdReference } from '@stupig/stml/id-references'
import type { ArchiveDiagnosticCode } from '@stupig/stml/lint-codes'
import type { ReferenceEditorTarget } from '@stupig/stml/reference-editor-types'
import type { ReferenceOccurrence } from '@stupig/stml/reference-occurrences'
import type { Connection, RowDataPacket } from 'mysql2/promise'
import { ApiError } from '@server/errors/ApiError'
import { content_kinds } from '@shared/content/kinds'
import { attachment_reference_issue, collect_id_references } from '@shared/content/references/id-targets'
import { coverAccessMessages, formatIdReference, parseIdReference } from '@stupig/stml/id-references'
import { archiveLintMessage } from '@stupig/stml/lint-codes'
import { applyReferenceChanges, encodeReferenceReplacement, referenceOccurrences } from '@stupig/stml/reference-occurrences'
import { parseArchiveReference } from '@stupig/stml/references'
import { requires_original_read } from '../attachments/images/image-presentation'
import { attachment_identity } from '../attachments/object-identity'
import { current_content_version, effective_content_version } from '../versions/selection'

type Executor = Pick<Connection, 'execute'>

interface EntryTarget extends RowDataPacket {
  id: string
  kind: ContentKind
  title: string
  description?: string | null
  policy?: ReferenceEditorTarget['policy']
  key: string | null
  requested_version: number | null
  version_id: string
}

interface AttachmentTarget extends RowDataPacket {
  id: string
  file_name: string
  is_folder: number
  is_private: number
  mime_type: string | null
  object_key: string | null
  original_key: string | null
  display_key: string | null
  fallback_key: string | null
  version: string | null
  storage_bucket: 'public' | 'private'
  oss_version_id: string | null
  link_version_seed: number
}

export function entryReferenceKey(ref: Pick<IdReference, 'scheme' | 'id' | 'version'>) {
  return `${ref.scheme}/${ref.id}/${ref.version ?? ''}`
}

export async function resolve_entry_references(c: Executor, references: readonly IdReference[], cards?: 'public' | 'managed') {
  const requested = [... new Map(references.filter(ref => ref.scheme !== 'att').map(ref => [entryReferenceKey(ref), ref])).values()]
  if (! requested.length)
    return new Map<string, EntryTarget>()
  const managed = cards === 'managed'
  const details = cards ? `,v.version,v.effective_at, v.id=${current_content_version('e.id')} is_current` : ''
  const management = managed
    ? `,p.kind policy_kind,
    EXISTS(SELECT 1 FROM content_versions d WHERE d.entry_id=e.id AND d.draft_slot=1) editing,
    (SELECT MIN(s.effective_at) FROM content_versions s WHERE s.entry_id=e.id AND s.cancelled_at IS NULL AND s.effective_at>UTC_TIMESTAMP(6)) scheduled`
    : ''
  const [rows] = await c.execute<EntryTarget[]>(`SELECT CAST(e.id AS CHAR) id,e.kind,e.\u0060key\u0060,v.title_lookup title,v.metadata->>'$.description' description,
    requested.version requested_version,CAST(v.id AS CHAR) version_id${details}${management}
    FROM JSON_TABLE(?, '$[*]' COLUMNS (id BIGINT UNSIGNED PATH '$.id', kind VARCHAR(5) PATH '$.scheme', version INT UNSIGNED PATH '$.version')) requested
    JOIN content_entries e ON e.id=requested.id AND e.kind=requested.kind
    ${managed ? 'LEFT JOIN policies p ON p.entry_id=e.id' : ''}
    JOIN content_versions v ON v.entry_id=e.id AND ${effective_content_version('v')}
      AND (v.version=requested.version OR (requested.version IS NULL AND v.id=${current_content_version('e.id')}))`, [JSON.stringify(requested)])
  for (const row of rows) {
    if (cards && row.kind === 'legal' && row.effective_at) {
      row.policy = {
        version: row.version, current: !! row.is_current, effective_at: row.effective_at.toISOString(),
        ... (managed ? { kind: row.policy_kind, editing: !! row.editing, scheduled: row.scheduled?.toISOString() } : {}),
      }
    }
  }
  return new Map(rows.map(row => [entryReferenceKey({ scheme: row.kind, id: row.id, version: row.requested_version ?? undefined }), row]))
}

export async function resolve_attachment_references(c: Executor, scope: string, ids: readonly string[]) {
  if (! ids.length)
    return new Map<string, AttachmentTarget>()
  const [rows] = await c.execute<AttachmentTarget[]>(`SELECT CAST(a.id AS CHAR) id,a.file_name,a.frozen_at_version,a.is_folder,a.is_private,a.mime_type,a.object_key,a.version,
    a.original_key,a.display_key,a.fallback_key,a.storage_bucket,a.oss_version_id,a.link_version_seed
    FROM JSON_TABLE(?, '$[*]' COLUMNS (id BIGINT UNSIGNED PATH '$')) requested
    JOIN content_attachments a ON a.id=requested.id AND a.entry_id=? AND a.file_name<>''`, [JSON.stringify([... new Set(ids)]), scope])
  return new Map(rows.map(row => [row.id, row]))
}

function referenceProblem(phase: ReferenceValidationContext['phase'], occurrence: ReferenceOccurrence, code: ArchiveDiagnosticCode, message: string): [] {
  if (phase === 'draft')
    return []
  return throwReferenceProblem(occurrence, code, message)
}

function throwReferenceProblem(occurrence: ReferenceOccurrence, code: ArchiveDiagnosticCode, message: string): never {
  throw new ApiError(400, archiveLintMessage({ code, message }), { code: 'STML_DIAGNOSTIC', details: { from: occurrence.value.from } })
}

export function read_id_references(source: string, document: ArchiveDocument, kind: ContentKind, phase: ReferenceValidationContext['phase'] = 'publish') {
  return collect_id_references(source, document, kind, phase === 'draft'
    ? undefined
    : {
        restore: phase === 'restore',
        reject: throwReferenceProblem,
      })
}

export type ReferenceValidationContext
  = | { kind: ContentKind, phase: 'draft' | 'restore', privateRead: boolean, inventory?: never }
    | { kind: 'story', phase: 'publish', privateRead: boolean, inventory?: never }
    | { kind: 'legal', phase: 'publish', privateRead: false, inventory: readonly RowDataPacket[] }

export async function validate_id_references(c: Executor, scope: string, source: string, document: ArchiveDocument,
  options: ReferenceValidationContext) {
  if (options.kind === 'legal' && options.phase === 'publish' && ! Array.isArray(options.inventory))
    throw new TypeError('协议发布缺少附件快照')
  const items = read_id_references(source, document, options.kind, options.phase)
  const self = (ref: IdReference) => options.kind === 'story' && options.phase !== 'restore' && ref.scheme === 'story' && ref.id === String(scope)
  const [entries, attachments] = await Promise.all([
    resolve_entry_references(c, items.flatMap(({ ref }) => self(ref) ? [] : [ref]), options.kind === 'legal' && options.phase === 'publish' ? 'managed' : undefined),
    resolve_attachment_references(c, scope, items.flatMap(({ ref }) => ref.scheme === 'att' ? [ref.id] : [])),
  ])
  const references = items.flatMap(({ occurrence, ref }) => {
    const entry = entries.get(entryReferenceKey(ref))
    const file = ref.scheme === 'att' ? attachments.get(ref.id) : undefined
    if (ref.scheme === 'att') {
      const issue = file && attachment_reference_issue(occurrence, options.kind, {
        folder: !! file.is_folder, name: file.file_name, mime: file.mime_type, private: !! file.is_private, originalOnly: requires_original_read(file),
      }, options.phase === 'restore')
      if (options.privateRead && issue === 'privateCover')
        return referenceProblem(options.phase, occurrence, 'SE15', coverAccessMessages.privateCover)
      if (issue === 'originalCover')
        return referenceProblem(options.phase, occurrence, 'E46', coverAccessMessages.originalCover)
      if (issue === 'LE14')
        return referenceProblem(options.phase, occurrence, issue, '目录请使用 file-card 或不带文字的 link-card')
      if (! file || issue || (! file.is_folder && ! file.object_key) || (file.is_private && (! options.privateRead || ! content_kinds[options.kind].privateContent)))
        return referenceProblem(options.phase, occurrence, 'E46', '附件已失效、不可访问或不适用于此位置')
    }
    else if (self(ref)) {
      return referenceProblem(options.phase, occurrence, 'SE16', '不允许自我引用')
    }
    else if (! entry) {
      return referenceProblem(options.phase, occurrence, 'E47', '引用目标或指定版本已不可用，请核对引用')
    }
    return [{ occurrence, ref, entry, file }]
  })
  // Group by actual ancestors. The signed path remains relative, even when
  // the editor switches its display prefix from current to a version.
  const inventoryById = new Map(options.inventory?.map(row => [String(row.id), row]))
  const directoryEvidence = new Map<string, RowDataPacket[]>()
  if (options.inventory) {
    for (const member of options.inventory) {
      if (member.is_folder)
        continue
      let parent = inventoryById.get(String(member.parent_id))
      while (parent?.file_name) {
        const key = String(parent.id)
        const group = directoryEvidence.get(key)
        if (group)
          group.push(member)
        else
          directoryEvidence.set(key, [member])
        parent = inventoryById.get(String(parent.parent_id))
      }
    }
  }
  const signedTargets = options.inventory
    ? references.map(({ file, entry, ref, occurrence }) => {
        if (! file)
          return [entry!.id, ref.version === undefined ? null : entry!.version_id]
        const members = file.is_folder
          ? (occurrence.context === 'directory' ? directoryEvidence.get(file.id) ?? [] : [])
          : [inventoryById.get(file.id)!]
        const identities = members.map(attachment_identity)
        if (identities.some(identity => ! identity))
          referenceProblem('publish', occurrence, 'LE15', file.is_folder ? '引用目录含有尚未就绪的附件' : '引用的附件尚未就绪')
        return [file.id, file.file_name, identities]
      })
    : []
  return { references, entries, signedTargets, directoryEvidence }
}

export type ValidatedIdReferences = Awaited<ReturnType<typeof validate_id_references>>

interface HistoricalBinding extends RowDataPacket {
  source_from: number
  source_to: number
  scheme: string
  destination: string
  target_entry_id: string | null
  target_version_id: string | null
  attachment_id: string | null
  target_key: string | null
  target_number: number | null
  target_kind: string | null
  attachment_entry: string | null
}

export async function historical_reference_bindings(c: Executor, versionId: string) {
  const [bindings] = await c.execute<HistoricalBinding[]>(`SELECT r.source_from,r.source_to,r.scheme,r.destination,
    CAST(r.target_entry_id AS CHAR) target_entry_id,CAST(r.target_version_id AS CHAR) target_version_id,CAST(r.attachment_id AS CHAR) attachment_id,
    e.kind target_kind,e.\u0060key\u0060 target_key,v.version target_number,CAST(a.entry_id AS CHAR) attachment_entry
    FROM content_references r LEFT JOIN content_entries e ON e.id=r.target_entry_id
    LEFT JOIN content_versions v ON v.id=r.target_version_id AND v.entry_id=r.target_entry_id
    LEFT JOIN content_attachments a ON a.id=r.attachment_id WHERE r.version_id=? ORDER BY r.source_from,r.source_to`, [versionId])
  return new Map(bindings.map(binding => [`${binding.source_from}:${binding.source_to}`, binding]))
}

export function verify_historical_reference(occurrence: ReferenceOccurrence, binding: HistoricalBinding | undefined, scope: string): IdReference | null {
  const ref = parseArchiveReference(occurrence.destination)
  if (! ref || ! binding || binding.scheme !== ref.scheme || binding.destination !== occurrence.destination)
    return null
  const id = ref.scheme === 'att' ? binding.attachment_id : binding.target_entry_id
  const wrongOwner = ref.scheme === 'att'
    ? binding.attachment_entry !== null && binding.attachment_entry !== scope
    : binding.target_kind !== null && binding.target_kind !== ref.scheme
  const wrongLegalKey = ref.scheme === 'legal' && binding.target_key !== null && binding.target_key !== ref.policyKey
  const wrongEdition = ref.scheme === 'legal' && ref.version !== undefined && (! binding.target_version_id || (binding.target_number !== null && binding.target_number !== ref.version))
  if (! id || wrongOwner || wrongLegalKey || wrongEdition)
    return null
  return { scheme: ref.scheme, id, suffix: ref.suffix, version: ref.scheme === 'legal' ? ref.version : undefined }
}

export async function version_source_for_editing(c: Executor, versionId: string, scope: string, source: string, document: ArchiveDocument) {
  const occurrences = referenceOccurrences(source, document).filter(item => ! parseIdReference(item.destination))
  if (! occurrences.length)
    return source
  const bindings = await historical_reference_bindings(c, versionId)
  return applyReferenceChanges(source, occurrences.flatMap((occurrence) => {
    const ref = verify_historical_reference(occurrence, bindings.get(`${occurrence.from}:${occurrence.to}`), scope)
    // An unprovable legacy reference remains visible but cannot be bound by name.
    if (! ref)
      return []
    return [{ ... occurrence, insert: encodeReferenceReplacement(source, occurrence, formatIdReference(ref)) }]
  }))
}
