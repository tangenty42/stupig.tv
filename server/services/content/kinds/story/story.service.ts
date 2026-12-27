import type { AuthUser } from '@server/types/auth'
import type { ContentHtmlDocument, ContentHtmlView } from '@shared/content-html-view'
import type { StoryHtmlMeta } from '@shared/content-story-html'
import type { ContentStoryBody } from '@shared/types/content'
import type { ArchiveMeta } from '@stupig/stml'
import type { Connection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import type { StoryVersionMeta } from './story-version.repository'
import { createHash } from 'node:crypto'
import { ApiError } from '@server/errors/ApiError'
import { db } from '@server/lib/db'
import { log_warn } from '@server/lib/log'
import { delete_story_attachment_rows, get_story_object_keys, list_cover_presentations, list_scope_attachments } from '@server/services/content-attachments.service'
import { buildPublicContentHtmlBody, projectContentHtml } from '@shared/content-html-view'
import { content_name_key, format_story_ref } from '@shared/content-reference'
import { has_private_story_html, parse_story_html, read_story_labels, serialize_story_labels, story_lint_limits } from '@shared/content-story-html'
import { attachment_path_is_private } from '@shared/content/attachment-path'
import { referenced_attachment_keys } from '@shared/content/references/attachment-usage'
import { normalize_stml_line_endings } from '@shared/content/source'
import { has_permission } from '@shared/permissions'
import { settings } from '@shared/settings'
import { sync_resource } from '@shared/types/sync'
import { parseArchive } from '@stupig/stml'
import { parseIdReference } from '@stupig/stml/id-references'
import { archiveLintMessage } from '@stupig/stml/lint-codes'
import { referenceOccurrences } from '@stupig/stml/reference-occurrences'
import { parseArchiveReference } from '@stupig/stml/references'
import { require_workspace_actor } from '../../attachments/workspace-auth.service'
import { active_reservations, ensure_workspace_root } from '../../attachments/workspace.repository'
import { enqueue_object_retirement } from '../../object-retirement.repository'
import { lock_title_namespace, record_title_change } from '../../references/reference-history.service'
import { resolve_entry_references } from '../../references/targets.repository'
import { build_stml_version, read_stml_version } from '../../stml-version'
import { enqueue_content_refresh } from '../../sync-outbox.repository'
import { public_legal_links } from '../../version.repository'
import { repair_stml_version } from '../../versions/stml-cache-repair'
import { insert_story_version, story_publication, story_summary, story_title } from './story-version.repository'

export interface StoryTransaction {
  connection: Connection
  title: { revision: number }
  entry_id?: number
  actor_id?: number
}

interface StoryRow extends RowDataPacket {
  visit_total?: number
  id: number
  title: string
  /** Tab-separated labels. Tabs are excluded from archive label values. */
  label: string
  /** Empty description and cover values in the published metadata mean absent. */
  description: string
  cover: string
  /** Cover object's ETag; null for external covers or unwritten rows. */
  cover_version: string | null
  event_precision: 'day' | 'month'
  /** Empty JSON array when undated. Month-precision entries use the first of the month. */
  event_dates: string | string[]
  source: string
  source_revision: string
  version_id: string
  parser_version: number
  cached: unknown
  confidential: boolean | number | string | null
  archive_meta: ArchiveMeta | null
  created_at: string
  updated_at: string
  revision: number
  namespace_revision: number
}

const story_limits = story_lint_limits(settings.app.content.kinds.story)

function parse_or_throw(source: string) {
  const { meta, issues, document } = parse_story_html(source, story_limits)
  if (! meta || ! document) {
    const issue = issues.find(issue => issue.severity === 'error')
    if (issue)
      throw new ApiError(400, archiveLintMessage(issue), { code: 'STML_DIAGNOSTIC', details: { from: issue.from } })
    throw new ApiError(400, '档案格式不正确')
  }

  return { meta, document }
}

/** The title namespace lock serializes creates and renames. Compare only current publications. */
async function ensure_unique_title(title: string, exclude_id: number, executor = db as Pick<typeof db, 'execute'>) {
  const [rows] = await executor.execute<RowDataPacket[]>(
    `SELECT s.id FROM ${story_publication} WHERE ${story_title}=? AND s.id!=? LIMIT 1`,
    [title, exclude_id],
  )
  if (rows.length) {
    throw new ApiError(409, archiveLintMessage({ code: 'SE10', message: `标题『${title}』已被使用，请换一个标题` }))
  }
}

function event_row_date(precision: 'day' | 'month', entry: string) {
  return precision === 'month' ? `${entry}-01` : entry
}

/** The metadata projection can arrive as a JSON string or a decoded array. */
function parse_event_dates(value: string | string[]) {
  let dates: string[]
  if (Array.isArray(value)) {
    dates = value.filter((item): item is string => typeof item === 'string')
  }
  else {
    try {
      const parsed = JSON.parse(value) as unknown
      dates = Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
    }
    catch {
      dates = []
    }
  }
  return dates.sort((a, b) => a.localeCompare(b))
}

type CoverPresentation = Awaited<ReturnType<typeof list_cover_presentations>> extends Map<string, infer T> ? T : never

function format_desc_cover(story: Pick<StoryRow, 'description' | 'cover' | 'cover_version'>, presentation?: CoverPresentation) {
  const stable = parseIdReference(story.cover ?? '')
  return {
    desc: story.description || null,
    cover: stable ? presentation?.file_name ?? null : story.cover || null,
    cover_version: stable ? presentation?.version ?? null : story.cover ? story.cover_version : null,
    // Root-relative object URL for a local-attachment cover; null for external covers.
    cover_url: story.cover ? presentation?.url ?? null : null,
    cover_image: story.cover ? presentation?.image : undefined,
  }
}

async function list_story_summaries(executor: Connection, title_revision: number, filter?: { titles: readonly string[], ids: readonly string[] }) {
  if (filter && ! filter.titles.length && ! filter.ids.length)
    return []
  const [stories] = await executor.execute<StoryRow[]>(
    `SELECT ${story_summary},views.total visit_total FROM ${story_publication} LEFT JOIN content_story_views views ON views.story_id=s.id${filter
      ? ` WHERE s.id IN (SELECT ids.id FROM JSON_TABLE(?, '$[*]' COLUMNS (id BIGINT UNSIGNED PATH '$')) ids)
      OR ${story_title} IN (SELECT names.title FROM JSON_TABLE(?, '$[*]' COLUMNS (title VARCHAR(120) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci PATH '$')) names)`
      : ''} ORDER BY v.updated_at DESC`,
    filter ? [JSON.stringify(filter.ids), JSON.stringify(filter.titles)] : undefined,
  )
  const cover_urls = await list_cover_presentations(stories.flatMap(story => story.cover ? [{ story_id: story.id, file_name: story.cover }] : []), executor)
  return stories.map(story => ({
    id: story.id, title: story.title, title_revision, visit_total: Number(story.visit_total ?? 0),
    labels: read_story_labels(story.label), event_precision: story.event_precision, event_dates: parse_event_dates(story.event_dates),
    created_at: story.created_at, updated_at: story.updated_at,
    ... format_desc_cover(story, cover_urls.get(`${story.id}:${story.cover}`)),
  }))
}

export async function list_stories() {
  const [title_versions] = await db.execute<RowDataPacket[]>(
    'SELECT revision FROM content_title_namespace WHERE id = 1',
  )
  return list_story_summaries(db, Number(title_versions[0]?.revision ?? 0))
}

export const list_story_cards = list_stories

// Identifies the permission projection included in representation_version.
// Clients echo base_representation_version; updated_at alone cannot distinguish
// a guest's redacted copy from a privileged full copy.
function story_viewer_key(viewer: AuthUser | null | undefined) {
  return viewer === undefined
    ? 'internal'
    : `${viewer?.id ?? 'anon'}:${has_permission(viewer, 'story_access', 'private_read')}`
}

/** Hash the viewer's actual representation; hidden source bytes never enter guest hashes. */
function format_story_body(story: StoryRow, viewer: AuthUser | null, presentation: CoverPresentation | undefined, title_revision: number, html: ContentHtmlView | null, has_private: boolean, referenced_attachments: string[] | null): ContentStoryBody {
  const private_readable = has_permission(viewer, 'story_access', 'private_read')
  const body = {
    id: story.id, title: story.title, labels: read_story_labels(story.label),
    event_precision: story.event_precision, event_dates: parse_event_dates(story.event_dates),
    html, has_private, referenced_attachments, private_readable,
    revision: story.revision, created_at: story.created_at, updated_at: story.updated_at,
    viewer_key: story_viewer_key(viewer), ... format_desc_cover(story, presentation),
  }
  return {
    ... body,
    // Namespace/title tokens belong to their own resources, not body freshness.
    namespace_revision: Number(story.namespace_revision), title_revision,
    representation_version: createHash('sha256').update(JSON.stringify(body)).digest('hex'),
  }
}

export async function get_story_body(id: number, viewer: AuthUser | null, base_representation_version?: string, origin?: string) {
  const private_readable = has_permission(viewer, 'story_access', 'private_read')
  const connection = await db.getConnection()
  try {
    await connection.beginTransaction()
    const title = await lock_title_namespace(connection)
    const column = private_readable ? 'ast' : 'ast_public'
    const visibility = private_readable ? 'full' : 'public'
    const [rows] = await connection.execute<StoryRow[]>(`SELECT ${story_summary},v.version revision,s.namespace_revision,
      CAST(v.id AS CHAR) version_id,CAST(v.source_revision AS CHAR) source_revision,v.parser_version,v.${column} cached,
      v.metadata->'$.archive' archive_meta,v.analysis->'$.confidential' confidential
      FROM ${story_publication} WHERE s.id=? FOR SHARE`, [id])
    const story = rows[0]
    if (! story)
      throw new ApiError(404, '档案不存在或已被删除')
    const covers = await list_cover_presentations(story.cover ? [{ story_id: id, file_name: story.cover }] : [], connection)
    const meta = typeof story.archive_meta === 'string' ? JSON.parse(story.archive_meta) as ArchiveMeta | null : story.archive_meta
    let cached = meta && read_stml_version(story.cached, visibility, story.source_revision, story.parser_version, meta)
    let document: ContentHtmlDocument | null = cached?.document ?? null
    let public_flow = cached?.privateFlow
    let has_private = story.confidential !== false && story.confidential !== 0 && story.confidential !== 'false' && story.confidential !== '0'
    let repair: ReturnType<typeof build_stml_version> | undefined
    if (! cached) {
      const [[original]] = await connection.execute<RowDataPacket[]>('SELECT source,source_hash FROM content_versions WHERE id=? AND source_revision=?', [story.version_id, story.source_revision])
      if (original) {
        const parsed = parseArchive(original.source, { lintFormatting: false, historicalReferences: true })
        const compiled = build_stml_version(original.source, story.source_revision, parsed)
        has_private = has_private_story_html(original.source, parsed)
        const ast = compiled[column]
        if (ast && parsed.meta && compiled.source_hash.equals(original.source_hash)) {
          cached = read_stml_version(ast, visibility, story.source_revision, compiled.parser_version, parsed.meta)
          document = cached?.document ?? null
          if (cached)
            repair = compiled
        }
        if (compiled.source_hash.equals(original.source_hash)) {
          if (private_readable) {
            document ??= parsed
          }
          else if (cached) {
            public_flow = cached.privateFlow
          }
          else {
            const public_body = buildPublicContentHtmlBody(parsed)
            if (public_body) {
              document = { ... parsed, nodes: public_body.nodes }
              public_flow = new Set(public_body.privateFlow)
            }
          }
        }
      }
    }
    let html: ContentHtmlView | null = null
    let referenced_attachments: string[] | null = null
    if (document?.meta && (private_readable || (document.structureValid && ! document.diagnostics.some(issue => issue.severity === 'error')))) {
      const attachments = await list_scope_attachments(id, connection, { private_readable, original_readable: private_readable })
      const [folder_rows] = await connection.execute<RowDataPacket[]>('SELECT CAST(id AS CHAR) id,file_name FROM content_attachments WHERE entry_id = ? AND is_folder = 1 AND file_name <> \'\'', [id])
      const folders = folder_rows.map(row => String(row.file_name))
      const folderTargets = new Map<string, string>(folder_rows.map(row => [row.id, row.file_name]))
      const referenced_titles = new Set<string>()
      const legal_references = new Map<string, { policyKey: string, version?: number }>()
      const occurrences = referenceOccurrences('', document).filter(item => private_readable || ! item.confidential)
      const stable = occurrences.flatMap((occurrence) => {
        const id = parseIdReference(occurrence.destination)
        if (id)
          return [id]
        const ref = parseArchiveReference(occurrence.destination)
        if (ref?.scheme === 'story')
          referenced_titles.add(ref.target)
        else if (ref?.scheme === 'legal')
          legal_references.set(ref.target, ref)
        return []
      })
      const entryTargets = await resolve_entry_references(connection, stable)
      const stories = await list_story_summaries(connection, title.revision, { titles: [... referenced_titles], ids: [... new Set(stable.flatMap(ref => ref.scheme === 'story' ? [ref.id] : []))] })
      const legal = await public_legal_links(connection, [... legal_references.values()])
      html = projectContentHtml(document, { canReadPrivate: private_readable, attachments, folders, stories, legal, entryTargets, folderTargets, origin, redactedFlow: public_flow })
      if (html && (private_readable || ! has_private)) {
        const used = referenced_attachment_keys(occurrences, attachments, folders, story.cover, folderTargets)
        const file_privacy = new Map(attachments.map(file => [content_name_key(file.file_name), file.is_private]))
        referenced_attachments = [... used].filter(key => private_readable || ! (file_privacy.get(key) ?? attachment_path_is_private(key))).sort()
      }
    }
    const body = format_story_body(story, viewer, covers.get(`${id}:${story.cover}`), title.revision, html, has_private, referenced_attachments)
    await connection.commit()
    if (repair && html) {
      // Release the read locks before attempting a write. A newer source or
      // another repair can win the race after commit.
      try {
        await repair_stml_version(connection, repair, story.version_id, story.source_revision, story.parser_version, column, story.cached)
      }
      catch {
        log_warn('story AST cache repair failed', { story_id: id })
      }
    }
    return body.representation_version === base_representation_version ? null : body
  }
  catch (error) {
    await connection.rollback()
    throw error
  }
  finally {
    connection.release()
  }
}

/** Serialize the story's event entries into the JSON array stored on the row. */
function story_event_dates(meta: StoryHtmlMeta) {
  const dates = meta.event_entries.map(entry => event_row_date(meta.event_precision, entry))
  dates.sort((a, b) => a.localeCompare(b))
  return dates
}

function story_version_metadata(meta: StoryHtmlMeta, archive: ArchiveMeta | null, cover_version: string | null): StoryVersionMeta {
  return { archive, title: meta.title, label: serialize_story_labels(meta.labels), description: meta.description ?? '', cover: meta.cover ?? '', cover_version,
    event_precision: meta.event_precision, event_dates: story_event_dates(meta) }
}

export async function create_story(created_by: number, submitted_source: string, transaction?: StoryTransaction) {
  const owned_connection = transaction ? null : await db.getConnection()
  const connection = transaction?.connection ?? owned_connection!
  let story_id: number
  try {
    if (! transaction)
      await connection.beginTransaction()
    const title = transaction?.title ?? await lock_title_namespace(connection, true)
    const source = normalize_stml_line_endings(submitted_source)
    const { meta, document } = parse_or_throw(source)
    await ensure_unique_title(meta.title, 0, connection)
    if (transaction?.entry_id === undefined) {
      const [entry] = await connection.execute<ResultSetHeader>('INSERT INTO content_entries(kind,created_by) VALUES (\'story\',?)', [created_by])
      story_id = Number(entry.insertId)
    }
    else {
      story_id = transaction.entry_id
    }
    await connection.execute('INSERT INTO content_stories (id) VALUES (?)', [story_id])
    await insert_story_version(connection, story_id, 1, '1', source, story_version_metadata(meta, document.meta, null), document, created_by)
    await ensure_workspace_root(connection, story_id)
    // Creation advances catalog freshness without remapping an existing title.
    await record_title_change(connection, title.revision, { node_id: story_id, from: null, to: format_story_ref(meta.title) })
    await enqueue_content_refresh(connection, [sync_resource('content_stories', 'all')])
    if (! transaction)
      await connection.commit()
  }
  catch (error) {
    if (! transaction)
      await connection.rollback()
    throw error
  }
  finally {
    owned_connection?.release()
  }

  return story_id
}

/** Save under title then scope locks. Only changes to normalized STML advance the source revision. */
export async function update_story(id: number, submitted_source: string, base_revision: number, transaction?: StoryTransaction) {
  const owned_connection = transaction ? null : await db.getConnection()
  const connection = transaction?.connection ?? owned_connection!
  let result
  let exclusive_title_lock = Boolean(transaction)
  try {
    while (true) {
      if (! transaction)
        await connection.beginTransaction()
      const title_namespace = transaction?.title ?? await lock_title_namespace(connection, exclusive_title_lock)
      const [rows] = await connection.execute<StoryRow[]>(`SELECT s.id,${story_title} AS title,v.source,v.version revision,CAST(v.id AS CHAR) version_id,
        CAST(v.source_revision AS CHAR) source_revision FROM ${story_publication} WHERE s.id=? FOR UPDATE`, [id])
      const story = rows[0]
      if (! story)
        throw new ApiError(404, '档案不存在或已被删除')
      if (story.revision !== base_revision)
        throw new ApiError(409, '档案已被其他编辑更新，请先处理版本冲突')
      const [[workspace]] = await connection.execute<RowDataPacket[]>('SELECT namespace_revision FROM content_stories WHERE id=? FOR UPDATE', [id])
      const source = normalize_stml_line_endings(submitted_source)
      const { meta, document } = parse_or_throw(source)
      // Ordinary saves share the title lock. A rename retries from scratch with
      // an exclusive lock, never upgrading a shared lock while holding scope rows.
      if (story.title !== meta.title && ! exclusive_title_lock) {
        if (! transaction)
          await connection.rollback()
        exclusive_title_lock = true
        continue
      }
      await ensure_unique_title(meta.title, id, connection)
      const source_revision = source === story.source ? story.source_revision : (BigInt(story.source_revision) + 1n).toString()
      await insert_story_version(connection, id, base_revision + 1, source_revision, source, story_version_metadata(meta, document.meta, null), document, transaction?.actor_id ?? null, story.version_id)
      let title_revision = title_namespace.revision
      if (story.title !== meta.title) {
        await record_title_change(connection, title_revision, { node_id: id, from: format_story_ref(story.title), to: format_story_ref(meta.title) })
        title_revision ++
      }
      result = { source, revision: base_revision + 1, namespace_revision: Number(workspace!.namespace_revision), title_revision }
      await enqueue_content_refresh(connection, [
        sync_resource('content_stories', 'all'), sync_resource('content_story', id),
      ])
      if (! transaction)
        await connection.commit()
      break
    }
  }
  catch (error) {
    if (! transaction)
      await connection.rollback()
    throw error
  }
  finally {
    owned_connection?.release()
  }
  return result!
}

/** Deletes the story row and its attachment directory. */
export async function delete_story(id: number, actor_id: number, transaction?: StoryTransaction) {
  const owned_connection = transaction ? null : await db.getConnection()
  const connection = transaction?.connection ?? owned_connection!
  let object_keys: Awaited<ReturnType<typeof get_story_object_keys>> = []
  try {
    if (! transaction)
      await connection.beginTransaction()
    const titles = transaction?.title ?? await lock_title_namespace(connection, true)
    const [stories] = await connection.execute<StoryRow[]>(`SELECT s.id,${story_title} AS title FROM ${story_publication} WHERE s.id=? FOR UPDATE`, [id])
    if (! stories[0])
      throw new ApiError(404, '档案不存在或已被删除')
    await require_workspace_actor(actor_id, connection, 'story')
    const { rows: active, expired_sessions } = await active_reservations(connection, id)
    if (active.length)
      throw new ApiError(409, '档案还有未完成的上传，请先取消或完成')
    object_keys = await get_story_object_keys(id, connection)
    if (object_keys.some(object => object.provider !== 'aliyun'))
      throw new ApiError(503, '档案附件尚未完成迁移')
    for (const object of object_keys)
      await enqueue_object_retirement(connection, object.key, id, 'story-delete')
    await record_title_change(connection, titles.revision, { node_id: id, from: format_story_ref(stories[0].title), to: null })
    await delete_story_attachment_rows(id, connection)
    await connection.execute('DELETE FROM content_stories WHERE id = ?', [id])
    await connection.execute('UPDATE content_versions SET base_version_id=NULL,restored_from=NULL WHERE entry_id=?', [id])
    await connection.execute('DELETE FROM content_entries WHERE id=?', [id])
    await enqueue_content_refresh(connection, [
      sync_resource('content_stories', 'all'), sync_resource('content_story', id),
      sync_resource('content_attachments', id),
      ... (expired_sessions.length ? [sync_resource('content_uploads', id), ... expired_sessions.map(session => sync_resource('content_upload_session', session))] : []),
    ])
    if (! transaction)
      await connection.commit()
  }
  catch (error) {
    if (! transaction)
      await connection.rollback()
    throw error
  }
  finally {
    owned_connection?.release()
  }
}
