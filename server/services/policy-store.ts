import type { PolicyKind, PolicyText } from '@shared/policies'
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'
import { createHash } from 'node:crypto'
import { runtime_config } from '@config/loader'
import { ApiError } from '@server/errors/ApiError'
import { db } from '@server/lib/db'
import { list_public_policy_attachments, policy_attachment_directory } from '@server/services/content-attachments.service'
import { projectContentHtml } from '@shared/content-html-view'
import { parse_stored_policy, stored_policy_text } from '@shared/policies'
import { formatIdReference, parseIdReference } from '@stupig/stml/id-references'
import { referenceOccurrences } from '@stupig/stml/reference-occurrences'
import { policy_body_hash } from './content/policy-body-evidence'
import { historical_reference_bindings, resolve_entry_references, verify_historical_reference } from './content/references/targets.repository'
import { build_stml_version, read_stml_version } from './content/stml-version'
import { current_content_version, effective_content_version } from './content/versions/selection'
import { repair_stml_version } from './content/versions/stml-cache-repair'

export type Connection = PoolConnection | typeof db
export interface Item { key: string, kind: PolicyKind, policy_id: string, entry_id: string }
export interface Version extends Item, PolicyText {
  id: string
  version: number
  confirmation_epoch: number | null
  content_hash: string
  effective_at: string
}
export interface Stored extends RowDataPacket, Version {
  base_id: string | null
  restored_id: string | null
  description?: string
  draft_revision: number
  ast_public?: unknown
  policy_body_v1?: string
  metadata?: { title: string, description?: string }
  source_revision: string
  parser_version: number
  cancelled_at: Date | null
  hash_version: number
}

export const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest()
export const conflict = () => new ApiError(409, '内容或选择已更新，请刷新后重试')
export async function transaction<T>(run: (c: PoolConnection) => Promise<T>) {
  const c = await db.getConnection()
  let safe = false
  try {
    await c.beginTransaction()
    const result = await run(c)
    await c.commit()
    safe = true
    return result
  }
  catch (error) {
    await c.rollback()
    safe = true
    throw error
  }
  finally {
    if (safe)
      c.release()
    else c.destroy()
  }
}

export const policy_entries = 'policies p JOIN content_entries e ON e.id=p.entry_id AND e.kind=\'legal\''
export async function lock_item(c: PoolConnection, key: string, exclusive = false) {
  const [[item]] = await c.execute<(RowDataPacket & Item)[]>(`SELECT CAST(p.id AS CHAR) policy_id,CAST(e.id AS CHAR) entry_id,e.\`key\`,p.kind
    FROM ${policy_entries} WHERE e.\`key\`=? FOR ${exclusive ? 'UPDATE' : 'SHARE'}`, [key])
  if (! item)
    throw new ApiError(404, '事项不存在')
  return item
}
export const active = effective_content_version('v')
const card_columns = `v.version,v.metadata->>'$.title' AS title,v.metadata->>'$.description' AS description,
 CONCAT(LEFT(DATE_FORMAT(v.effective_at,'%Y-%m-%dT%H:%i:%s.%f'),23),'Z') effective_at`
const version_entries = `${policy_entries} JOIN content_versions v ON v.entry_id=e.id`
export function select_versions(extra = '', mode: 'brief' | 'edit' | 'public' = 'brief') {
  return `SELECT ${extra}e.\`key\`,p.kind,CAST(p.id AS CHAR) policy_id,CAST(e.id AS CHAR) entry_id,CAST(v.id AS CHAR) id,
 CAST(v.base_version_id AS CHAR) base_id,CAST(v.restored_from AS CHAR) restored_id,
 ${card_columns},s.confirmation_epoch,v.revision AS draft_revision,v.metadata->>'$.summary' AS summary,
 ${mode === 'edit' ? 'v.source' : '\'\' AS source'},v.metadata->>'$.change_summary' AS change_summary,
 v.metadata->'$.scope' AS scope,s.content_hash,
 ${mode === 'public' ? 'v.ast_public,v.metadata,v.analysis->>\'$.policy_body_v1\' AS policy_body_v1,' : ''}CAST(v.source_revision AS CHAR) source_revision,v.parser_version,
 s.hash_version,v.cancelled_at
 FROM ${version_entries} LEFT JOIN policy_version_settings s ON s.version_id=v.id`
}
export const selection = select_versions('', 'edit')
export function snapshot(row: Stored): Version {
  const { key, kind, policy_id, entry_id, id, version, confirmation_epoch, content_hash, effective_at } = row
  return { key, kind, policy_id, entry_id, id, version, confirmation_epoch, content_hash, effective_at, ... stored_policy_text.parse({
    title: row.title ?? '', summary: row.summary ?? '', source: row.source, scope: row.scope ?? { audience: '', fields: '', purpose: '', retention: '' }, change_summary: row.change_summary ?? '',
  }) }
}
export const live_id = current_content_version('e.id')
export async function current(c: Connection, key: string) {
  const [[row]] = await c.execute<Stored[]>(`${select_versions()} WHERE e.\`key\`=? AND v.id=${live_id}`, [key])
  return row
}
export async function directory() {
  const [rows] = await db.execute<Stored[]>(`SELECT e.\`key\`,p.kind,${card_columns} FROM ${version_entries} WHERE v.id=${live_id} ORDER BY p.sort_order,p.id`)
  return rows.map(({ key, kind, title, description, version, effective_at }) => ({ key, kind, title, description, version, effective_at }))
}

