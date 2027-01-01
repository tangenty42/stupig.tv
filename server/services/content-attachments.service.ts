import type { StorageBucket } from '@server/lib/storage'
import type { ContentHtmlNode } from '@shared/content-html-view'
import type { ContentAttachment } from '@shared/types/content'

import type { Connection, RowDataPacket } from 'mysql2/promise'

import { createHash } from 'node:crypto'

import { db } from '@server/lib/db'

import { content_name_key } from '@shared/content-reference'

import { attachment_mime_type, attachment_redaction_path, compare_attachment_names } from '@shared/content/attachment-path'
import { parseIdReference } from '@stupig/stml/id-references'
import { attachment_owned_object_keys } from './content/attachments/attachment-objects'
import { image_presentation, requires_original_read } from './content/attachments/images/image-presentation'
import { version_path } from './content/attachments/version-folders'

/**
 * The pool or a transaction connection. Structure changes run their
 * read-check-write sequence on one connection so a half-applied batch (the
 * two-phase move rename can fail between its loops) rolls back instead of
 * leaving `.mvtmp-` rows behind.
 */
export type DbExecutor = Connection

// The rows are the source of truth for attachment display state; the OSS
// object is addressed only through object_key, so rename/move are pure row
// updates. New keys are immutable: uploads start at content/att/staging (or
// content/att/transfers)/<session>/<attempt>, processed images get
// content/att/images/<job>/<attempt>.<ext> and content/att/originals/<group>/<attempt>.

interface AttachmentRow extends RowDataPacket {
  parent_id?: number
  reference_id?: string
  link_version_seed?: number
  original_key?: string | null
  display_key?: string | null
  fallback_key?: string | null
  image_revision?: number
  image_metadata?: unknown
  lqip?: Buffer | null
  id: number
  entry_id: number | null
  is_folder: number
  file_name: string
  object_key: string | null
  mime_type: string | null
  file_size: number
  version: string
  is_private: number
  storage_bucket: StorageBucket
  oss_version_id?: string | null
  frozen_at_version?: number | null
}

/** Bind reads to object identity even when a replacement has the same ETag. */
export function attachment_access_version(row: Pick<AttachmentRow, 'version' | 'object_key' | 'storage_bucket' | 'is_private' | 'oss_version_id' | 'link_version_seed'>) {
  // The provider literal keeps issued URLs and cache keys stable.
  const identity = [row.version, row.object_key, row.storage_bucket, Number(row.is_private), 'aliyun', row.oss_version_id ?? '']
  if (Number(row.link_version_seed) > 0)
    identity.push(String(row.link_version_seed))
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex')
}

/** Stable same-origin entry; no expiring credentials in payloads or STML. */
export function attachment_object_url(row: Pick<AttachmentRow, 'id' | 'version' | 'object_key' | 'storage_bucket' | 'is_private' | 'oss_version_id' | 'link_version_seed' | 'reference_id'>) {
  return `/api/links/attachments/${row.reference_id ?? Number(row.id)}?version=${attachment_access_version(row)}`
}

interface AttachmentProjection {
  private_readable?: boolean
  original_readable?: boolean
  versioned?: boolean
}

function format_row(row: AttachmentRow, { private_readable = false, original_readable = false }: AttachmentProjection = {}, redaction?: AttachmentRow, is_redaction = false): ContentAttachment {
  const mime_type = row.mime_type ?? attachment_mime_type(row.file_name)
  const original_only = requires_original_read(row)
  const readable = !! row.object_key && (! row.is_private || private_readable) && (! original_only || original_readable)
  const image = readable ? image_presentation(row, private_readable) : undefined
  const public_copy = redaction && (original_readable || ! requires_original_read(redaction)) ? redaction : undefined
  const redacted_image = public_copy ? image_presentation(public_copy, false) : undefined
  return {
    ... (image ? { image } : {}),
    has_redacted: Boolean(redaction),
    is_redaction,
    ... (public_copy ? { redacted_url: attachment_object_url(public_copy), ... (redacted_image ? { redacted_image } : {}) } : {}),
    id: Number.isSafeInteger(Number(row.id)) ? Number(row.id) : undefined,
    ... (row.reference_id && ! Number.isSafeInteger(Number(row.id)) ? { reference_id: row.reference_id } : {}),
    file_name: row.file_name,
    mime_type,
    file_size: Number(row.file_size),
    is_image: (mime_type ?? '').startsWith('image/'),
    ... (original_only ? { original_only: true as const } : {}),
    url: readable ? attachment_object_url(row) : null,
    is_private: Boolean(row.is_private),
  }
}

