import type { AuthUser } from '@server/types/auth'
import type { ContentAttachmentWorkspace, ContentWorkspaceNode } from '@shared/types/content'
import { ApiError } from '@server/errors/ApiError'
import { db } from '@server/lib/db'
import { list_scope_attachments } from '@server/services/content-attachments.service'
import { content_kinds } from '@shared/content/kinds'
import { has_permission } from '@shared/permissions'
import { current_folder_id, freezes_attachments, inspect_folders, version_path } from './version-folders'
import { lock_workspace_scope } from './workspace-auth.service'
import { workspace_node_versions, workspace_rows } from './workspace.repository'

/** Coherent namespace snapshot, independent of body/title/task reads. */
export async function get_attachment_workspace(entry_id: number, viewer: AuthUser | null): Promise<ContentAttachmentWorkspace> {
  const connection = await db.getConnection()
  try {
    await connection.beginTransaction()
    const scope = await lock_workspace_scope(connection, entry_id, true)
    if (scope.kind === 'legal' && ! has_permission(viewer, 'policy_access', 'full'))
      throw new ApiError(404, '附件空间不存在或已被删除')
    const rows = await workspace_rows(connection, entry_id)
    if (rows.some(row => ! Number.isSafeInteger(Number(row.id)) || ! Number.isSafeInteger(Number(row.parent_id))))
      throw new ApiError(409, '附件编号超出工作区支持范围，无法安全编辑')
    const profile = content_kinds[scope.kind]
    const original_readable = has_permission(viewer, profile.access, profile.originalRead)
    const can_private = profile.privateContent && original_readable
    const versioned = freezes_attachments(scope.kind)
    if (versioned)
      inspect_folders(entry_id, rows)
    const attachments = await list_scope_attachments(entry_id, connection, { private_readable: can_private, original_readable, versioned })
    const versions = workspace_node_versions(rows)
    const attachments_by_id = new Map(attachments.map(attachment => [attachment.id, attachment]))
    const nodes: ContentWorkspaceNode[] = []
    const ordinary = rows.filter(row => row.file_name)
    const parents = new Set(ordinary.map(row => Number(row.id)))
    const current = versioned ? await current_folder_id(connection, entry_id) : 0
    const system_id = (version?: number | null) => version == null ? current : - 2 * version
    if (versioned) {
      const frozen = new Set(ordinary.flatMap(row => row.frozen_at_version == null ? [] : [row.frozen_at_version]))
      for (const version of [... [... frozen].sort((a, b) => a - b), null]) {
        const id = system_id(version)
        const name = version == null ? 'current' : `v${version}`
        nodes.push({ id, parent_id: 0, name, path: name, kind: 'folder', version: String(id),
          system_folder: version == null ? 'current' : 'version', frozen_at_version: version })
      }
    }
    const folders: string[] = []
    for (const row of ordinary) {
      const id = Number(row.id)
      const parent = Number(row.parent_id)
      const path = versioned ? version_path(row) : row.file_name
      if (row.is_folder)
        folders.push(path)
      nodes.push({ id, parent_id: versioned && ! parents.has(parent) ? system_id(row.frozen_at_version) : parent,
        name: row.name, path, kind: row.is_folder ? 'folder' : 'file', version: versions.get(id)!,
        frozen_at_version: row.frozen_at_version, attachment: attachments_by_id.get(id) })
    }
    const payload: ContentAttachmentWorkspace = {
      root_id: versioned ? 0 : Number(rows.find(row => row.parent_id === 0)?.id ?? 0),
      nodes, attachments, folders,
      namespace_revision: scope.revision,
      viewer_key: `${viewer?.id ?? 'anon'}:${can_private}`,
    }
    await connection.commit()
    return payload
  }
  catch (error) {
    await connection.rollback()
    throw error
  }
  finally {
    connection.release()
  }
}
