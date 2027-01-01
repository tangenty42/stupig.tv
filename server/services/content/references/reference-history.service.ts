import type { ContentReferenceChange } from '@shared/types/content-reference'
import type { Connection, RowDataPacket } from 'mysql2/promise'
import type { WorkspaceChange } from '../attachments/workspace-change'
import { ApiError } from '@server/errors/ApiError'
import { db } from '@server/lib/db'
import { content_name_key, format_attachment_ref } from '@shared/content-reference'
import { attachment_ancestor_folders, attachment_path_is_private, attachment_privacy, attachment_redaction_path } from '@shared/content/attachment-path'
import { policy_directory_resource } from '@shared/types/sync'
import { inspect_folders } from '../attachments/version-folders'
import { lock_workspace_scope } from '../attachments/workspace-auth.service'
import { enqueue_content_refresh } from '../sync-outbox.repository'
import { current_content_version } from '../versions/selection'
import { append_reference_journal } from './reference-journal.repository'

interface NamespaceRow extends RowDataPacket {
  revision: number
}
interface NamespaceNode extends RowDataPacket {
  parent_id: number
  id: number
  file_name: string
  is_folder: number
  object_key: string | null
  version: string
  is_private: number
  storage_bucket: 'public' | 'private'
  oss_version_id?: string | null
  node_revision?: number
  link_version_seed?: number
  frozen_at_version?: number | null
  original_key?: string | null
  display_key?: string | null
  fallback_key?: string | null
  image_revision?: number
}

/** Always acquire this before story/scope row locks in title/save operations. */
export async function lock_title_namespace(connection: Connection, exclusive = false) {
  const [rows] = await connection.execute<NamespaceRow[]>(
    `SELECT revision FROM content_title_namespace WHERE id = 1 FOR ${exclusive ? 'UPDATE' : 'SHARE'}`,
  )
  if (! rows[0])
    throw new ApiError(503, '引用历史尚未初始化，请先执行数据库迁移')
  return { revision: Number(rows[0].revision) }
}

export async function begin_namespace_change(connection: Connection, story_id: number) {
  const scope = await lock_workspace_scope(connection, story_id)
  const [nodes] = await connection.execute<NamespaceNode[]>(
    `SELECT id,file_name,is_folder,object_key,version,is_private,storage_bucket,oss_version_id,node_revision,link_version_seed,
      parent_id,frozen_at_version,original_key,display_key,fallback_key,image_revision FROM content_attachments WHERE entry_id=? ORDER BY id FOR UPDATE`, [story_id],
  )
  return { story_id, ... scope, nodes }
}

/** Rows locked by begin_namespace_change; a 删减版 can change privacy without being touched itself. */
async function apply_attachment_privacy(connection: Connection, story_id: number) {
  const [rows] = await connection.execute<NamespaceNode[]>('SELECT id, file_name, is_folder, is_private FROM content_attachments WHERE entry_id = ? AND file_name <> \'\'', [story_id])
  const privacy = attachment_privacy(rows.map(row => ({ path: row.file_name, is_folder: Boolean(row.is_folder) })))
  for (const row of rows) {
    const value = privacy(row.file_name, Boolean(row.is_folder))
    // Only a 删减版 is made public here; a private row without a `.good` path stays private.
    if (value !== Boolean(row.is_private) && (value || attachment_path_is_private(row.file_name)))
      await connection.execute('UPDATE content_attachments SET is_private = ?, read_revision = read_revision + 1, node_revision = node_revision + 1 WHERE id = ?', [value ? 1 : 0, row.id])
  }
}