/** Each private file's public 删减版, keyed by the private row id (see attachment_redaction_path). */
export function redaction_rows<T extends { parent_id?: number } & Pick<AttachmentRow, 'id' | 'file_name' | 'is_folder' | 'is_private' | 'object_key'>>(rows: readonly T[]) {
  const public_files = new Map(rows.filter(row => ! row.is_folder && ! row.is_private && row.object_key).map(row => [`${String(row.parent_id)}:${content_name_key(row.file_name)}`, row]))
  const twins = new Map<number, T>()
  for (const row of rows) {
    const path = ! row.is_folder && row.is_private ? attachment_redaction_path(row.file_name) : null
    const twin = path ? public_files.get(`${String(row.parent_id)}:${content_name_key(path)}`) : undefined
    if (twin)
      twins.set(Number(row.id), twin)
  }
  return twins
}

export async function list_scope_attachments(story_id: number | string, executor: DbExecutor = db, projection: AttachmentProjection = {}) {
  const [rows] = await executor.execute<AttachmentRow[]>(
    'SELECT a.*,CAST(a.id AS CHAR) reference_id FROM content_attachments a WHERE entry_id = ? AND is_folder = 0',
    [story_id],
  )
  const twins = redaction_rows(rows)
  const redaction_ids = new Set([... twins.values()].map(twin => Number(twin.id)))
  return rows
    .map(row => format_row(projection.versioned ? { ... row, file_name: version_path(row) } as AttachmentRow : row, projection, twins.get(Number(row.id)), redaction_ids.has(Number(row.id))))
    .sort((a, b) => compare_attachment_names(a.file_name, b.file_name))
}

export async function list_public_policy_attachments(entry_id: string, version_id: string, version: number, executor: DbExecutor, restricted = false) {
  const [rows] = await executor.execute<AttachmentRow[]>(`WITH RECURSIVE visible (id, expand_children) AS (
    SELECT a.id, a.is_folder AND r.directory IS NOT NULL FROM content_references r
      JOIN content_versions v ON v.id=r.version_id
      JOIN content_attachments a ON a.id=r.attachment_id AND a.entry_id=v.entry_id
      WHERE v.entry_id=? AND v.id=? AND v.version=? ${restricted ? '' : 'AND v.cancelled_at IS NULL AND v.effective_at<=UTC_TIMESTAMP(6)'}
        AND r.confidential=0 AND a.file_name<>'' AND a.is_private=0 AND a.frozen_at_version<=v.version
    UNION DISTINCT
    SELECT child.id,child.is_folder FROM visible parent JOIN content_attachments child ON child.parent_id=parent.id
      WHERE parent.expand_children AND child.entry_id=? AND child.is_private=0 AND child.frozen_at_version<=?
  ) SELECT a.*,CAST(a.id AS CHAR) reference_id FROM content_attachments a
    WHERE a.id IN (SELECT id FROM visible) ORDER BY a.id`, [entry_id, version_id, version, entry_id, version])
  const byId = new Map(rows.map(row => [String(row.id), row]))
  const members = new Map<string, Set<string>>()
  for (const row of rows) {
    row.file_name = version_path(row)
    if (row.is_folder)
      continue
    let parent = byId.get(String(row.parent_id))
    for (let depth = 0; parent && depth < rows.length; depth ++) {
      const key = String(parent.id)
      const group = members.get(key) ?? new Set<string>()
      group.add(String(row.id))
      members.set(key, group)
      parent = byId.get(String(parent.parent_id))
    }
  }
  return {
    members,
    attachments: rows.filter(row => ! row.is_folder).map((row) => {
      const attachment = format_row(row)
      const suffix = restricted ? '' : `&policy_version=${version_id}`
      const image = attachment.image && { ... attachment.image, has_original: false }
      return { ... attachment, image, url: attachment.url && attachment.url + suffix }
    }),
    folders: rows.filter(row => row.is_folder).map(row => row.file_name),
    folderTargets: new Map(rows.filter(row => row.is_folder).map(row => [row.reference_id ?? String(row.id), row.file_name])),
  }
}

