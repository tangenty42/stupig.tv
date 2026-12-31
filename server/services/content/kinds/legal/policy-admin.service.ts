import type { AuthUser } from '@server/types/auth'
import type { PolicyKind } from '@shared/policies'
import type { DraftLease } from '@shared/types/content-draft'
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'
import type { Connection, Stored } from '../../../policy-store'
import type { DraftLeaseRow } from '../../drafts/lease.repository'
import { randomBytes } from 'node:crypto'
import { runtime_config } from '@config/loader'
import { ApiError } from '@server/errors/ApiError'
import { db } from '@server/lib/db'
import { draft_channel } from '@server/lib/sync-channel'
import { transaction } from '@server/lib/transaction'
import { list_scope_attachments, policy_attachment_directory } from '@server/services/content-attachments.service'
import { draft_identity, draft_lease } from '@shared/content-draft'
import { projectContentHtml } from '@shared/content-html-view'
import { parse_policy_draft, parse_policy_stml, policy_id, policy_key, policy_kinds, policy_publication_reason, policy_source, PolicySourceError } from '@shared/policies'
import { policy_directory_resource } from '@shared/types/sync'
import { parseArchive } from '@stupig/stml'
import * as z from 'zod'
import { active, conflict, current, digest, live_id, lock_item, policy_entries, select_versions, selection, snapshot } from '../../../policy-store'
import { inspect_folders, version_path } from '../../attachments/version-folders'
import { enqueue_workspace_change } from '../../attachments/workspace-sync.service'
import { require_draft_actor } from '../../drafts/draft-auth.service'
import { enqueue_draft_refresh } from '../../drafts/draft-notifications'
import { save_draft_version } from '../../drafts/draft-version.repository'
import { acquire_draft_lease, holds_draft_lease, require_unexpired_lease, update_draft_lease } from '../../drafts/lease.repository'
import { policy_body_hash } from '../../policy-body-evidence'
import { lock_title_namespace } from '../../references/reference-history.service'
import { validate_id_references, version_source_for_editing } from '../../references/targets.repository'
import { enqueue_content_refresh } from '../../sync-outbox.repository'
import { insert_content_version } from '../../versions/write'

export const key_input = z.strictObject({ key: policy_key })
export const list_input = z.strictObject({
  kind: z.enum(policy_kinds).optional(), status: z.enum(['draft', 'scheduled', 'live', 'empty']).optional(),
  keyword: z.string().trim().max(120).optional(), page: z.number().int().min(1).max(10000),
})
const draft_base = key_input.extend({ revision: z.number().int().nonnegative(), base_id: policy_id.nullable(), draft_id: policy_id.nullable().default(null), lease: draft_lease })
export const edit_input = key_input.extend({
  ... draft_identity.shape, release: z.boolean().optional(), renew_epoch: draft_lease.shape.epoch.optional(),
})
export const draft_input = draft_base.extend({ source: policy_source, rebase_from: policy_id.nullable().optional(), restored_from: policy_id.optional() })
export const preview_input = draft_input.extend({ lease: draft_lease.optional(), for_publication: z.boolean().optional() })
export const authored_source_input = key_input.extend({ id: policy_id })
export const discard_input = draft_base
export const publish_input = draft_base.extend({ publication_hash: z.string().regex(/^[a-f0-9]{64}$/), submission_id: z.uuidv4(),
  reason: policy_publication_reason, mode: z.enum(['keep', 'renew', 'document']), effective_at: z.iso.datetime({ precision: 3 }).nullable() })

