import type { MigrationCatalog } from '@stupig/stml/markdown-migration-audit'
import type { Connection, RowDataPacket } from 'mysql2/promise'
/* eslint-disable perfectionist/sort-imports -- Frozen cutover bundles depend on this import order. */
import { parseArchive } from '../../../packages/stml/src/core.cutover-20261130.ts'
import { auditArchiveMigration } from '@stupig/stml/markdown-migration-audit'
import { parseArchiveReference, validArchiveAttachmentSegment, validArchiveTitle } from '@stupig/stml/references'
import { legacyArchiveFacts } from './legacy-audit.ts'
import { convertLegacyArchive } from './legacy-dry-run.ts'
import { readLegacyFrontMatter } from './legacy-front-matter.ts'
import { auditPermissionProjection } from './permission-audit.ts'
/* eslint-enable perfectionist/sort-imports */

export interface Published extends RowDataPacket { id: string, title: string, cover: string, markdown: string, label: string, cover_label: string, revision: number }
export interface Draft extends RowDataPacket {
  id: string
  story_id: string | null
  markdown: string
  unpublished_changes: number
  draft_revision: string
  published_main_revision: number | null
  lease_epoch: string
  lease_active: number
}
export interface Attachment extends RowDataPacket {
  id: string
  story_id: string | null
  file_name: string
  parent_id: string | null
  is_folder: number
  is_private: number
}

type Severity = 'warning' | 'blocked'
interface Finding { code: string, severity: Severity, count: number }

export interface ArchiveSnapshot {
  readAt: string
  published: Published[]
  drafts: Draft[]
  attachments: Attachment[]
}

export async function readArchiveRows(db: Pick<Connection, 'execute'>, readAt: string, lock = false): Promise<ArchiveSnapshot> {
  const ending = lock ? ' FOR UPDATE' : ''
  const [published] = await db.execute<Published[]>(`SELECT CAST(id AS CHAR) AS id, title, cover, cover_label, label, markdown, revision FROM content_stories ORDER BY content_stories.id${ending}`)
  const [drafts] = await db.execute<Draft[]>(`SELECT id, CAST(story_id AS CHAR) AS story_id, markdown, unpublished_changes,
    CAST(draft_revision AS CHAR) AS draft_revision, published_main_revision, CAST(lease_epoch AS CHAR) AS lease_epoch,
    (lease_actor_id IS NOT NULL OR lease_session_id IS NOT NULL OR lease_page_id IS NOT NULL OR lease_token_hash IS NOT NULL
      OR lease_until IS NOT NULL OR last_command_seq <> 0 OR last_command_hash IS NOT NULL OR last_command_result IS NOT NULL) AS lease_active
    FROM content_story_drafts ORDER BY id${ending}`)
  const [attachments] = await db.execute<Attachment[]>(`SELECT CAST(id AS CHAR) AS id, CAST(story_id AS CHAR) AS story_id, file_name,
    CAST(parent_id AS CHAR) AS parent_id, is_folder, is_private FROM content_story_attachments ORDER BY content_story_attachments.story_id, content_story_attachments.id${ending}`)
  return { readAt, published, drafts, attachments }
}

function nameKey(name: string) {
  return name.normalize('NFC').toLowerCase()
}

function collisionGroups<T>(entries: readonly T[], key: (entry: T) => string) {
  const groups = new Map<string, T[]>()
  for (const entry of entries) {
    const value = key(entry)
    const group = groups.get(value)
    if (group)
      group.push(entry)
    else
      groups.set(value, [entry])
  }
  return [... groups.values()].filter(group => group.length > 1)
}

function addFinding(findings: Finding[], severity: Severity, code: string, count = 1) {
  const previous = findings.find(item => item.code === code && item.severity === severity)
  if (previous)
    previous.count += count
  else
    findings.push({ severity, code, count })
}