export function policy_attachment_directory(nodes: readonly ContentHtmlNode[], attachments: readonly ContentAttachment[],
  targets: ReadonlyMap<string, string>, members: ReadonlyMap<string, ReadonlySet<string>>) {
  const folders = new Set<string>()
  function visit(node: ContentHtmlNode) {
    if (node.type !== 'element')
      return
    if (node.resource?.status === 'ready' && node.resource.folder)
      folders.add(node.resource.folder)
    node.children.forEach(visit)
  }
  nodes.forEach(visit)
  const paths = [... folders]
  // A displayed prefix alone must never turn a separately linked file into
  // a directory member. Both preview and public reads supply actual edges.
  const membership = new Map<string, string[]>()
  for (const [id, path] of targets) {
    if (! folders.has(path))
      continue
    for (const child of members.get(id) ?? []) {
      const ancestors = membership.get(child) ?? []
      ancestors.push(path)
      membership.set(child, ancestors)
    }
  }
  const files = attachments.flatMap((file) => {
    const ancestors = membership.get(file.reference_id ?? String(file.id))
    return file.url && ancestors ? [{ name: file.file_name, url: file.url, size: file.file_size, ancestors }] : []
  })
  return { folders: paths, files }
}

/** Every object key owned by a story (delete_story collects before removing rows). */
export async function get_story_object_keys(story_id: number, executor: DbExecutor = db) {
  const [rows] = await executor.execute<AttachmentRow[]>(
    'SELECT object_key, original_key, display_key, fallback_key, storage_bucket FROM content_attachments WHERE entry_id = ? AND is_folder = 0',
    [story_id],
  )
  return rows.flatMap(row => attachment_owned_object_keys(row).map(key => ({ bucket: row.storage_bucket, key, provider: 'aliyun' as const })))
}

/** Raw file rows for server-side object identity and publication checks. */
export async function list_scope_file_rows(story_id: number, file_names: string[], executor: DbExecutor = db) {
  if (! file_names.length)
    return []
  const placeholders = file_names.map(() => '?').join(',')
  const [rows] = await executor.execute<AttachmentRow[]>(
    `SELECT * FROM content_attachments WHERE entry_id = ? AND file_name IN (${placeholders}) AND is_folder = 0`,
    [story_id, ... file_names],
  )
  return rows
}

/** Removes attachments in the deletion transaction before deleting the story row. */
export async function delete_story_attachment_rows(story_id: number, executor: DbExecutor = db) {
  await executor.execute(
    'DELETE FROM content_attachments WHERE entry_id = ?',
    [story_id],
  )
}

/** Cover reads and change detection use only the named attachment's public representation. */
type CoverRow = Pick<AttachmentRow, 'id' | 'file_name' | 'object_key' | 'version' | 'storage_bucket' | 'oss_version_id' | 'is_private'> & Partial<AttachmentRow>

function cover_attachment(file_name: string, rows: CoverRow[]) {
  const row = rows.find(row => content_name_key(row.file_name) === content_name_key(file_name) && ! row.is_folder && row.object_key)
  if (! row)
    return null
  const file = row.is_private
    ? redaction_rows(rows.map(item => ({ ... item, is_folder: Number(item.is_folder ?? 0) }))).get(Number(row.id))
    : row
  return file && ! requires_original_read(file) ? file : null
}

export function attachment_cover_url(file_name: string, rows: CoverRow[]) {
  const row = cover_attachment(file_name, rows)
  return row ? attachment_object_url(row) : null
}