/** Snapshot deltas omit temporary paths; a whole batch is one simultaneous step. */
export async function finish_namespace_change(connection: Connection, before: Awaited<ReturnType<typeof begin_namespace_change>>, merged_folders: ReadonlyMap<number, string> = new Map()): Promise<WorkspaceChange> {
  if (before.kind === 'story')
    await apply_attachment_privacy(connection, before.story_id)
  const [nodes] = await connection.execute<NamespaceNode[]>(
    `SELECT id,file_name,is_folder,object_key,version,is_private,storage_bucket,oss_version_id,node_revision,link_version_seed,
      parent_id,frozen_at_version,original_key,display_key,fallback_key,image_revision FROM content_attachments WHERE entry_id=? ORDER BY id FOR UPDATE`, [before.story_id],
  )
  const current = new Map(nodes.map(node => [Number(node.id), node]))
  if (before.kind === 'legal') {
    if (nodes.some(node => node.is_private || attachment_path_is_private(node.file_name)))
      throw new ApiError(400, '协议附件不支持机密状态')
    inspect_folders(before.story_id, nodes)
    const frozen_changed = before.nodes.some((old) => {
      const node = current.get(Number(old.id))
      return old.frozen_at_version != null && (! node || JSON.stringify(node) !== JSON.stringify(old))
    })
    if (frozen_changed)
      throw new ApiError(409, '已冻结的协议附件不能更改')
  }
  const previous_ids = new Set(before.nodes.map(node => Number(node.id)))
  const changedIds = new Set<number>()
  const changedPaths = new Set<string>()
  const mark = (node: NamespaceNode) => {
    changedIds.add(Number(node.id))
    changedPaths.add(content_name_key(node.file_name))
  }
  const changes: ContentReferenceChange[] = []
  let changed = nodes.length !== before.nodes.length
  for (const old of before.nodes) {
    const node = current.get(Number(old.id))
    if (! node || node.file_name !== old.file_name) {
      // A merge consumes the old folder ID. Keep the accepted destination in the audit record.
      const next = node?.file_name ?? merged_folders.get(Number(old.id)) ?? null
      changes.push({ node_id: Number(old.id), from: format_attachment_ref(old.file_name), to: next === null ? null : format_attachment_ref(next), is_folder: Boolean(old.is_folder) })
      changed = true
      mark(old)
      if (node)
        mark(node)
    }
    if (node && (node.object_key !== old.object_key || node.version !== old.version || node.is_private !== old.is_private || node.storage_bucket !== old.storage_bucket || node.oss_version_id !== old.oss_version_id || node.node_revision !== old.node_revision)) {
      changed = true
      mark(node)
    }
  }
  for (const node of nodes) {
    if (node.file_name && ! previous_ids.has(Number(node.id))) {
      changes.push({ node_id: Number(node.id), from: null, to: format_attachment_ref(node.file_name), is_folder: Boolean(node.is_folder) })
      mark(node)
    }
  }
  if (! changed)
    return {}
  const journal = { revision: before.revision + 1, changes }
  await append_reference_journal(connection, before.story_id, journal.revision, changes)
  if (before.kind === 'legal') {
    await connection.execute('UPDATE content_legal_workspaces SET namespace_revision=? WHERE entry_id=?', [journal.revision, before.story_id])
    await enqueue_content_refresh(connection, [policy_directory_resource])
    return { attachments: true }
  }
  await connection.execute('UPDATE content_stories SET namespace_revision = namespace_revision + 1 WHERE id = ?', [before.story_id])
  const [references] = await connection.execute<RowDataPacket[]>(`SELECT DISTINCT attachment_id,context FROM content_references
    WHERE version_id=${current_content_version('?')} AND scheme='att' AND attachment_id IS NOT NULL`, [before.story_id])
  const previous = new Map(before.nodes.map(node => [Number(node.id), node]))
  const affectedFolders = new Set([... changedPaths].flatMap(attachment_ancestor_folders))
  let story = false
  let stories = false
  for (const reference of references) {
    const id = Number(reference.attachment_id)
    const target = current.get(id) ?? previous.get(id)
    const twin = target && attachment_redaction_path(target.file_name)
    const childrenChanged = target && reference.context === 'directory' && target.is_folder && affectedFolders.has(content_name_key(target.file_name))
    if (! changedIds.has(id) && ! childrenChanged && (! twin || ! changedPaths.has(content_name_key(twin))))
      continue
    story = true
    stories ||= reference.context === 'cover'
  }
  return { attachments: true, ... (story ? { story } : {}), ... (stories ? { stories } : {}) }
}

export async function with_namespace_change<T>(story_id: number, mutate: (connection: Connection) => Promise<T>) {
  const connection = await db.getConnection()
  try {
    await connection.beginTransaction()
    const before = await begin_namespace_change(connection, story_id)
    const result = await mutate(connection)
    await finish_namespace_change(connection, before)
    await connection.commit()
    return result
  }
  catch (error) {
    await connection.rollback()
    throw error
  }
  finally {
    connection.release()
  }
}

export async function record_title_change(connection: Connection, revision: number, change?: ContentReferenceChange) {
  await connection.execute('UPDATE content_title_namespace SET revision = revision + 1 WHERE id = 1')
  const changes = change ? [change] : []
  await append_reference_journal(connection, 0, revision + 1, changes)
}