export async function list_policies(input: z.infer<typeof list_input>) {
  const conditions = ['1']
  const params: string[] = []
  if (input.kind) {
    conditions.push('p.kind=?')
    params.push(input.kind)
  }
  if (input.keyword) {
    conditions.push('LOCATE(?,CONCAT_WS(CHAR(10),e.`key`,l.title_lookup,d.title_lookup))>0')
    params.push(input.keyword)
  }
  if (input.status) {
    conditions.push({ draft: 'd.id IS NOT NULL', scheduled: 's.id IS NOT NULL', live: 'l.id IS NOT NULL', empty: 'l.id IS NULL AND d.id IS NULL AND s.id IS NULL' }[input.status])
  }
  const source = `FROM ${policy_entries} LEFT JOIN content_versions l ON l.id=${live_id}
   LEFT JOIN content_versions d ON d.entry_id=e.id AND d.draft_slot=1
   LEFT JOIN content_versions s ON s.entry_id=e.id AND s.cancelled_at IS NULL AND s.effective_at>UTC_TIMESTAMP(6)
   WHERE ${conditions.join(' AND ')}`
  const [[count]] = await db.execute<RowDataPacket[]>(`SELECT COUNT(*) total ${source}`, params)
  const total = Number(count!.total)
  const page_size = 20
  const page = Math.min(input.page, Math.max(1, Math.ceil(total / page_size)))
  const directory = { pagination: { page, page_size, total }, channel: draft_channel('legal') }
  if (! total)
    return { ... directory, items: [] }
  const [rows] = await db.execute<RowDataPacket[]>(`SELECT e.\`key\` AS policy_key,p.kind,l.metadata->>'$.title' title,l.metadata->>'$.description' description,l.version,l.effective_at,
   d.id IS NOT NULL editing,s.effective_at scheduled
   ${source} ORDER BY p.sort_order,p.id LIMIT ? OFFSET ?`, [... params, String(page_size), String((page - 1) * page_size)])
  return { ... directory, items: rows.map(r => ({ key: String(r.policy_key), kind: r.kind as PolicyKind, title: String(r.title ?? ''), description: String(r.description ?? ''), version: r.version as number | null, effective_at: (r.effective_at as Date | null)?.toISOString(), editing: !! r.editing, scheduled: (r.scheduled as Date | null)?.toISOString() })) }
}
// One subscription survives creation, deletion and replacement of the draft version.
function managed_item(key: string, entry_id: string, kind: PolicyKind, title: string) {
  return { key, entry_id, kind, title, channel: draft_channel('legal', entry_id) }
}
export async function get_policy_item(key: string) {
  const [[row]] = await db.execute<RowDataPacket[]>(`SELECT CAST(e.id AS CHAR) entry_id,p.kind,l.metadata->>'$.title' title
    FROM ${policy_entries} LEFT JOIN content_versions l ON l.id=${live_id}
    WHERE e.\`key\`=?`, [key])
  if (! row)
    throw new ApiError(404, '事项不存在')
  return managed_item(key, String(row.entry_id), row.kind, String(row.title ?? ''))
}
async function version_rows(key: string) {
  const [rows] = await db.execute<Stored[]>(`${select_versions(`(${active}) live, `, 'edit')}
    WHERE e.\`key\`=? ORDER BY v.effective_at DESC,v.version DESC`, [key])
  return rows
}
function version_item(row: Stored) {
  const { id, title, version, source, change_summary, effective_at } = snapshot(row)
  return {
    id, title, version, source, change_summary, effective_at, description: row.description,
    live: Boolean(row.live), revision: row.draft_revision, base_id: row.base_id, restored_id: row.restored_id, cancelled: !! row.cancelled_at,
  }
}
export async function versions(key: string) {
  return (await version_rows(key)).map(version_item)
}
async function draft(c: Connection, key: string) {
  const columns = select_versions('v.created_by,v.updated_by, ', 'edit')
  const [[row]] = await c.execute<(Stored & { created_by: number | null, updated_by: number | null })[]>(`${columns} WHERE e.\`key\`=? AND v.draft_slot=1`, [key])
  return row
}

export async function policy_source_for_editing({ key, id }: z.infer<typeof authored_source_input>) {
  const [[row]] = await db.execute<Stored[]>(`${selection} WHERE e.\`key\`=? AND v.id=? AND (v.draft_slot=1 OR v.version IS NOT NULL)`, [key, id])
  if (! row)
    throw new ApiError(404, '版本不存在')
  // A draft can contain unfinished names. Only published versions have historical bindings to restore.
  if (row.version === null)
    return row.source
  return version_source_for_editing(db, row.id, row.entry_id, row.source, parseArchive(row.source, { kind: 'legal', lintFormatting: false, historicalReferences: true }))
}

async function edit_row(c: Connection, entry_id: string) {
  const [[row]] = await c.execute<DraftLeaseRow[]>(`SELECT id,lease_epoch,lease_actor_id,lease_session_id,lease_page_id,lease_token_hash,
    UNIX_TIMESTAMP(lease_until)*1000 until_ms FROM content_story_drafts WHERE entry_id=? FOR UPDATE`, [entry_id])
  return row
}

