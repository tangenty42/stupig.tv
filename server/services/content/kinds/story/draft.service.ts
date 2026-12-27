import type { AuthUser } from '@server/types/auth'
import type { ContentDraftSnapshot, ContentDraftSummary, DraftCommand, DraftLease, DraftReceipt, DraftResult } from '@shared/types/content-draft'
import type { Connection, RowDataPacket } from 'mysql2/promise'
import type { DraftRow } from './draft.repository'
import { createHash, randomBytes } from 'node:crypto'
import { ApiError } from '@server/errors/ApiError'
import { database_now } from '@server/lib/database-time'
import { db } from '@server/lib/db'
import { wire_resource } from '@server/lib/sync-channel'
import { draft_lease_ms } from '@shared/content-draft'
import { story_html_template } from '@shared/content-story-html'
import { settings } from '@shared/settings'
import { archiveLintMessage } from '@stupig/stml/lint-codes'
import { require_draft_actor } from '../../drafts/draft-auth.service'
import { acquire_draft_lease, holds_draft_lease } from '../../drafts/lease.repository'
import { lock_title_namespace } from '../../references/reference-history.service'
import { stml_parser_version, stml_source_hash } from '../../stml-version'
import { enqueue_content_refresh } from '../../sync-outbox.repository'
import { draft_title } from './draft-summary'
import { draft_select, reset_story_draft, story_drafts, update_draft_navigation, write_story_draft } from './draft.repository'
import { story_publication } from './story-version.repository'
import { create_story, delete_story, update_story } from './story.service'

const hash = (value: string) => createHash('sha256').update(value).digest('hex')

interface DraftBinding extends RowDataPacket { id: string, story_id: number | null, entry_id: string }
class DraftBindingChanged extends ApiError {
  constructor() { super(409, '云端草稿已变化，请重新连接') }
}

async function snapshot(connection: Connection, row: DraftRow, actor: AuthUser, lease?: DraftLease): Promise<ContentDraftSnapshot> {
  const now = await database_now(connection)
  const remaining = Math.max(0, Number(row.until_ms ?? 0) - now)
  return {
    id: row.id, story_id: row.story_id === null ? null : Number(row.story_id), source: row.source,
    draft_revision: Number(row.draft_revision), namespace_revision: Number(row.live_namespace_revision ?? row.namespace_revision),
    title_revision: Number(row.live_title_revision ?? row.title_revision),
    published_main_revision: row.published_main_revision === null ? null : Number(row.published_main_revision),
    unpublished_changes: Boolean(row.unpublished_changes),
    lease_epoch: Number(row.lease_epoch), occupied: remaining > 0, owned: remaining > 0 && holds_draft_lease(row, actor, lease),
    lease_remaining_ms: remaining, updated_at: new Date(row.updated_at).toISOString(), channel: wire_resource(`content_draft:${row.id}`),
  }
}

async function read_row(connection: Connection, id: string, read_only = false) {
  const [rows] = await connection.execute<DraftRow[]>(`${draft_select} WHERE d.id = ? FOR ${read_only ? 'SHARE' : 'UPDATE'}`, [id])
  if (! rows[0])
    throw new ApiError(404, '云端草稿不存在或已被删除')
  return rows[0]
}

/** Deadlock retries retain the exact command identity and payload. */
async function transaction<T>(action: (connection: Connection) => Promise<T>, prepare?: (connection: Connection) => Promise<void>): Promise<T> {
  for (let attempt = 0; ; attempt ++) {
    const connection = await db.getConnection()
    try {
      await prepare?.(connection)
      await connection.beginTransaction()
      const result = await action(connection)
      await connection.commit()
      return result
    }
    catch (error) {
      await connection.rollback()
      if (attempt < 2 && (error instanceof DraftBindingChanged || (error as { code?: string }).code === 'ER_LOCK_DEADLOCK'))
        continue
      throw error
    }
    finally { connection.release() }
  }
}

