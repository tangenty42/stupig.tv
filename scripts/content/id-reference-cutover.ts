import type { RowDataPacket } from 'mysql2/promise'
import type { MigrationDatabase, MigrationReadContext } from '../migration/contract'
import { ApiError } from '@server/errors/ApiError'
import { policy_body_hash } from '@server/services/content/policy-body-evidence'
import { historical_reference_bindings, validate_id_references, verify_historical_reference } from '@server/services/content/references/targets.repository'
import { build_stml_version, read_stml_version, stml_source_hash } from '@server/services/content/stml-version'
import { content_name_key } from '@shared/content-reference'
import { has_private_story_html } from '@shared/content-story-html'
import { parse_stored_policy } from '@shared/policies'
import { parseArchive } from '@stupig/stml'
import { formatIdReference, parseIdReference } from '@stupig/stml/id-references'
import { applyReferenceChanges, encodeReferenceReplacement, referenceOccurrences } from '@stupig/stml/reference-occurrences'
import { parseArchiveReference } from '@stupig/stml/references'

interface Version extends RowDataPacket {
  id: string
  entry_id: string
  kind: 'story' | 'legal'
  policy_kind: Parameters<typeof parse_stored_policy>[1] | null
  version: number | null
  source: string
  source_revision: string
  source_hash: Buffer
  policy_body: string | null
  metadata: Record<string, unknown> | null
  ast: unknown
  ast_public: unknown
  parser_version: number
}

export class CutoverIssue extends Error {
  constructor(readonly code: string, readonly at?: number) { super(code) }
}

const selection = `SELECT CAST(v.id AS CHAR) id,CAST(v.entry_id AS CHAR) entry_id,e.kind,p.kind policy_kind,v.version,v.source,
  CAST(v.source_revision AS CHAR) source_revision,v.source_hash,v.metadata,v.analysis->>'$.policy_body_v1' policy_body,
  IF(e.kind='legal' AND v.version IS NOT NULL,v.ast,NULL) ast,
  IF(e.kind='legal' AND v.version IS NOT NULL,v.ast_public,NULL) ast_public,v.parser_version
  FROM content_versions v JOIN content_entries e ON e.id=v.entry_id LEFT JOIN policies p ON p.entry_id=e.id`

export async function next_reference_versions(db: MigrationDatabase, after: string) {
  return (await db.execute<Version[]>(`${selection} WHERE v.id>? ORDER BY v.id LIMIT 8`, [after]))[0]
}

export async function lock_reference_version(db: MigrationDatabase, id: string) {
  const [[row]] = await db.execute<Version[]>(`${selection} WHERE v.id=? FOR UPDATE OF v`, [id])
  return row
}