export async function public_versions(key: string) {
  const [rows] = await db.execute<Stored[]>(`SELECT ${card_columns} FROM ${version_entries} WHERE e.\`key\`=? AND ${active} ORDER BY v.version DESC`, [key])
  if (! rows.length)
    throw new ApiError(404, '暂无生效版本')
  return rows.map(({ title, description, version, effective_at }) => ({ title, description, version, effective_at }))
}

export function get_public(key: string, version?: number) {
  return read_version(key, version, false)
}

export function get_managed_version(key: string, version?: number) {
  return read_version(key, version, true)
}

async function read_version(key: string, version: number | undefined, management: boolean) {
  return transaction(async (c) => {
    const latest = await current(c, key)
    const number = version ?? latest?.version
    if (! number)
      throw new ApiError(404, '暂无生效版本')
    const restored = management ? '(SELECT r.version FROM content_versions r WHERE r.id=v.restored_from AND r.entry_id=e.id) restored,' : ''
    const [[row]] = await c.execute<(Stored & { restored?: number | null })[]>(`${select_versions(`(${active}) live,${restored}`, 'public')} WHERE e.\`key\`=? AND v.version=? ${management ? '' : `AND ${active}`}`, [key, number])
    if (! row)
      throw new ApiError(404, '版本不存在')
    const view = await policy_view(c, row, management)
    const { title, summary, scope, change_summary, id, content_hash, effective_at } = snapshot(row)
    return { key, kind: row.kind, id, title, description: row.description, summary, scope, change_summary, version: row.version, content_hash, effective_at,
      nodes: view.nodes, directory: view.directory, restored: row.restored ?? undefined, current: latest?.version ?? null, current_title: latest?.title ?? null,
      state: row.cancelled_at ? 'cancelled' as const : row.live ? 'live' as const : 'scheduled' as const }
  })
}

async function policy_view(c: Connection, row: Stored, management: boolean) {
  if (! row.policy_body_v1)
    throw new ApiError(503, '协议正文暂不可用')
  let body = row.metadata && read_stml_version(row.ast_public, 'public', row.source_revision, row.parser_version, row.metadata)
  if (body && policy_body_hash(body.document) !== row.policy_body_v1)
    body = null
  if (! body) {
    const [[original]] = await c.execute<RowDataPacket[]>('SELECT source,source_hash FROM content_versions WHERE id=? AND source_revision=?', [row.id, row.source_revision])
    if (! original)
      throw new ApiError(503, '协议正文暂不可用')
    try {
      const parsed = parse_stored_policy(original.source, row.kind, row.hash_version)
      if (policy_body_hash(parsed.document) !== row.policy_body_v1)
        throw new Error('Policy renderer is incompatible with the published body')
      const repaired = build_stml_version(original.source, row.source_revision, parsed.document)
      if (! repaired.ast_public || ! repaired.source_hash.equals(original.source_hash))
        throw new Error('Invalid policy AST')
      body = read_stml_version(repaired.ast_public, 'public', row.source_revision, repaired.parser_version, parsed.metadata)
      if (body)
        await repair_stml_version(c, repaired, row.id, row.source_revision, row.parser_version, 'ast_public', row.ast_public)
    }
    catch {
      throw new ApiError(503, '协议正文暂不可用')
    }
  }
  if (! body)
    throw new ApiError(503, '协议正文暂不可用')

  const occurrences = referenceOccurrences('', body.document)
  const legacy = occurrences.some(item => ! parseIdReference(item.destination))
  const bindings = legacy ? await historical_reference_bindings(c, row.id) : undefined
  const historicalReferences = new Map<number, string>()
  const references = occurrences.flatMap((occurrence) => {
    const stable = parseIdReference(occurrence.destination)
    if (stable)
      return [stable]
    const ref = verify_historical_reference(occurrence, bindings?.get(`${occurrence.from}:${occurrence.to}`), row.entry_id)
    if (! ref)
      return []
    historicalReferences.set(occurrence.from, formatIdReference(ref))
    return [ref]
  })
  const entryTargets = await resolve_entry_references(c, references, management ? 'managed' : 'public')
  const directory = await list_public_policy_attachments(row.entry_id, row.id, row.version, c, management && ! row.live)
  const view = projectContentHtml(body.document, {
    origin: runtime_config().site.url, canReadPrivate: false,
    redactedFlow: body.privateFlow,
    entryTargets,
    historicalReferences,
    ... directory,
  })
  if (! view)
    throw new ApiError(503, '协议正文暂不可用')
  return { nodes: view.nodes, directory: policy_attachment_directory(view.nodes, directory.attachments, directory.folderTargets, directory.members) }
}