async function lock_draft(connection: Connection, binding: DraftBinding, exclusive: boolean, lightweight = false, read_only = false) {
  const title = lightweight ? null : await lock_title_namespace(connection, exclusive)
  const story_id = binding.story_id
  if (! lightweight && story_id !== null)
    await connection.execute(`SELECT id FROM content_stories WHERE id = ? FOR ${read_only ? 'SHARE' : 'UPDATE'}`, [story_id])
  if (! lightweight)
    await connection.execute(`SELECT id FROM content_entries WHERE id = ? AND kind='story' FOR ${read_only ? 'SHARE' : 'UPDATE'}`, [binding.entry_id])
  const row = await read_row(connection, binding.id, read_only)
  // First publication can bind a story after the routing read. Retry rather
  // than acquiring a story lock after the draft lock.
  if (row.story_id !== binding.story_id)
    throw new DraftBindingChanged()
  return { row, title }
}

function draft_transaction<T>(target: { id?: string, story_id?: number }, options: { exclusive?: boolean, lightweight?: boolean, read_only?: boolean }, action: (connection: Connection, locked: Awaited<ReturnType<typeof lock_draft>>) => Promise<T>) {
  let binding: DraftBinding
  return transaction(async connection => action(connection, await lock_draft(connection, binding, options.exclusive ?? false, options.lightweight, options.read_only)), async (connection) => {
    // Autocommit ends this routing snapshot before BEGIN. The first business
    // snapshot must follow the title/story/draft locks, including lock waits.
    const [rows] = await connection.execute<DraftBinding[]>(`SELECT d.id,d.story_id,CAST(d.entry_id AS CHAR) entry_id FROM content_story_drafts d
      JOIN content_entries e ON e.id=d.entry_id AND e.kind='story' WHERE ${target.id ? 'd.id' : 'd.story_id'} = ?`, [target.id ?? target.story_id ?? null])
    if (! rows[0])
      throw new ApiError(404, target.id ? '云端草稿不存在或已被删除' : '云端草稿不存在，请先核对数据库迁移')
    binding = rows[0]
  })
}

export async function get_draft(actor: AuthUser, input: { id?: string, story_id?: number, lease?: DraftLease }): Promise<DraftResult> {
  return draft_transaction(input, { read_only: true }, async (connection, { row }) => {
    await require_draft_actor(connection, actor, 'story')
    return { snapshot: await snapshot(connection, row, actor, input.lease) }
  })
}

export async function list_drafts(actor: AuthUser) {
  return transaction(async (connection) => {
    await require_draft_actor(connection, actor, 'story')
    const [rows] = await connection.execute<RowDataPacket[]>(`SELECT d.id,d.story_id,LEFT(v.source,4096) AS prefix,CHAR_LENGTH(v.source)<=4096 AS complete,v.updated_at
      FROM ${story_drafts} WHERE (d.story_id IS NULL OR d.unpublished_changes=1) ORDER BY v.updated_at DESC,d.id DESC`)
    const items: ContentDraftSummary[] = rows.map(row => ({ id: String(row.id), story_id: row.story_id === null ? null : Number(row.story_id), title: draft_title(String(row.prefix), Boolean(row.complete)), updated_at: new Date(row.updated_at).toISOString() }))
    return { items, channel: wire_resource('content_drafts:all') }
  })
}

export async function create_draft(actor: AuthUser, request_id: string): Promise<DraftResult> {
  return transaction(async (connection) => {
    const title = await lock_title_namespace(connection)
    await require_draft_actor(connection, actor, 'story')
    const id = randomBytes(16).toString('hex')
    const source = story_html_template()
    await connection.execute('INSERT INTO content_entries(kind,created_by) VALUES (\'story\',?)', [actor.id])
    const [[created]] = await connection.query<RowDataPacket[]>('SELECT CAST(LAST_INSERT_ID() AS CHAR) id')
    const entry_id = String(created!.id)
    await connection.execute(`INSERT INTO content_versions (entry_id,revision,source,source_revision,source_hash,parser_version,created_by,updated_by)
      VALUES (?,1,?,1,?,?,?,?)`, [entry_id, source, stml_source_hash(source), stml_parser_version, actor.id, actor.id])
    await connection.execute(`INSERT INTO content_story_drafts (id,entry_id,create_request_id,title_revision,created_by)
      VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE id=id`, [id, entry_id, request_id, title.revision, actor.id])
    const [rows] = await connection.execute<DraftRow[]>(`${draft_select} WHERE d.created_by = ? AND d.create_request_id = ? FOR UPDATE`, [actor.id, request_id])
    const row = rows[0]!
    if (row.id === id)
      await enqueue_content_refresh(connection, ['content_drafts:all'])
    else
      await connection.execute('DELETE FROM content_entries WHERE id=?', [entry_id])
    // On retry the temporary entry has already been deleted. Use the original binding.
    return { snapshot: await snapshot(connection, row, actor) }
  })
}

