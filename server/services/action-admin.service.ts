import type { AuthUser } from '@server/types/auth'
import type { ResourceRelation, UnavailableResource } from '@shared/types/resource'
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import { randomUUID } from 'node:crypto'
import { logged_actions } from '@config/actions'
import { runtime_config } from '@config/loader'
import { ApiError } from '@server/errors/ApiError'
import { db } from '@server/lib/db'
import { record_id as id } from '@shared/record-id'
import * as z from 'zod'
import { permanent_expiry } from './action-policy'
import { policy_decision } from './resources/legal'

type Viewer = Pick<AuthUser, 'id' | 'is_admin' | 'permissions'>
const active_actions = `l.action IN (${logged_actions.options.map(() => '?').join(',')})`

const time = z.iso.datetime({ precision: 3 })
const label = z.string().min(1).max(64)
const selection = z.union([label, z.array(label).max(256)]).optional()
const record_kind = z.enum(['action', 'audit'])
export const filters = z.strictObject({
  scope: record_kind.optional(),
  from: time.nullish(), to: time.optional(), action: selection, purpose: selection,
  status: selection, result_code: selection, denied_by: selection, record_id: id.optional(), user_id: id.optional(),
  cursor: z.strictObject({ created_at: time, id, kind: record_kind.optional() }).optional(),
  offset: z.number().int().nonnegative().optional(), limit: z.number().int().positive().default(50),
})
export const exact = filters.extend({ app: z.string().regex(/^[\w-]{1,128}$/), uuid: z.uuid() })
export const target = z.strictObject({ id })
interface RecordRow {
  actor_user_id?: string | null
  target_user_id?: string | null
  result_user_id?: string | null
  id: string
  action: z.infer<typeof logged_actions>
  purpose: string | null
  identification: string
  policy_version: string
  created_at: Date
  admitted: number
  status: string
  result_code: string | null
  denied_by: string | null
  cooldown_until: Date | null
  retry_at: Date | null
  completed_at: Date | null
  expires_at: Date
}
const columns = `CAST(l.id AS CHAR) id,l.action,l.purpose,l.identification,l.policy_version,l.created_at,l.admitted,l.status,l.result_code,l.denied_by,l.cooldown_until,l.retry_at,l.completed_at,l.expires_at`
function select_columns(viewer: Viewer) {
  return viewer.is_admin ? `${columns},CAST(l.actor_user_id AS CHAR) actor_user_id,CAST(l.target_user_id AS CHAR) target_user_id,CAST(l.result_user_id AS CHAR) result_user_id` : columns
}
function present(row: RecordRow, viewer: Viewer) {
  const expires = row.expires_at.toISOString()
  return {
    kind: 'action' as const,
    ... (viewer.is_admin ? { actor_user_id: row.actor_user_id ?? null, target_user_id: row.target_user_id ?? null, result_user_id: row.result_user_id ?? null } : {}),
    id: row.id, action: row.action, purpose: row.purpose,
    identification: row.identification, policy_version: row.policy_version,
    admitted: Boolean(row.admitted), status: row.status, result_code: row.result_code, denied_by: row.denied_by,
    created_at: row.created_at.toISOString(), expires_at: expires === permanent_expiry ? null : expires,
    completed_at: row.completed_at?.toISOString(), cooldown_until: row.cooldown_until?.toISOString(), retry_at: row.retry_at?.toISOString(),
  }
}
function audit_expiry() {
  const hours = runtime_config().app.actionRetention.accessAuditHours
  const expiry = hours === 'forever' ? '?' : 'TIMESTAMPADD(HOUR,?,UTC_TIMESTAMP(3))'
  const value = hours === 'forever' ? new Date(permanent_expiry) : hours
  return { expiry, value }
}

