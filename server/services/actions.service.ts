import type { AdminAction, Rule } from '@config/actions'
import type { AuthOtpCooldownInput } from '@server/types/auth'
import type { ResourceRef } from '@shared/types/resource'
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import type { Alias, AuditInput, Hit, Input } from './action-policy'
import { randomUUID } from 'node:crypto'
import { includes_code } from '@config/actions'
import { runtime_config } from '@config/loader'
import { ApiError, SmsUnconfirmed } from '@server/errors/ApiError'
import { db } from '@server/lib/db'
import { log_error } from '@server/lib/log'
import { decide, local_aliases, locks, permanent_expiry, subjects } from './action-policy'

type Rules = [string, Rule][]
function matching(action: Input['action']) {
  return Object.entries(runtime_config().app.actions.rules).filter(([,r]) => includes_code(r.actions, action)).sort(([a], [b]) => a < b ? - 1 : 1)
}

// Each branch has one exact index prefix. Keep the type for rolling windows,
// and use decimal IDs for the SMS union even beyond Number.MAX_SAFE_INTEGER.
async function evaluate(c: PoolConnection, rules: Rules, aliases: Alias[], now: Date) {
  const history: Hit[] = []
  for (const a of aliases) {
    const relevant = rules.filter(([,r]) => includes_code(r.subjects, a.type))
    if (! relevant.length)
      continue
    const width = Math.max(... relevant.map(([,r]) => r.aggregation === 'union' ? 86400 : r.windowSeconds))
    const actions = [... new Set(relevant.flatMap(([, rule]) => rule.actions))]
    const remote = a.type === 'thirdsword_identity'
    const where = remote ? 's.thirdsword_app_id=? AND s.thirdsword_identity_id=UUID_TO_BIN(?)' : 's.subject_type=? AND s.key_version=? AND s.subject_hash=?'
    const [rows] = await c.execute<(RowDataPacket & Hit)[]>(`
      SELECT CAST(l.id AS CHAR) AS id,l.action,s.created_at,l.cooldown_until,s.subject_type AS type
      FROM action_log_subjects s JOIN action_logs l ON l.id=s.action_log_id
      WHERE ${where} AND s.created_at>? AND s.created_at<=? AND s.expires_at>? AND l.expires_at>? AND l.admitted=1
        AND l.action IN (${actions.map(() => '?').join(',')})`,
    [... (remote ? [a.app, a.id] : [a.type, a.version, a.hash]), new Date(+ now - width * 1000), now, now, now, ... actions])
    history.push(... rows)
  }
  return decide(+ now, rules, history)
}

async function clock(c: PoolConnection) {
  const [[row]] = await c.execute<RowDataPacket[]>('SELECT UTC_TIMESTAMP(3) AS instant')
  return row!.instant as Date
}

export async function preview_sms({ device_id, phone }: AuthOtpCooldownInput) {
  const keys = runtime_config().app.actionKeys
  const aliases = local_aliases(keys, 'device', device_id)
  if (phone)
    aliases.push(... local_aliases(keys, 'phone', phone))
  const c = await db.getConnection()
  try {
    await c.beginTransaction()
    const { retry } = await evaluate(c, matching('sms.send'), aliases, await clock(c))
    await c.commit()
    c.release()
    return retry ? new Date(retry).toISOString() : null
  }
  catch {
    c.destroy()
    throw new ApiError(503, '暂时无法查询冷却时间')
  }
}