async function lock_for_write(c: PoolConnection, key: string, actor: AuthUser) {
  const item = await lock_item(c, key, true)
  const { session_expires_ms } = await require_draft_actor(c, actor, 'legal')
  return { ... item, session_expires_ms }
}

export async function edit_policy_lease(actor: AuthUser, input: z.infer<typeof edit_input>) {
  return transaction(async (c) => {
    const item = await lock_for_write(c, input.key, actor)
    let row = await edit_row(c, item.entry_id)
    if (! row) {
      if (input.release || input.renew_epoch !== undefined)
        return { owned: false, epoch: 0 }
      await c.execute('INSERT INTO content_story_drafts(id,entry_id,created_by) VALUES(?,?,?)', [randomBytes(16).toString('hex'), item.entry_id, actor.id])
      row = (await edit_row(c, item.entry_id))!
    }
    const epoch = Number(row.lease_epoch)
    const owned = holds_draft_lease(row, actor, { ... input, epoch })
    // A pagehide release can reach the database before a pending heartbeat.
    // Released rows retain their identity, so matching the token alone is insufficient.
    if (input.renew_epoch !== undefined && (! owned || input.renew_epoch !== epoch || row.until_ms === null))
      return { owned: false, epoch }
    if (input.release) {
      if (owned && row.until_ms != null) {
        await update_draft_lease(c, row.id, true)
        await enqueue_draft_refresh(c, 'legal', { id: item.entry_id })
      }
      return { owned: false, epoch }
    }
    if (await acquire_draft_lease(c, row, actor, input, { kind: 'legal', id: item.entry_id }))
      return { owned: true, epoch: epoch + 1 }
    if (owned)
      await update_draft_lease(c, row.id, false)
    return { owned, epoch }
  })
}

async function check_edit_lease(c: PoolConnection, item: Awaited<ReturnType<typeof lock_for_write>>, actor: AuthUser, lease: DraftLease) {
  const row = await edit_row(c, item.entry_id)
  if (! row || ! holds_draft_lease(row, actor, lease))
    throw new ApiError(409, '编辑权已变更，请保留当前文本并重新取得编辑权')
  await require_unexpired_lease(c, row, item.session_expires_ms)
  return row
}
function validate(source: string, kind: PolicyKind) {
  try {
    return parse_policy_stml(source, kind, false, runtime_config().site.url)
  }
  catch (e) {
    if (e instanceof PolicySourceError)
      throw new ApiError(400, e.message, { code: 'STML_DIAGNOSTIC', details: { from: e.from } })
    throw e
  }
}
type Validated = ReturnType<typeof validate>

async function publication_state(c: Connection, entry_id: string, source: string, document: Validated['document'], lock: 'SHARE' | 'UPDATE') {
  const [[workspace]] = await c.execute<RowDataPacket[]>(`SELECT CAST(namespace_revision AS CHAR) revision FROM content_legal_workspaces WHERE entry_id=? FOR ${lock}`, [entry_id])
  if (! workspace)
    throw new ApiError(503, '协议附件空间尚未初始化')
  const [inventory] = await c.execute<(RowDataPacket & { id: string, parent_id: string, file_name: string, is_folder: number, frozen_at_version: number | null })[]>(`SELECT CAST(id AS CHAR) id,CAST(parent_id AS CHAR) parent_id,file_name,is_folder,
    frozen_at_version,is_private,storage_provider,storage_bucket,object_key,oss_version_id,version,file_size,mime_type,
    original_key,display_key,fallback_key,image_revision,image_metadata,link_version_seed,node_revision,read_revision
    FROM content_attachments WHERE entry_id=? ORDER BY id`, [entry_id])
  const members = inspect_folders(entry_id, inventory)
  const index = await validate_id_references(c, entry_id, source, document, { kind: 'legal', phase: 'publish', privateRead: false, inventory })
  return { namespace_revision: String(workspace.revision), inventory, members, index }
}

function publication_hash(row: Stored, metadata: Validated['metadata'], state: Awaited<ReturnType<typeof publication_state>>) {
  return digest([row.entry_id, row.kind, row.id, row.draft_revision, row.base_id, row.source, metadata,
    state.namespace_revision, state.inventory, state.index.signedTargets]).toString('hex')
}