async function audit_search(actor: number, uuid: string, start: Date | null, end: Date, matches: number, ids: string[]) {
  const { expiry, value } = audit_expiry()
  const hours = runtime_config().app.actionRetention.subjectHours.thirdsword_identity
  const hint = (uuid.slice(0, 8) + uuid.slice(- 10)).toLowerCase()
  const connection = await db.getConnection()
  try {
    await connection.beginTransaction()
    await connection.execute(`INSERT INTO action_access_audit(actor_user_id,access_type,created_at,expires_at,match_count,query_from,query_to)
      VALUES(?,'search_query',UTC_TIMESTAMP(3),${expiry},?,?,?)`, [actor, value, matches, start, end])
    // Read the unsigned ID as text on this connection. All hits share the query's exact lifetime.
    const [[query]] = await connection.execute<RowDataPacket[]>(`SELECT CAST(id AS CHAR) id,created_at,expires_at
      FROM action_access_audit WHERE id=LAST_INSERT_ID()`)
    if (! query)
      throw new Error('Missing search audit')
    const hint_expiry = new Date(Math.min(+ query.expires_at, + query.created_at + hours * 3600000))
    await connection.execute(`INSERT INTO action_search_subjects(query_audit_id,uuid_hint,created_at,expires_at)
      VALUES(?,?,?,?)`, [query.id, hint, query.created_at, hint_expiry])
    const batch_size = 1000
    for (let i = 0; i < ids.length; i += batch_size) {
      const batch = ids.slice(i, i + batch_size)
      await connection.execute(`INSERT INTO action_access_audit(actor_user_id,action_log_id,access_type,search_query_id,created_at,expires_at)
        VALUES ${batch.map(() => '(?,?,?,?,?,?)').join(',')}`,
      batch.flatMap(id => [actor, id, 'search', query.id, query.created_at, query.expires_at]))
    }
    await connection.commit()
  }
  catch (error) {
    try {
      await connection.rollback()
    }
    catch {
      connection.destroy()
      throw error
    }
    connection.release()
    throw error
  }
  connection.release()
}

export async function audit_user_query(actor: number, ... [user, type, count]: [string, 'user_query', number] | [string, 'session_query' | 'phone_view'] | [null, 'phone_filter', number]) {
  const { expiry, value } = audit_expiry()
  await db.execute(`INSERT INTO action_access_audit(actor_user_id,target_user_id,access_type,created_at,expires_at,match_count)
    VALUES(?,?,?,UTC_TIMESTAMP(3),${expiry},?)`, [actor, user, type, value, count ?? null])
}

type Query = z.infer<typeof filters> | z.infer<typeof exact>
interface Summary { action: string, admitted: number, limited: number, failed: number, unknown: number, disabled: number, inconclusive: number, degraded: number, required: number }
const access_types = ['inspect', 'search', 'search_query', 'resource', 'user_query', 'session_query', 'phone_view', 'phone_filter'] as const
type AccessType = typeof access_types[number]
interface AccessRow {
  id: string
  action: AccessType
  actor_user_id: string
  target_user_id: string | null
  action_log_id: string | null
  match_count: string | null
  search_query_id: string | null
  query_from: Date | null
  query_to: Date | null
  uuid_hint: string | null
  hint_expires_at: Date | null
  resource_result: 'pending' | 'resolved' | 'forbidden' | 'missing' | 'unsupported' | 'failed' | null
  created_at: Date
  expires_at: Date
}

function page_clause({ cursor, offset, limit }: Query, params: (Date | string)[]) {
  const order = ` ORDER BY l.created_at DESC,l.id DESC LIMIT ${limit + 1}`
  if (cursor) {
    const at = new Date(cursor.created_at)
    params.push(at, at, cursor.id)
    return ` AND (l.created_at<? OR (l.created_at=? AND l.id<CAST(? AS UNSIGNED)))${order}`
  }
  if (offset) {
    params.push(String(offset))
    return `${order} OFFSET ?`
  }
  return order
}

