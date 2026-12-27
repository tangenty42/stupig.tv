import type { ContentKind } from '@shared/content/kinds'
import type { Connection, RowDataPacket } from 'mysql2/promise'
import { ApiError } from '@server/errors/ApiError'
import { content_kinds } from '@shared/content/kinds'

export function freezes_attachments(kind: ContentKind) {
  return content_kinds[kind].attachments === 'versioned'
}

export function version_path(row: { frozen_at_version?: number | null, file_name: string }) {
  return `${row.frozen_at_version == null ? 'current' : `v${row.frozen_at_version}`}/${row.file_name}`
}

// Negative IDs never collide with stored IDs. A published current must not
// inherit selection or collapse state when it becomes a historical folder.
export async function current_folder_id(c: Connection, scope: number) {
  const [[row]] = await c.execute<RowDataPacket[]>('SELECT version FROM content_versions WHERE entry_id=? AND version IS NOT NULL ORDER BY version DESC LIMIT 1 FOR SHARE', [scope])
  return - (2 * Number(row?.version ?? 0) + 1)
}

export function stale_folder(): never {
  throw new ApiError(409, '附件目录已冻结或已变化，请刷新后重试')
}

interface Member {
  id: number | string
  parent_id: number | string | null
  file_name: string
  is_folder: number
  frozen_at_version?: number | null
}

/**
 * A legacy root may itself have a freeze stamp. Never inherit that stamp.
 * Refuse ambiguous historical trees before materializing or signing anything.
 */
export function inspect_folders<T extends Member>(scope: number | string, rows: readonly T[]) {
  const byId = new Map(rows.map(row => [String(row.id), row]))
  const roots = rows.filter(row => String(row.parent_id) === '0')
  const invalid = (row?: Member): never => {
    throw new ApiError(409, `附件空间 ${scope} 的目录归属异常（节点 ${row?.id ?? '?'}），请先核对历史版本`)
  }
  if (rows.length && (roots.length !== 1 || roots[0]!.file_name || ! roots[0]!.is_folder))
    invalid(roots[0])
  for (const row of rows) {
    if (row === roots[0])
      continue
    const parent = byId.get(String(row.parent_id))
    if (! parent?.is_folder || (parent !== roots[0] && parent.frozen_at_version !== row.frozen_at_version)
      || (! row.file_name && (parent !== roots[0] || ! row.is_folder))
      || row.file_name.slice(0, Math.max(0, row.file_name.lastIndexOf('/'))) !== parent.file_name) {
      invalid(row)
    }
  }
  return rows.filter(row => row.file_name && row.frozen_at_version == null)
}