export async function acquire_draft(actor: AuthUser, input: { id: string, expected_epoch: number, page_id: string, token: string }): Promise<DraftResult> {
  return draft_transaction(input, {}, async (connection, { row }) => {
    await require_draft_actor(connection, actor, 'story')
    const now = await database_now(connection)
    const candidate = { page_id: input.page_id, token: input.token, epoch: input.expected_epoch + 1 }
    if (Number(row.until_ms ?? 0) > now || Number(row.lease_epoch) !== input.expected_epoch)
      return { snapshot: await snapshot(connection, row, actor, candidate) }
    await acquire_draft_lease(connection, input.id, actor, input.page_id, input.token)
    await enqueue_content_refresh(connection, [`content_draft:${input.id}`])
    return { snapshot: await snapshot(connection, await read_row(connection, input.id), actor, candidate) }
  })
}

export async function command_draft(actor: AuthUser, input: DraftCommand): Promise<DraftResult> {
  const options = { exclusive: ['publish', 'delete', 'reset'].includes(input.kind), lightweight: input.kind === 'sync' && input.source === undefined }
  return draft_transaction(input, options, async (connection, { row, title }) => {
    await require_draft_actor(connection, actor, 'story')
    const fingerprint = hash(JSON.stringify(input))
    const holder = holds_draft_lease(row, actor, input.lease)
    const reply = async (receipt: DraftReceipt) => ({
      receipt, snapshot: await snapshot(connection, await read_row(connection, input.id), actor, input.lease),
    })
    // A released/expired holder may learn its last result, never renew from it.
    if (holder && Number(row.last_command_seq) === input.seq && row.last_command_hash === fingerprint && row.last_command_result) {
      const receipt = typeof row.last_command_result === 'string' ? JSON.parse(row.last_command_result) : row.last_command_result
      return reply(receipt as DraftReceipt)
    }
    if (! holder || Number(row.until_ms ?? 0) <= await database_now(connection))
      return reply({ seq: input.seq, kind: input.kind, ok: false, error: 'lease_lost', message: '编辑权已变更，请重新连接' })
    if (input.seq !== Number(row.last_command_seq) + 1)
      return reply({ seq: input.seq, kind: input.kind, ok: false, error: 'command_order', message: '命令顺序已变化，请重新核对云端草稿' })
    let receipt: DraftReceipt = { seq: input.seq, kind: input.kind, ok: true, story_id: row.story_id }
    await connection.query('SAVEPOINT draft_effects')
    try {
      if (input.source !== undefined) {
        if (Buffer.byteLength(input.source, 'utf8') > settings.app.content.kinds.story.sourceMaxBytes)
          throw new ApiError(413, archiveLintMessage({ code: 'SE01', message: '正文超过大小限制' }), { code: 'STML_DIAGNOSTIC', details: { from: 0 } })
        const [[scope]] = row.story_id === null ? [[]] : await connection.execute<RowDataPacket[]>('SELECT namespace_revision FROM content_stories WHERE id=?', [row.story_id])
        const hash = await write_story_draft(connection, row, input.source, actor.id)
        await update_draft_navigation(connection, row.id, row.entry_id, Number(scope?.namespace_revision ?? 0), title!.revision, hash)
        await enqueue_content_refresh(connection, [`content_draft:${input.id}`, 'content_drafts:all'])
      }
      if (receipt.ok && ['publish', 'reset'].includes(input.kind) && input.expected_revision !== Number(row.draft_revision))
        receipt = { ... receipt, ok: false, error: 'snapshot_changed', message: '云端草稿已变化，请重新核对后操作' }
      if (receipt.ok && input.kind === 'publish') {
        const story_id = row.story_id ?? await create_story(actor.id, row.source, { connection, title: title!, entry_id: Number(row.entry_id) })
        if (row.story_id === null) {
          receipt = { ... receipt, story_id, main_revision: 1 }
        }
        else {
          const [mains] = await connection.execute<RowDataPacket[]>(`SELECT v.version revision FROM ${story_publication} WHERE s.id=? FOR UPDATE`, [row.story_id])
          if (Number(mains[0]!.revision) !== Number(row.published_main_revision))
            throw new ApiError(409, '正式正文与草稿发布基线不一致，请联系管理员')
          const result = await update_story(Number(row.story_id), row.source, Number(row.published_main_revision), { connection, title: title!, actor_id: actor.id })
          receipt = { ... receipt, main_revision: result.revision }
        }
        const [[main]] = await connection.execute<RowDataPacket[]>(`SELECT v.source,CAST(v.id AS CHAR) id,v.version,s.namespace_revision
          FROM ${story_publication} WHERE s.id=?`, [story_id])
        const latest_draft = await read_row(connection, row.id)
        await write_story_draft(connection, latest_draft, main!.source, actor.id, main!.id)
        await connection.execute(`UPDATE content_story_drafts SET story_id=?,namespace_revision=?,published_main_revision=?,unpublished_changes=0 WHERE id=?`,
          [story_id, main!.namespace_revision, main!.version, input.id])
      }
      if (receipt.ok && input.kind === 'reset' && row.story_id) {
        await reset_story_draft(connection, row, actor.id, title!.revision)
      }
      if (receipt.ok && (input.kind === 'delete' || (input.kind === 'reset' && ! row.story_id))) {
        if (row.story_id)
          await delete_story(Number(row.story_id), actor.id, { connection, title: title! })
        else
          await connection.execute('DELETE FROM content_entries WHERE id = ?', [row.entry_id])
        await enqueue_content_refresh(connection, [`content_draft:${input.id}`, 'content_drafts:all'])
        if (Number(row.until_ms ?? 0) <= await database_now(connection))
          throw new ApiError(409, '编辑租约已过期，请核对云端草稿')
        await require_draft_actor(connection, actor, 'story')
        return { snapshot: null, receipt }
      }
    }
    catch (error) {
      if (! (error instanceof ApiError) || ! [400, 409, 413].includes(error.statusCode))
        throw error
      await connection.query('ROLLBACK TO SAVEPOINT draft_effects')
      receipt = { ... receipt, ok: false, error: 'validation_failed', message: error.message }
      if (error.public_data?.code === 'STML_DIAGNOSTIC')
        receipt.diagnostic_from = error.public_data.details.from
    }
    if (Number(row.until_ms ?? 0) <= await database_now(connection))
      throw new ApiError(409, '编辑租约已过期，请核对云端草稿')
    await require_draft_actor(connection, actor, 'story')
    await connection.execute(`UPDATE content_story_drafts SET last_command_seq = ?, last_command_hash = ?, last_command_result = CAST(? AS JSON),
      lease_until = ${receipt.ok && input.kind === 'release' ? 'NULL' : 'TIMESTAMPADD(MICROSECOND, ?, CURRENT_TIMESTAMP(3))'} WHERE id = ?`,
    [input.seq, fingerprint, JSON.stringify(receipt), ... (receipt.ok && input.kind === 'release' ? [] : [draft_lease_ms() * 1000]), input.id])
    if (receipt.ok && input.kind !== 'sync')
      await enqueue_content_refresh(connection, [`content_draft:${input.id}`, 'content_drafts:all'])
    return reply(receipt)
  })
}