function record_filter(input: Query, start: Date | null, end: Date) {
  const clauses = ['l.created_at<=?', 'l.expires_at>UTC_TIMESTAMP(3)']
  const params: (Date | string)[] = [end]
  if (start) {
    clauses.unshift('l.created_at>=?')
    params.unshift(start)
  }
  if (input.record_id) {
    clauses.push('l.id=CAST(? AS UNSIGNED)')
    params.push(input.record_id)
  }
  return { clauses, params }
}

async function read_audits(input: Query, start: Date | null, end: Date) {
  const { clauses, params } = record_filter(input, start, end)
  clauses.push(`l.access_type IN (${access_types.map(() => '?').join(',')})`)
  params.push(... access_types)
  if (input.user_id) {
    clauses.push('(l.actor_user_id=CAST(? AS UNSIGNED) OR l.target_user_id=CAST(? AS UNSIGNED))')
    params.push(input.user_id, input.user_id)
  }
  if (input.action?.length) {
    const values = typeof input.action === 'string' ? [input.action] : [... new Set(input.action)]
    clauses.push(`l.access_type IN (${values.map(() => '?').join(',')})`)
    params.push(... values)
  }
  const where = `WHERE ${clauses.join(' AND ')}`
  const [groups] = await db.execute<(RowDataPacket & { action: AccessType, count: number })[]>(
    `SELECT l.access_type action,COUNT(*) count FROM action_access_audit l ${where} GROUP BY l.access_type ORDER BY l.access_type`, params,
  )
  const pagination = page_clause(input, params)
  return {
    summary: [],
    audits: groups.map(row => ({ action: row.action, count: Number(row.count) })),
    rows: await audit_rows(where + pagination, params),
  }
}

async function audit_rows(where: string, params: (Date | string)[]) {
  const [rows] = await db.execute<(RowDataPacket & AccessRow)[]>(`SELECT CAST(l.id AS CHAR) id,l.access_type action,
    CAST(l.actor_user_id AS CHAR) actor_user_id,CAST(l.target_user_id AS CHAR) target_user_id,
    CAST(l.action_log_id AS CHAR) action_log_id,CAST(l.match_count AS CHAR) match_count,l.resource_result,l.created_at,l.expires_at,
    CAST(l.search_query_id AS CHAR) search_query_id,l.query_from,l.query_to,h.uuid_hint,h.expires_at hint_expires_at
    FROM action_access_audit l LEFT JOIN action_search_subjects h ON h.query_audit_id=l.id AND h.expires_at>UTC_TIMESTAMP(3)
    ${where}`, params)
  return rows.map((row) => {
    const expires = row.expires_at.toISOString()
    return {
      kind: 'audit' as const, id: row.id, action: row.action, actor_user_id: row.actor_user_id, target_user_id: row.target_user_id,
      action_log_id: row.action_log_id, match_count: row.match_count, resource_result: row.resource_result,
      search_query_id: row.search_query_id,
      search: row.action === 'search_query' && row.query_to
        ? {
            from: row.query_from?.toISOString() ?? null, to: row.query_to.toISOString(),
            masked_uuid: row.uuid_hint ? `${row.uuid_hint.slice(0, 8)}-…-${row.uuid_hint.slice(8)}` : null,
            expires_at: row.hint_expires_at?.toISOString() ?? null,
          }
        : null,
      created_at: row.created_at.toISOString(), expires_at: expires === permanent_expiry ? null : expires,
    }
  })
}

export async function audit_detail(id: string, actor: Viewer) {
  if (! actor.is_admin)
    throw new ApiError(403, '权限不足')
  const [row] = await audit_rows(`WHERE l.id=CAST(? AS UNSIGNED) AND l.expires_at>UTC_TIMESTAMP(3)
    AND l.access_type IN (${access_types.map(() => '?').join(',')})`, [id, ... access_types])
  if (! row)
    throw new ApiError(404, '查阅记录不存在或已过期')
  return row
}