/** Public cover projections, keyed `story_id:file_name`; never expose normal private metadata. */
export async function list_cover_presentations(covers: { story_id: number, file_name: string }[], executor: DbExecutor = db) {
  const urls = new Map<string, { url: string, image: ContentAttachment['image'], file_name: string, version: string }>()
  if (! covers.length)
    return urls
  const stable = covers.flatMap((cover) => {
    const ref = parseIdReference(cover.file_name)
    return ref?.scheme === 'att' ? [{ ... cover, id: ref.id }] : []
  })
  if (stable.length) {
    const [rows] = await executor.execute<(AttachmentRow & { requested: string })[]>(`SELECT a.*,CAST(a.id AS CHAR) reference_id,requested.source requested
      FROM JSON_TABLE(?, '$[*]' COLUMNS (id BIGINT UNSIGNED PATH '$.id', scope BIGINT UNSIGNED PATH '$.story_id', source VARCHAR(2048) PATH '$.file_name')) requested
      JOIN content_attachments a ON a.id=requested.id AND a.entry_id=requested.scope AND a.is_folder=0
      WHERE a.object_key IS NOT NULL AND (a.mime_type IS NULL OR a.mime_type LIKE 'image/%')`, [JSON.stringify(stable)])
    const redactions = rows.flatMap((row) => {
      const path = row.is_private && attachment_redaction_path(row.file_name)
      return path ? [{ scope: String(row.entry_id), path }] : []
    })
    const [twins] = redactions.length
      ? await executor.execute<AttachmentRow[]>(`SELECT a.*,CAST(a.id AS CHAR) reference_id
      FROM JSON_TABLE(?, '$[*]' COLUMNS (scope BIGINT UNSIGNED PATH '$.scope', path VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci PATH '$.path')) requested
      JOIN content_attachments a ON a.entry_id=requested.scope AND a.file_name COLLATE utf8mb4_unicode_ci=requested.path
      WHERE a.is_folder=0 AND a.is_private=0 AND a.object_key IS NOT NULL AND (a.mime_type IS NULL OR a.mime_type LIKE 'image/%')`, [JSON.stringify(redactions)])
      : [[]]
    const byPath = new Map(twins.map(row => [`${row.entry_id}:${content_name_key(row.file_name)}`, row]))
    for (const row of rows) {
      const redacted_path = row.is_private && attachment_redaction_path(row.file_name)
      const file = row.is_private ? redacted_path && byPath.get(`${row.entry_id}:${content_name_key(redacted_path)}`) : row
      if (file && ! requires_original_read(file) && (file.mime_type ?? attachment_mime_type(file.file_name))?.startsWith('image/'))
        urls.set(`${row.entry_id}:${row.requested}`, { url: attachment_object_url(file), image: image_presentation(file, false), file_name: file.file_name, version: file.version })
    }
  }
  const legacy = covers.filter(cover => ! parseIdReference(cover.file_name))
  if (! legacy.length)
    return urls
  // file_name uses binary collation; fetch the scopes before applying the same
  // Unicode identity rule used by STML and workspace names. Fetch image
  // metadata only for the matching rows, rather than for every attachment.
  const scopes = [... new Set(legacy.map(cover => cover.story_id))]
  const wanted = new Map<number, Set<string>>()
  for (const cover of legacy) {
    const names = wanted.get(cover.story_id) ?? new Set<string>()
    names.add(content_name_key(cover.file_name))
    const twin = attachment_redaction_path(cover.file_name)
    if (twin)
      names.add(content_name_key(twin))
    wanted.set(cover.story_id, names)
  }
  const [candidates] = await executor.execute<AttachmentRow[]>(
    `SELECT id, entry_id, file_name FROM content_attachments WHERE is_folder = 0 AND entry_id IN (${scopes.map(() => '?').join(', ')})`,
    scopes,
  )
  const ids = candidates.filter(row => wanted.get(Number(row.entry_id))?.has(content_name_key(row.file_name))).map(row => Number(row.id))
  if (! ids.length)
    return urls
  const [rows] = await executor.execute<AttachmentRow[]>(
    `SELECT id, entry_id, file_name, is_folder, object_key, version, storage_bucket, oss_version_id, is_private, link_version_seed,
      original_key, mime_type, display_key, fallback_key, image_revision, image_metadata, lqip
      FROM content_attachments WHERE is_folder = 0 AND id IN (${ids.map(() => '?').join(', ')})`,
    ids,
  )
  const by_story = new Map<number, AttachmentRow[]>()
  for (const row of rows) {
    const scope = Number(row.entry_id)
    const group = by_story.get(scope) ?? []
    group.push(row)
    by_story.set(scope, group)
  }
  for (const cover of legacy) {
    const row = cover_attachment(cover.file_name, by_story.get(cover.story_id) ?? [])
    if (row)
      urls.set(`${cover.story_id}:${cover.file_name}`, { url: attachment_object_url(row), image: image_presentation(row, false), file_name: row.file_name, version: row.version })
  }
  return urls
}