export async function preview(input: z.infer<typeof preview_input>) {
  return transaction(async (c) => {
    await lock_title_namespace(c)
    const item = await lock_item(c, input.key)
    const old = await current(c, input.key)
    const row = input.for_publication ? await draft(c, input.key) : undefined
    if (input.for_publication && (! row || row.id !== input.draft_id || Number(row.draft_revision) !== input.revision
      || row.base_id !== input.base_id || (old?.id ?? null) !== input.base_id || row.source !== input.source)) {
      throw conflict()
    }
    const { document, metadata } = validate(input.source, item.kind)
    const state = await publication_state(c, item.entry_id, input.source, document, 'SHARE')
    const attachments = await list_scope_attachments(item.entry_id, c, { versioned: true })
    const folderTargets = new Map<string, string>(state.inventory.flatMap(row => row.is_folder && row.file_name ? [[String(row.id), version_path(row)]] : []))
    const members = new Map([... state.index.directoryEvidence].map(([key, rows]) => [key, new Set(rows.map(row => String(row.id)))]))
    const served = projectContentHtml(document, { origin: runtime_config().site.url, canReadPrivate: false, entryTargets: state.index.entries, attachments, folders: [... folderTargets.values()], folderTargets })
    return { nodes: served!.nodes, metadata, directory: policy_attachment_directory(served!.nodes, attachments, folderTargets, members),
      publication_hash: row ? publication_hash(row, metadata, state) : null,
      has_base: !! old, required: requires_renewal(old, metadata.scope, item.kind) }
  })
}
function requires_renewal(old: Stored | undefined, scope: Validated['metadata']['scope'], kind: PolicyKind) {
  return kind !== 'document' && (! old || ! digest(snapshot(old).scope).equals(digest(scope)))
}
export async function save_draft(actor: AuthUser, input: z.infer<typeof draft_input>) {
  return transaction(async (c) => {
    await lock_title_namespace(c)
    const item = await lock_for_write(c, input.key, actor)
    const editor = await check_edit_lease(c, item, actor, input.lease)
    const old = await current(c, input.key)
    const existing = await draft(c, input.key)
    if (Number(existing?.draft_revision ?? 0) !== input.revision || (existing?.id ?? null) !== input.draft_id || (old?.id ?? null) !== input.base_id
      || (existing && existing.base_id !== input.base_id && existing.base_id !== input.rebase_from)) {
      throw conflict()
    }
    const { source, restored_from } = input
    if (restored_from) {
      const [[origin]] = await c.execute<RowDataPacket[]>(
        'SELECT id FROM content_versions WHERE entry_id=? AND id=CAST(? AS UNSIGNED) AND version IS NOT NULL',
        [item.entry_id, restored_from],
      )
      if (! origin)
        throw conflict()
    }
    const document = parse_policy_draft(source)
    const [[workspace]] = await c.execute<RowDataPacket[]>('SELECT entry_id FROM content_legal_workspaces WHERE entry_id=? FOR SHARE', [item.entry_id])
    if (! workspace)
      throw new ApiError(503, '协议附件空间尚未初始化')
    const metadata = document.meta && { ... document.meta, summary: document.meta.summary ?? document.meta.description ?? '',
      scope: { audience: '', fields: '', purpose: '', retention: '', ... document.meta.scope } }
    const { revision, id } = await save_draft_version(c, {
      kind: 'legal', entry_id: item.entry_id, actor: actor.id, existing, source, document, metadata,
      base_id: input.base_id, restored_id: restored_from ?? existing?.restored_id ?? null,
    })
    await enqueue_draft_refresh(c, 'legal', { id: item.entry_id, list: ! existing })
    await require_unexpired_lease(c, editor, item.session_expires_ms)
    return { revision, id }
  })
}