async function write_reservation(c: PoolConnection, input: Input | AuditInput, aliases: Alias[], rules: Rules, request: string) {
  const now = await clock(c)
  const { actions, actionRetention: retention } = runtime_config().app
  const d = await evaluate(c, rules, aliases, now)
  const hours = retention.logHours[input.action]
  const expires = hours === 'forever' ? new Date(permanent_expiry) : new Date(+ now + hours * 3600000)
  await c.execute(`INSERT INTO action_logs
    (request_id,action,purpose,identification,policy_version,created_at,admitted,status,result_code,denied_by,cooldown_until,retry_at,completed_at,expires_at,actor_user_id,target_user_id)
    VALUES(UUID_TO_BIN(?),?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  [request, input.action, 'purpose' in input ? input.purpose : null, input.identification, actions.policyVersion, now, ! d.denied, d.denied ? 'rate_limited' : 'pending', d.code ?? null, d.denied ?? null, d.cooldown ? new Date(d.cooldown) : null, d.retry ? new Date(d.retry) : null, d.denied ? now : null, expires,
    'actor_user_id' in input ? input.actor_user_id ?? null : null, 'target_user_id' in input ? input.target_user_id : null])
  for (const a of aliases) {
    if (! a.write)
      continue
    const values = a.type === 'thirdsword_identity' ? [a.app, a.id, null, null] : [null, null, a.version, a.hash]
    await c.execute(`INSERT INTO action_log_subjects
      (action_log_id,subject_type,thirdsword_app_id,thirdsword_identity_id,key_version,subject_hash,created_at,expires_at)
      VALUES (LAST_INSERT_ID(),?,?,UUID_TO_BIN(?),?,?,?,?)`,
    [a.type, ... values, now, new Date(Math.min(+ expires, + now + retention.subjectHours[a.type] * 3600000))])
  }
  return d.code
}

const busy = () => new ApiError(503, '请求繁忙，请稍后重试')
const unavailable = () => new ApiError(503, '请求暂时无法处理，请稍后重试')
// mysql2 cannot remove individual queued waiters. Bound outstanding checkouts
// and return late grants directly, without ever using them for a reservation.
let waiting = 0
async function checkout(deadline: number) {
  const remaining = deadline - performance.now()
  if (remaining <= 0 || waiting >= 100)
    throw busy()
  const pending = db.getConnection()
  waiting ++
  return new Promise<PoolConnection>((resolve, reject) => {
    let expired = false
    const timer = setTimeout(() => {
      expired = true
      reject(busy())
    }, remaining)
    pending.then((connection) => {
      waiting --
      clearTimeout(timer)
      if (expired || performance.now() >= deadline) {
        connection.release()
        reject(busy())
      }
      else {
        resolve(connection)
      }
    }, () => {
      waiting --
      clearTimeout(timer)
      reject(unavailable())
    })
  })
}

async function reserve_action(input: Input | AuditInput, request: string) {
  const config = runtime_config()
  const aliases = subjects(input, config.app.actionKeys)
  const rules: Rules = 'device_id' in input ? matching(input.action) : []
  const names = locks(config.db.name, rules, aliases)
  const deadline = performance.now() + 2000
  const c = await checkout(deadline)
  const held: string[] = []
  let safe = true
  let committing = false
  let transaction = false
  try {
    for (const name of names) {
      const wait = deadline - performance.now()
      if (wait <= 0)
        throw busy()
      safe = false
      const [[row]] = await c.execute<RowDataPacket[]>('SELECT GET_LOCK(?,?) AS acquired', [name, wait / 1000])
      safe = row?.acquired === 1 || row?.acquired === 0
      if (row?.acquired !== 1)
        throw safe ? busy() : unavailable()
      held.push(name)
    }
    if (performance.now() >= deadline)
      throw busy()
    transaction = true
    await c.beginTransaction()
    const code = await write_reservation(c, input, aliases, rules, request)
    if (performance.now() >= deadline)
      throw busy()
    committing = true
    await c.commit()
    transaction = false
    return code
  }
  catch (error) {
    if (! committing) {
      if (transaction) {
        try {
          await c.rollback()
        }
        catch { safe = false }
      }
      throw error instanceof ApiError ? error : unavailable()
    }
    safe = false
  }
  finally {
    for (const name of held.reverse()) {
      try {
        const [[row]] = await c.execute<RowDataPacket[]>('SELECT RELEASE_LOCK(?) AS released', [name])
        if (row?.released !== 1)
          safe = false
      }
      catch { safe = false }
    }
    if (safe) {
      c.release()
    }
    else {
      c.destroy()
      log_error('Action connection discarded', { request })
    }
  }
  // An ambiguous COMMIT must never cause another reservation. Only this
  // invocation owns the fresh UUID and has not yet entered the callback.
  const recovery = await checkout(deadline)
  try {
    const [[receipt]] = await recovery.execute<RowDataPacket[]>('SELECT admitted,result_code FROM action_logs WHERE request_id=UUID_TO_BIN(?) AND status IN (\'pending\',\'rate_limited\') AND expires_at>UTC_TIMESTAMP(3)', [request])
    if (! receipt)
      throw unavailable()
    return receipt.admitted ? undefined : String(receipt.result_code)
  }
  finally { recovery.release() }
}

type Completion = ResourceRef | { result_user_id: number }

type Outcome = 'succeeded' | 'failed' | 'unknown'

async function write_completion(c: PoolConnection | typeof db, request: string, status: Outcome, code: string, completion?: Completion) {
  const resource = completion && 'type' in completion ? completion : null
  const user = completion && 'result_user_id' in completion ? completion.result_user_id : null
  return c.execute<ResultSetHeader>(`UPDATE action_logs SET status=?,result_code=?,completed_at=UTC_TIMESTAMP(3),resource_type=?,resource_id=?,resource_relation=?,result_user_id=?
    WHERE request_id=UUID_TO_BIN(?) AND admitted=1 AND (status='pending' OR (status='unknown' AND result_code='interrupted' AND ?<>'unknown'))`, [status, code, resource?.type ?? null, resource?.id ?? null, resource?.relation ?? null, user, request, status])
}

// The account, receipt and decision must commit together with this log. No separate reservation or retry.
export async function record_registration_answer(c: PoolConnection, actor_user_id: number, decision_id: string) {
  const request = randomUUID()
  await write_reservation(c, { action: 'legal.respond', actor_user_id, identification: 'not_required' }, [], [], request)
  const [result] = await write_completion(c, request, 'succeeded', 'ok', { type: 'policy_decision', id: decision_id, relation: 'created' })
  if (result.affectedRows !== 1)
    throw unavailable()
}

async function finish_action(request: string, status: Outcome, code: string, completion?: Completion) {
  for (let i = 0; i < 3; i ++) {
    try {
      await write_completion(db, request, status, code, completion)
      return
    }
    catch { /* Retry only the conditional UPDATE. */ }
  }
  log_error('Action completion pending', { request })
}

export function execute_admin_action<T>(action: AdminAction, actor_user_id: number, target_user_id: number, run: () => Promise<T>) {
  return execute_action({ action, actor_user_id, target_user_id, identification: 'not_required' }, () => run())
}

export async function execute_action<T>(
  input: Input | AuditInput,
  run: (complete: (ref: Completion) => void) => Promise<T>,
) {
  const request = randomUUID()
  const denied = await reserve_action(input, request)
  if (denied)
    throw new ApiError(429, denied === 'daily_limit' ? '已达到发送上限' : input.action === 'sms.send' ? '验证码发送过于频繁，请稍后重试' : '操作过于频繁，请稍后重试')
  try {
    let completion: Completion | undefined
    const value = await run((ref) => {
      completion = ref
    })
    await finish_action(request, 'succeeded', 'ok', completion)
    return value
  }
  catch (error) {
    const status = error instanceof ApiError ? error.statusCode : 500
    const refused = input.action === 'sms.send' && status === 502 && ! (error instanceof SmsUnconfirmed)
    const known = status < 500 || refused
    await finish_action(request, known ? 'failed' : 'unknown', refused ? 'supplier_rejected' : error instanceof SmsUnconfirmed ? 'supplier_unconfirmed' : status === 401 ? 'credentials' : status === 409 ? 'conflict' : known ? 'rejected' : 'indeterminate')
    throw error
  }
}