export function assessSnapshot(snapshot: ArchiveSnapshot, candidates?: Map<string, string>, resolverIntegrated = false) {
  const { published, drafts, attachments } = snapshot
  // The workspace's synthetic root is an index record, not a named resource.
  const resources = attachments.filter(row => row.parent_id !== '0' || row.file_name)
  const invalidTitles = published.filter(row => ! validArchiveTitle(row.title)).map(row => row.id)
  const invalidAttachments = resources.filter(row => ! row.file_name.split('/').every(validArchiveAttachmentSegment)).map(row => row.id)
  const titleCollisions = collisionGroups(published, row => nameKey(row.title)).map(group => group.map(row => row.id))
  const attachmentCollisions = collisionGroups(resources, row => `${row.story_id ?? ''}\u0000${nameKey(row.file_name)}`).map(group => group.map(row => row.id))
  const publishedTitles = Map.groupBy(published, row => nameKey(row.title))
  const draftTitleCollisions = drafts.flatMap((row) => {
    const title = readLegacyFrontMatter(row.markdown).fields.get('title')
    if (! title || ! validArchiveTitle(title))
      return []
    const conflicts = (publishedTitles.get(nameKey(title)) ?? []).filter(story => story.id !== row.story_id).map(story => story.id)
    return conflicts.length ? [{ draftId: row.id, publishedIds: conflicts }] : []
  })

  const stories = published.map(({ id, title }) => ({ id, title }))
  const scoped = Map.groupBy(resources, row => row.story_id)
  const documents = [
    ... published.map(row => ({ ... row, kind: 'published' as const, scope: row.id })),
    ... drafts.map(row => ({ id: row.id, markdown: row.markdown, kind: 'draft' as const, scope: row.story_id, changed: !! row.unpublished_changes })),
  ]
  const draftNaming: string[] = []
  const rows = documents.map((row) => {
    const findings: Finding[] = []
    const attachmentsInStory = row.scope === null ? [] : scoped.get(row.scope) ?? []
    const catalog: MigrationCatalog = {
      stories,
      attachments: attachmentsInStory.map(item => ({
        id: item.id, path: item.file_name, isFolder: !! item.is_folder, isPrivate: !! item.is_private,
      })),
    }
    let candidate = false
    let privateContentProjectionVerified = false
    let permissionProjection: ReturnType<typeof auditPermissionProjection> | undefined
    let counts: Record<string, number> | undefined
    const frontMatter = readLegacyFrontMatter(row.markdown)
    const title = frontMatter.fields.get('title')
    if (row.kind === 'draft' && title?.trim() && ! validArchiveTitle(title))
      draftNaming.push(row.id)
    const emptyDraft = row.kind === 'draft' && ! title?.trim() && ! row.markdown.slice(frontMatter.bodyFrom).trim()
    if (emptyDraft)
      addFinding(findings, 'warning', 'draft_empty_template')
    if (row.markdown.includes('THIS IS A GOOD')) {
      addFinding(findings, 'blocked', 'protected_author_content')
      return { kind: row.kind, id: row.id, storyId: row.scope, draftHasChanges: row.kind === 'draft' ? row.changed : undefined, emptyDraft, candidate, privateContentProjectionVerified, counts, permissionProjection, findings }
    }
    if (emptyDraft && frontMatter.valid && [... frontMatter.fields.values()].every(value => ! value)) {
      candidates?.set(`${row.kind}:${row.id}`, '---\ntitle: ""\n---\n')
      return { kind: row.kind, id: row.id, storyId: row.scope, draftHasChanges: row.changed, emptyDraft, candidate: true, privateContentProjectionVerified: true, counts, permissionProjection, findings }
    }
    try {
      const legacy = legacyArchiveFacts(row.markdown, catalog, row.kind === 'published' ? row.cover : undefined)
      counts = { legacyReferences: legacy.references.length, legacyPrivateRegions: legacy.privateRegions, legacyPublicReferences: legacy.publicReferences.length }
      const converted = convertLegacyArchive(row.markdown)
      privateContentProjectionVerified = converted.publicProjectionVerified
      for (const finding of converted.issues)
        addFinding(findings, finding.severity, finding.code)
      if (converted.source !== null) {
        candidate = true
        const document = parseArchive(converted.source)
        for (const diagnostic of document.diagnostics)
          addFinding(findings, diagnostic.severity === 'error' ? 'blocked' : 'warning', `html_${diagnostic.source}_${diagnostic.severity}`)
        const audit = auditArchiveMigration(document, legacy, catalog)
        counts.htmlReferences = audit.htmlReferences
        counts.htmlRedactions = audit.htmlRedactions
        counts.htmlPublicReferences = audit.htmlPublicReferences
        counts.publicPrivateReferencesWithRedaction = audit.publicPrivateReferencesWithRedaction
        counts.publicPrivateReferencesWithoutRedaction = audit.publicPrivateReferencesWithoutRedaction
        permissionProjection = auditPermissionProjection(document, catalog, converted.source)
        for (const issue of audit.issues) {
          const testedResolver = resolverIntegrated && issue.code === 'public-private-attachment-resolver-required'
            && permissionProjection.checked && ! permissionProjection.mismatches && ! permissionProjection.privateRouteLeaks
          addFinding(findings, testedResolver ? 'warning' : issue.severity, issue.code, issue.count)
        }
        if (! permissionProjection.checked)
          addFinding(findings, 'blocked', 'permission_projection_unavailable')
        if (permissionProjection.mismatches)
          addFinding(findings, 'blocked', 'permission_projection_mismatch', permissionProjection.mismatches)
        if (permissionProjection.privateRouteLeaks)
          addFinding(findings, 'blocked', 'permission_projection_private_route_or_metadata', permissionProjection.privateRouteLeaks)
        if (row.kind === 'published') {
          if (document.meta?.title && nameKey(document.meta.title) !== nameKey(row.title))
            addFinding(findings, 'blocked', 'stored_title_changed')
          if (row.cover) {
            const nextCover = document.meta?.cover ?? ''
            const local = catalog.attachments.some(item => ! item.isFolder && nameKey(item.path) === nameKey(row.cover))
            const sameCover = local ? parseArchiveReference(nextCover)?.key === `att://${nameKey(row.cover)}` : nextCover === row.cover
            if (! sameCover)
              addFinding(findings, 'blocked', 'stored_cover_changed')
          }
        }
        if (! findings.some(issue => issue.severity === 'blocked'))
          candidates?.set(`${row.kind}:${row.id}`, converted.source)
      }
      else {
        addFinding(findings, 'blocked', 'no_html_candidate')
      }
    }
    catch {
      // Parser and driver exceptions can contain document text. Only emit a code.
      addFinding(findings, 'blocked', 'document_audit_failed')
    }
    return { kind: row.kind, id: row.id, storyId: row.scope, draftHasChanges: row.kind === 'draft' ? row.changed : undefined, emptyDraft, candidate, privateContentProjectionVerified, counts, permissionProjection, findings }
  })
  const projected = rows.flatMap(row => row.permissionProjection ? [row.permissionProjection] : [])
  const sum = (metric: Exclude<keyof ReturnType<typeof auditPermissionProjection>, 'checked'>) => projected.reduce((total, result) => total + result[metric], 0)
  return {
    environment: 'development', readAtUtc: snapshot.readAt, readOnly: true,
    inventory: { published: published.length, drafts: drafts.length, attachmentRows: attachments.length, namedAttachments: resources.length },
    naming: { invalidTitles, invalidDraftTitles: draftNaming, invalidAttachments, titleCollisions, draftTitleCollisions, attachmentCollisions },
    permissionProjection: {
      method: 'in_memory_with_synthetic_attachment_urls', endpointWiringVerified: false,
      checkedDocuments: projected.filter(result => result.checked).length,
      unavailableDocuments: projected.filter(result => ! result.checked).length,
      expectedRedactions: sum('expectedRedactions'), verifiedRedactions: sum('verifiedRedactions'),
      expectedDenials: sum('expectedDenials'), verifiedDenials: sum('verifiedDenials'),
      expectedPrivateRegions: sum('expectedPrivateRegions'), verifiedPrivateRegions: sum('verifiedPrivateRegions'),
      mismatches: sum('mismatches'), privateRouteLeaks: sum('privateRouteLeaks'),
    },
    documents: rows,
  }
}