export async function discard_draft(input: z.infer<typeof discard_input>, auth: AuthUser) {
  await transaction(async (c) => {
    const item = await lock_for_write(c, input.key, auth)
    const editor = await check_edit_lease(c, item, auth, input.lease)
    const row = await draft(c, input.key)
    if (! row || row.id !== input.draft_id || Number(row.draft_revision) !== input.revision)
      throw conflict()
    await c.execute('DELETE FROM content_versions WHERE id=? AND entry_id=? AND draft_slot=1', [row.id, item.entry_id])
    await enqueue_draft_refresh(c, 'legal', { id: item.entry_id, list: true })
    await require_unexpired_lease(c, editor, item.session_expires_ms)
  })
}
export async function publish(actor: AuthUser, input: z.infer<typeof publish_input>) {
  return transaction(async (c) => {
    await lock_title_namespace(c)
    const item = await lock_for_write(c, input.key, actor)
    const hash = digest(input)
    const [[prior]] = await c.execute<RowDataPacket[]>(`SELECT CAST(v.id AS CHAR) id,s.publish_hash,v.version,v.effective_at
      FROM policy_version_settings s JOIN content_versions v ON v.id=s.version_id
      WHERE s.published_by=? AND s.publish_id=UUID_TO_BIN(?)`, [actor.id, input.submission_id])
    if (prior) {
      if (! hash.equals(prior.publish_hash))
        throw conflict()
      return {
        id: String(prior.id), version: Number(prior.version), effective_at: (prior.effective_at as Date).toISOString(),
      }
    }
    const editor = await check_edit_lease(c, item, actor, input.lease)
    const row = await draft(c, input.key)
    const old = await current(c, input.key)
    if (! row || row.id !== input.draft_id || Number(row.draft_revision) !== input.revision || row.base_id !== input.base_id || (old?.id ?? null) !== input.base_id)
      throw conflict()
    const { source } = row
    const { document, metadata } = validate(source, item.kind)
    if ((item.kind === 'document') !== (input.mode === 'document') || (requires_renewal(old, metadata.scope, item.kind) && input.mode !== 'renew'))
      throw new ApiError(400, '请核对是否需要重新回答')
    const [[clock]] = await c.execute<RowDataPacket[]>(`SELECT UTC_TIMESTAMP(3) instant,MAX(version) last_version,
      MAX(IF(cancelled_at IS NULL,effective_at,NULL)) last_time FROM content_versions WHERE entry_id=?`, [item.entry_id])
    const when = input.effective_at ? new Date(input.effective_at) : clock!.instant as Date
    if ((old?.id ?? null) !== ((await current(c, input.key))?.id ?? null))
      throw conflict()
    if (clock!.last_time > clock!.instant || when < clock!.instant || when <= clock!.last_time)
      throw new ApiError(409, '排期或生效时间冲突，请刷新')
    const version = Number(clock!.last_version ?? 0) + 1
    const epoch = item.kind === 'document' ? null : Number(old?.confirmation_epoch ?? 0) + Number(input.mode === 'renew')
    const [[pending]] = await c.execute<RowDataPacket[]>(`SELECT id FROM content_transfer_sessions WHERE scope_id=?
      AND status IN ('uploading','verifying','queued','running') AND expires_at>UTC_TIMESTAMP(6) LIMIT 1 FOR UPDATE`, [item.entry_id])
    if (pending)
      throw new ApiError(409, '请等待上传和图片处理完成，再发布此版本')
    const state = await publication_state(c, item.entry_id, source, document, 'UPDATE')
    if (publication_hash(row, metadata, state) !== input.publication_hash)
      throw new ApiError(409, '引用或附件已更新，请重新预览后发布')
    const published_metadata = { ... metadata, change_summary: input.reason }
    const { index } = state
    const { id, source_hash } = await insert_content_version(c, {
      source, source_revision: row.source_revision, document, index, confidential: false,
      metadata: published_metadata, policy_body_v1: policy_body_hash(document),
    }, {
      entry_id: item.entry_id, revision: row.draft_revision, base_id: row.base_id, restored_id: row.restored_id,
      created_by: row.created_by, updated_by: row.updated_by,
    }, { version, actor: actor.id, schedule: { published_at: clock!.instant, effective_at: when } })
    const content = digest({ format: 4, key: item.key, kind: item.kind, source: source_hash.toString('hex'),
      metadata: published_metadata, targets: index.signedTargets }).toString('hex')
    // Immediate publication and activation share a single directory refresh.
    const notified_at = when > clock!.instant ? null : clock!.instant
    await c.execute(`INSERT INTO policy_version_settings (version_id,version,policy_id,entry_id,confirmation_epoch,content_hash,
      hash_version,published_by,publish_id,publish_hash,notified_at) VALUES (?,?,?,?,?,?,3,?,UUID_TO_BIN(?),?,?)`,
    [id, version, item.policy_id, item.entry_id, epoch, content, actor.id, input.submission_id, hash, notified_at])
    if (state.members.length) {
      await c.execute('UPDATE content_attachments SET frozen_at_version=?,updated_at=updated_at WHERE entry_id=? AND parent_id<>0 AND frozen_at_version IS NULL', [version, item.entry_id])
    }
    else {
      await c.execute('DELETE FROM content_attachments WHERE entry_id=? AND parent_id<>0 AND file_name=\'\' AND frozen_at_version IS NULL', [item.entry_id])
    }
    await c.execute('UPDATE content_legal_workspaces SET namespace_revision=namespace_revision+1 WHERE entry_id=?', [item.entry_id])
    await enqueue_workspace_change(c, Number(item.entry_id), { attachments: true })
    await c.execute('DELETE FROM content_versions WHERE id=? AND draft_slot=1', [row.id])
    await enqueue_draft_refresh(c, 'legal', { id: item.entry_id, list: true })
    await enqueue_content_refresh(c, [policy_directory_resource])
    await require_unexpired_lease(c, editor, item.session_expires_ms)
    await update_draft_lease(c, editor.id, true)
    return { id, version, effective_at: when.toISOString() }
  })
}
export async function cancel(actor: AuthUser, key: string, id: string) {
  await transaction(async (c) => {
    const item = await lock_for_write(c, key, actor)
    const [r] = await c.execute<import('mysql2/promise').ResultSetHeader>('UPDATE content_versions SET cancelled_at=UTC_TIMESTAMP(6),cancelled_by=? WHERE id=CAST(? AS UNSIGNED) AND entry_id=? AND version IS NOT NULL AND cancelled_at IS NULL AND effective_at>UTC_TIMESTAMP(6)', [actor.id, id, item.entry_id])
    if (! r.affectedRows)
      throw conflict()
    await enqueue_content_refresh(c, [policy_directory_resource])
  })
}
export async function stats(key: string, version?: number) {
  return transaction(async (c) => {
    const latest = await current(c, key)
    if (! latest || latest.kind === 'document')
      return null
    const [versions] = await c.execute<RowDataPacket[]>(`SELECT v.version,s.confirmation_epoch,v.effective_at FROM content_versions v
      JOIN policy_version_settings s ON s.version_id=v.id WHERE s.policy_id=? AND ${active} ORDER BY v.version`, [latest.policy_id])
    const index = version ? versions.findIndex(v => v.version === version) : versions.length - 1
    if (index < 0)
      throw new ApiError(404, '版本不存在')
    const until = versions[index + 1]?.effective_at ?? null
    return response_counts(c, { ... latest, confirmation_epoch: versions[index]!.confirmation_epoch }, until)
  })
}