export async function plan_reference_version(db: MigrationDatabase, row: Version) {
  if (! stml_source_hash(row.source).equals(row.source_hash))
    throw new CutoverIssue('source_hash_mismatch')
  const historical = row.kind === 'legal' && row.version !== null
  // This preflight checks existing bindings against the original cutover rules.
  const options = { kind: row.kind, lintFormatting: false, historicalReferences: true }
  const parsed = parseArchive(row.source, options)
  if (historical) {
    if (! row.policy_kind || ! row.policy_body || ! row.metadata)
      throw new CutoverIssue('policy_evidence_missing')
    const verified = (() => {
      try {
        return parse_stored_policy(row.source, row.policy_kind)
      }
      catch { throw new CutoverIssue('policy_source_cannot_be_verified') }
    })()
    if (policy_body_hash(verified.document) !== row.policy_body)
      throw new CutoverIssue('policy_evidence_changed')
    for (const [visibility, ast] of [['full', row.ast], ['public', row.ast_public]] as const) {
      const body = read_stml_version(ast, visibility, row.source_revision, row.parser_version, verified.metadata)
      if (body && policy_body_hash(body.document) !== row.policy_body)
        throw new CutoverIssue(`policy_${visibility}_cache_conflict`)
    }
  }
  const occurrences = referenceOccurrences(row.source, parsed)
  const bindings = await historical_reference_bindings(db, row.id)
  if (bindings.size !== occurrences.length)
    throw new CutoverIssue('reference_index_count_mismatch')
  const changes = []
  for (const occurrence of occurrences) {
    const binding = bindings.get(`${occurrence.from}:${occurrence.to}`)
    const stable = parseIdReference(occurrence.destination)
    if (! binding || binding.destination !== occurrence.destination)
      throw new CutoverIssue('reference_index_range_mismatch', occurrence.from)
    if (stable) {
      if (binding.scheme !== stable.scheme || (stable.scheme === 'att' ? binding.attachment_id : binding.target_entry_id) !== stable.id
        || (stable.version !== undefined && (! binding.target_version_id || binding.target_number !== stable.version))) {
        throw new CutoverIssue('stored_id_conflicts_with_index', occurrence.from)
      }
      continue
    }
    const verified = verify_historical_reference(occurrence, binding, row.entry_id)
    if (! verified)
      throw new CutoverIssue('legacy_identity_unverified', occurrence.from)
    if (historical)
      continue
    const original = parseArchiveReference(occurrence.destination)!
    // A mutable index built before this migration could have been populated by
    // name. When the journal shows reuse, the index alone cannot prove authorship.
    if (original.scheme !== 'legal') {
      const [[reuse]] = await db.execute<RowDataPacket[]>(`SELECT 1 found FROM content_reference_journals
        WHERE scope_id=? AND node_id IS NOT NULL AND node_id<>0 AND node_id<>?
        AND (from_key=? OR to_key=?) LIMIT 1`, [original.scheme === 'att' ? row.entry_id : '0', verified.id, original.key, original.key])
      if (reuse)
        throw new CutoverIssue('legacy_name_reused', occurrence.from)
    }
    changes.push({ ... occurrence, insert: encodeReferenceReplacement(row.source, occurrence, formatIdReference(verified)) })
  }
  if (historical)
    return { historical: true as const, references: occurrences.length }
  const cover = occurrences.find(item => item.context === 'cover')
  if (row.kind === 'story' && row.version !== null && typeof row.metadata?.cover === 'string' && row.metadata.cover
    && ! /^https:\/\//i.test(row.metadata.cover)) {
    const old = cover && parseArchiveReference(cover.destination)
    if (! cover || (old ? content_name_key(old.target) !== content_name_key(row.metadata.cover) : cover.destination !== row.metadata.cover))
      throw new CutoverIssue('stored_cover_conflicts_with_source', cover?.from)
  }
  const source = applyReferenceChanges(row.source, changes)
  const document = changes.length ? parseArchive(source, options) : parsed
  if (changes.length && row.version !== null && (! document.meta || ! document.structureValid || document.diagnostics.some(issue => issue.severity === 'error')))
    throw new CutoverIssue('archive_cannot_be_safely_projected')
  const index = await validate_id_references(db, row.entry_id, source, document, { kind: row.kind, phase: 'restore', privateRead: row.kind === 'story' })
  if (index.references.length !== occurrences.length)
    throw new CutoverIssue('conversion_lost_reference')
  for (const [position, { occurrence, ref }] of index.references.entries()) {
    const old = occurrences[position]!
    const previous = bindings.get(`${old.from}:${old.to}`)!
    if (old.context !== occurrence.context || old.confidential !== occurrence.confidential
      || ref.id !== (ref.scheme === 'att' ? previous.attachment_id : previous.target_entry_id)) {
      throw new CutoverIssue('conversion_changed_binding', old.from)
    }
  }
  const revision = (BigInt(row.source_revision) + BigInt(source !== row.source)).toString()
  const metadata = row.kind === 'story' && row.version !== null ? { ... row.metadata, archive: document.meta, cover: document.meta?.cover ?? '' } : row.metadata
  const cache = build_stml_version(source, revision, document)
  return { historical: false as const, index, source, revision, metadata, cache, confidential: has_private_story_html(source, document) }
}

export async function scan_reference_cutover({ db, signal }: Pick<MigrationReadContext, 'db' | 'signal'>, verify = false) {
  const counts = { stories: 0, story_drafts: 0, policy_drafts: 0, historical_policies: 0, attachments: 0, references: 0, covers: 0, converted: 0, blocked: 0 }
  const [[inventory]] = await db.execute<RowDataPacket[]>('SELECT COUNT(*) total FROM content_attachments')
  counts.attachments = Number(inventory!.total)
  const issues: { entry: string, version: string, code: string, offset?: number }[] = []
  let after = '0'
  for (;;) {
    signal.throwIfAborted()
    const rows = await next_reference_versions(db, after)
    if (! rows.length)
      return { counts, issues }
    after = rows.at(- 1)!.id
    for (const row of rows) {
      counts[row.kind === 'story' ? row.version === null ? 'story_drafts' : 'stories' : row.version === null ? 'policy_drafts' : 'historical_policies'] ++
      counts.covers += Number(Boolean(row.metadata?.cover))
      try {
        const plan = await plan_reference_version(db, row)
        counts.references += plan.historical ? plan.references : plan.index.references.length
        if (! plan.historical && plan.source !== row.source) {
          counts.converted ++
          if (verify)
            throw new CutoverIssue('legacy_reference_remains')
        }
      }
      catch (error) {
        if (! (error instanceof CutoverIssue) && ! (error instanceof ApiError))
          throw error
        counts.blocked ++
        issues.push({ entry: row.entry_id, version: row.id, code: error instanceof CutoverIssue ? error.code : 'invalid_or_unavailable_reference', offset: error instanceof CutoverIssue ? error.at : undefined })
      }
    }
  }
}