async function read_actions(input: Query, actor: Viewer, start: Date | null, end: Date) {
  const { clauses, params } = record_filter(input, start, end)
  clauses.push(active_actions)
  params.push(... logged_actions.options)
  if (input.user_id) {
    clauses.push('(l.actor_user_id=CAST(? AS UNSIGNED) OR l.target_user_id=CAST(? AS UNSIGNED) OR l.result_user_id=CAST(? AS UNSIGNED))')
    params.push(input.user_id, input.user_id, input.user_id)
  }
  for (const field of ['action', 'purpose', 'status', 'result_code', 'denied_by'] as const) {
    const value = input[field]
    if (! value?.length)
      continue
    const values = typeof value === 'string' ? [value] : [... new Set(value)]
    clauses.push(`l.${field} IN (${values.map(() => '?').join(',')})`)
    params.push(... values)
  }
  let source = 'action_logs l'
  if ('uuid' in input) {
    source += ' JOIN action_log_subjects s ON l.id=s.action_log_id'
    clauses.push('s.thirdsword_app_id=? AND s.thirdsword_identity_id=UUID_TO_BIN(?) AND s.expires_at>UTC_TIMESTAMP(3)')
    params.push(input.app, input.uuid)
  }
  const base = `FROM ${source} WHERE ${clauses.join(' AND ')}`
  const [groups] = await db.execute<(RowDataPacket & Summary)[]>(`SELECT l.action,COUNT(IF(l.admitted,1,NULL)) admitted,
 COUNT(IF(l.status='rate_limited',1,NULL)) limited,COUNT(IF(l.status='failed',1,NULL)) failed,COUNT(IF(l.status='unknown',1,NULL)) unknown,
 COUNT(IF(l.identification='disabled',1,NULL)) disabled,COUNT(IF(l.identification IN ('ambiguous','insufficient'),1,NULL)) inconclusive,
 COUNT(IF(l.identification IN ('timeout','unavailable','configuration','upstream_limit'),1,NULL)) degraded,
 COUNT(IF(l.identification NOT IN ('disabled','not_required'),1,NULL)) required ${base} GROUP BY l.action ORDER BY l.action`, params)
  const pagination = page_clause(input, params)
  const [rows] = await db.execute<(RowDataPacket & RecordRow)[]>(`SELECT ${select_columns(actor)} ${base}${pagination}`, params)
  return { summary: groups as Summary[], audits: [], rows: rows.map(row => present(row, actor)) }
}

export async function list_actions(input: Query, actor: Viewer) {
  const scope = input.scope ?? 'action'
  if (! actor.is_admin && (input.user_id || scope !== 'action' || input.cursor?.kind === 'audit'))
    throw new ApiError(403, '权限不足')
  if (input.cursor && (input.cursor.kind ?? 'action') !== scope)
    throw new ApiError(400, '翻页游标与记录类型不匹配')
  if (input.cursor && input.offset !== undefined)
    throw new ApiError(400, '翻页游标与偏移量不能同时使用')
  if (scope === 'audit' && ('uuid' in input || input.status?.length || input.purpose?.length || input.result_code?.length || input.denied_by?.length))
    throw new ApiError(400, '受审计查阅记录不支持操作专属筛选条件')
  const [[clock]] = await db.execute<RowDataPacket[]>('SELECT UTC_TIMESTAMP(3) AS instant')
  const end = input.to ? new Date(input.to) : clock!.instant as Date
  // Omitted means the default day. Explicit null means the operator cleared the lower bound.
  const start = input.from === null ? null : new Date(input.from ?? + end - 86400000)
  if (start && + start >= + end)
    throw new ApiError(400, '请选择有效时间段')
  const { summary, audits, rows } = scope === 'audit'
    ? await read_audits(input, start, end)
    : await read_actions(input, actor, start, end)
  const items = rows.slice(0, input.limit)
  const matches = scope === 'audit'
    ? audits.reduce((total, group) => total + group.count, 0)
    : summary.reduce((total, group) => total + Number(group.admitted) + Number(group.limited), 0)
  if ('uuid' in input)
    await audit_search(actor.id, input.uuid, start, end, matches, items.map(row => row.id))
  if (input.user_id)
    await audit_user_query(actor.id, input.user_id, 'user_query', matches)
  const tail = items.at(- 1)
  return {
    from: start?.toISOString() ?? null, to: end.toISOString(), summary, audits, items,
    cursor: rows.length > items.length && tail ? { created_at: tail.created_at, kind: tail.kind, id: tail.id } : undefined,
  }
}