async function response_counts(c: Connection, target: Pick<Stored, 'confirmation_epoch' | 'kind' | 'policy_id'>, until: Date | null) {
  const [[r]] = await c.execute<RowDataPacket[]>(`SELECT UTC_TIMESTAMP(3) instant,COUNT(*) total,
   COUNT(IF(d.decision IN ('accepted','acknowledged') AND a.confirmation_epoch=?,1,NULL)) confirmed,
   COUNT(IF(d.decision='declined' AND (?='sharing' OR a.confirmation_epoch=?),1,NULL)) declined,
   COUNT(IF(d.decision='withdrawn',1,NULL)) withdrawn,COUNT(IF(d.id IS NULL,1,NULL)) unanswered
   FROM users u
   LEFT JOIN account_policy_decisions d ON d.id=(SELECT MAX(x.id) FROM account_policy_decisions x WHERE x.user_id=u.id AND x.policy_id=? AND (? IS NULL OR x.decided_at<?))
   LEFT JOIN policy_version_settings a ON a.version_id=d.policy_version_id WHERE (? IS NULL OR u.created_at<?)`,
  [target.confirmation_epoch, target.kind, target.confirmation_epoch, target.policy_id, until, until, until, until])
  const { total, confirmed, declined, withdrawn, unanswered } = r!
  return { at: (until ?? r!.instant as Date).toISOString(), total: Number(total), confirmed: Number(confirmed),
    declined: Number(declined), withdrawn: Number(withdrawn), unanswered: Number(unanswered),
    renew: total - confirmed - declined - withdrawn - unanswered }
}

export async function overview(key: string) {
  const rows = await version_rows(key)
  const live = rows.find(row => row.live)
  const first = live ?? rows[0]
  const item = first
    ? managed_item(key, first.entry_id, first.kind, live?.title ?? '')
    : await get_policy_item(key)
  // Only statistics can fail independently. Keep the cards available for a stats-only retry.
  const currentStats = live && live.kind !== 'document'
    ? await response_counts(db, live, null).catch(() => null)
    : null
  return { item, versions: rows.map(version_item), currentStats }
}