export async function action_detail(id: string, actor: Viewer) {
  const [[row]] = await db.execute<(RowDataPacket & RecordRow & { linked: number })[]>(`SELECT ${select_columns(actor)}, l.resource_type='policy_decision' AS linked FROM action_logs l WHERE l.id=CAST(? AS UNSIGNED) AND l.expires_at>UTC_TIMESTAMP(3) AND ${active_actions}`, [id, ... logged_actions.options])
  if (! row)
    throw new ApiError(404, '记录不存在或已过期')
  return { ... present(row, actor), linked: Boolean(row.linked) }
}

export async function action_resource(id: string, actor: Viewer) {
  const [[row]] = await db.execute<(RowDataPacket & { resource_id: string, resource_relation: ResourceRelation | null })[]>(`
    SELECT CAST(resource_id AS CHAR) resource_id, resource_relation FROM action_logs
    WHERE id=CAST(? AS UNSIGNED) AND expires_at>UTC_TIMESTAMP(3) AND status='succeeded' AND action='legal.respond' AND resource_type='policy_decision'`, [id])
  if (! row)
    return { type: 'missing' } as const
  // Commit the attempt before reading business data. Concurrent reads of the same log
  // must complete their own audit rows, even when they share an actor and timestamp.
  const read_id = randomUUID()
  const { expiry, value } = audit_expiry()
  await db.execute(`INSERT INTO action_access_audit
    (actor_user_id,action_log_id,access_type,created_at,expires_at,resource_read_id,resource_result)
    VALUES(?,?,'resource',UTC_TIMESTAMP(3),${expiry},UUID_TO_BIN(?),'pending')`, [actor.id, id, value, read_id])
  async function complete(outcome: UnavailableResource['type'] | 'resolved' | 'failed') {
    const [completed] = await db.execute<ResultSetHeader>(`UPDATE action_access_audit SET resource_result=?
      WHERE resource_read_id=UUID_TO_BIN(?) AND resource_result='pending'`, [outcome, read_id])
    if (completed.affectedRows !== 1)
      throw new ApiError(503, '无法完成查阅审计，请稍后重试')
  }
  let outcome: UnavailableResource['type'] | 'resolved' | 'failed' = 'failed'
  try {
    const result = await policy_decision(row.resource_id, actor)
    if (! ('data' in result)) {
      outcome = result.type
      return result
    }
    outcome = 'resolved'
    return { ... result, relation: row.resource_relation }
  }
  finally {
    await complete(outcome)
  }
}

export async function inspect_action(id: string, actor: number) {
  const [[row]] = await db.execute<RowDataPacket[]>(`SELECT s.thirdsword_app_id app,BIN_TO_UUID(s.thirdsword_identity_id) uuid,s.expires_at
 FROM action_log_subjects s JOIN action_logs l ON l.id=s.action_log_id
 WHERE l.id=CAST(? AS UNSIGNED) AND s.subject_type='thirdsword_identity' AND s.expires_at>UTC_TIMESTAMP(3) AND l.expires_at>UTC_TIMESTAMP(3) AND ${active_actions}`, [id, ... logged_actions.options])
  const { expiry, value } = audit_expiry()
  await db.execute(`INSERT INTO action_access_audit(actor_user_id,action_log_id,access_type,created_at,expires_at,match_count)
    VALUES(?,?,?,UTC_TIMESTAMP(3),${expiry},?)`, [actor, id, 'inspect', value, null])
  return row ? { app: String(row.app), uuid: String(row.uuid), expires_at: (row.expires_at as Date).toISOString() } : null
}
