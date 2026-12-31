import type { PolicyDecision, PolicyKind, registration_terms } from '@shared/policies'
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import type { Stored } from './policy-store'
import { ApiError } from '@server/errors/ApiError'
import { db } from '@server/lib/db'
import { publish_refresh, sync_resource } from '@server/lib/sync'
import { transaction } from '@server/lib/transaction'
import { policy_answer, policy_choice_state, policy_id, policy_key } from '@shared/policies'
import * as z from 'zod'
import { execute_action, record_registration_answer } from './actions.service'
import { active, conflict, current, digest, live_id, lock_item, policy_entries, select_versions } from './policy-store'

const identity = { user_id: z.number().int().positive(), key: policy_key, submission_id: z.uuidv4() }
export const withdrawal = z.strictObject({
  ... identity, version_id: policy_id, content_hash: z.string().regex(/^[a-f0-9]{64}$/), previous: policy_id.nullable(),
})
export const choice = withdrawal.extend({ decision: policy_answer.exclude(['withdrawn']), source: z.enum(['settings', 'prompt']) })
type Input = z.infer<typeof withdrawal> | z.infer<typeof choice>
interface Last extends RowDataPacket {
  last_id: string | null
  answer: PolicyDecision | null
  answered_version: number | null
  answered_epoch: number | null
}
const last_columns = `CAST(d.id AS CHAR) last_id,d.decision answer,av.version answered_version,a.confirmation_epoch answered_epoch`
const last_join = `LEFT JOIN account_policy_decisions d ON d.id=(SELECT MAX(x.id) FROM account_policy_decisions x WHERE x.user_id=? AND x.policy_id=p.id)
 LEFT JOIN content_versions av ON av.id=d.policy_version_id LEFT JOIN policy_version_settings a ON a.version_id=d.policy_version_id`
export async function mine(user: number, session: number) {
  return transaction(async (c) => {
    const [rows] = await c.execute<(Stored & Last)[]>(`${select_versions(`${last_columns}, `)} ${last_join}
      WHERE v.id=${live_id} AND p.kind<>'document' ORDER BY p.sort_order,p.id`, [user])
    const [changes] = await c.execute<RowDataPacket[]>(`SELECT CAST(s.policy_id AS CHAR) pid,v.version,v.metadata->>'$.change_summary' change_summary
      FROM content_versions v JOIN policy_version_settings s ON s.version_id=v.id WHERE ${active} ORDER BY v.version`)
    const [[schedule]] = await c.query<RowDataPacket[]>(`SELECT (SELECT CONCAT(id,CHAR(45),UNIX_TIMESTAMP(login_at)) FROM user_login_sessions WHERE id=? AND user_id=?) login_session,MIN(v.effective_at) due
      FROM content_versions v JOIN policy_version_settings s ON s.version_id=v.id WHERE v.cancelled_at IS NULL AND v.effective_at>UTC_TIMESTAMP(6)`, [session, user])
    const items = rows.map((row) => {
      const { valid, pending, paused } = policy_choice_state(row.kind, row.confirmation_epoch, row)
      return {
        key: row.key, kind: row.kind, title: row.title, description: row.description, summary: row.summary,
        id: row.id, scope: row.scope, content_hash: row.content_hash, effective_at: row.effective_at,
        version: row.version, valid, pending, paused,
        answer: row.answer, previous: row.last_id, answered_version: row.answered_version,
        changes: changes.filter(r => r.pid === row.policy_id && r.version > (row.answered_version ?? 0) && r.version <= row.version).map(r => String(r.change_summary)),
      }
    })
    return { user_id: user, session: digest(['prompt', user, schedule?.login_session ?? session]).toString('hex'), due: (schedule?.due as Date | null)?.toISOString(), items }
  })
}
// A reader can change their answer more than once on the same version.
export async function version_decisions(user: number, key: string) {
  const [rows] = await db.execute<RowDataPacket[]>(`SELECT v.version,d.decision
    FROM content_entries e JOIN content_versions v ON v.entry_id=e.id
    JOIN account_policy_decisions d ON d.id=(SELECT MAX(x.id) FROM account_policy_decisions x
      WHERE x.user_id=? AND x.policy_version_id=v.id)
    WHERE e.\`key\`=? AND e.kind='legal' AND ${active}`, [user, key])
  return rows.map(row => ({ version: Number(row.version), decision: row.decision as PolicyDecision }))
}

export async function receipt(user: number, submission: string, c: PoolConnection | typeof db = db) {
  const [[row]] = await c.execute<RowDataPacket[]>('SELECT CAST(decision_id AS CHAR) id,payload_hash FROM account_policy_receipts WHERE user_id=? AND submission_id=UUID_TO_BIN(?)', [user, submission])
  return row
}
async function append(c: PoolConnection, user: number, row: Stored, decision: PolicyDecision, source: string, submission: string) {
  await c.execute('INSERT INTO account_policy_decisions(user_id,policy_id,policy_version_id,decision,source,submission_id) VALUES(?,?,?,?,?,UUID_TO_BIN(?))', [user, row.policy_id, row.id, decision, source, submission])
  const [[result]] = await c.query<RowDataPacket[]>('SELECT CAST(LAST_INSERT_ID() AS CHAR) id')
  return String(result!.id)
}
async function save_receipt(c: PoolConnection, user: number, submission: string, hash: Buffer, id: string) {
  await c.execute('INSERT INTO account_policy_receipts(user_id,submission_id,payload_hash,decision_id) VALUES(?,UUID_TO_BIN(?),?,?)', [user, submission, hash, id])
}
export async function decide_policy(user: number, input: Input) {
  return execute_action({ action: 'legal.respond', actor_user_id: user, identification: 'not_required' }, async (link) => {
    const { id, relation } = await commit_decision(user, input)
    link({ type: 'policy_decision', id, relation })
    publish_refresh({ resource: sync_resource('profile', user) })
    return { id }
  })
}

async function commit_decision(user: number, input: Input) {
  if (input.user_id !== user)
    throw new ApiError(403, '只能修改自己的选择')
  const hash = digest(input)
  return transaction(async (c) => {
    const item = await lock_item(c, input.key)
    await c.execute('SELECT id FROM users WHERE id=? FOR UPDATE', [user])
    if (item.kind === 'sharing')
      await c.execute('INSERT INTO account_social_privacy(user_id) VALUES(?) ON DUPLICATE KEY UPDATE user_id=?', [user, user])
    const old = await receipt(user, input.submission_id, c)
    if (old) {
      if (! hash.equals(old.payload_hash))
        throw conflict()
      return { id: String(old.id), relation: 'replayed' } as const
    }
    const row = await current(c, input.key)
    if (! row)
      throw conflict()
    const answer = 'decision' in input ? input.decision : 'withdrawn'
    const allowed: Record<PolicyKind, PolicyDecision[]> = { document: [], agreement: ['accepted', 'declined'], notice: ['acknowledged'], sharing: ['accepted', 'declined', 'withdrawn'] }
    if (! allowed[item.kind].includes(answer))
      throw new ApiError(400, '该事项不支持此选择')
    const [[last]] = await c.execute<Last[]>(`SELECT ${last_columns} FROM ${policy_entries} ${last_join} WHERE p.id=?`, [user, item.policy_id])
    if (input.version_id !== row.id || input.content_hash !== row.content_hash || input.previous !== last!.last_id)
      throw new ApiError(409, '协议版本或你的回答已更新，请重新确认')
    const prior = policy_choice_state(item.kind, row.confirmation_epoch, last!)
    const repeated = last!.answer === answer && (prior.off || last!.answered_epoch === row.confirmation_epoch)
    if (answer === 'withdrawn' && ! repeated && last!.answer !== 'accepted')
      throw conflict()
    if (item.kind === 'sharing' && ! repeated) {
      const field = input.key === 'story_visits' ? 'visits' : 'presence'
      const enable = answer === 'accepted'
      if (field === 'visits')
        await c.execute('DELETE FROM content_story_readers WHERE user_id=?', [user])
      await c.execute(`INSERT INTO account_social_privacy(user_id,${field},${field}_changed_at,${field}_epoch) VALUES(?,?,UTC_TIMESTAMP(6),?) AS incoming
       ON DUPLICATE KEY UPDATE ${field}=incoming.${field},${field}_changed_at=incoming.${field}_changed_at,${field}_epoch=incoming.${field}_epoch`, [user, enable, row.confirmation_epoch])
    }
    // A scheduled version can take effect while the transaction holds the policy lock.
    if ((await current(c, input.key))?.id !== row.id)
      throw new ApiError(409, '协议版本或你的回答已更新，请重新确认')
    const target = repeated ? last!.last_id! : await append(c, user, row, answer, 'source' in input ? input.source : 'settings', input.submission_id)
    await save_receipt(c, user, input.submission_id, hash, target)
    return { id: target, relation: repeated ? 'reused' : 'created' } as const
  })
}

type Acceptance = z.infer<typeof registration_terms>
export async function require_registration_terms(c: PoolConnection | typeof db = db) {
  const row = await current(c, 'terms')
  if (! row)
    throw new ApiError(503, '用户协议尚未生效，暂时无法注册')
  return row
}
export async function check_terms(input: Acceptance, c: PoolConnection | typeof db = db) {
  const row = await require_registration_terms(c)
  if (! input?.accepted || row.id !== input.version_id || row.content_hash !== input.content_hash)
    throw new ApiError(409, '用户协议已更新，请重新阅读并验证')
  return row
}
export async function create_account(username: string, phone: string, password: string, terms: Acceptance) {
  return transaction(async (c) => {
    await lock_item(c, 'terms')
    const row = await check_terms(terms, c)
    const [result] = await c.execute<ResultSetHeader>('INSERT INTO users(username,phone,password_hash) VALUES(?,?,?)', [username, phone, password])
      .catch((error: unknown) => {
        // The preflight lookup can race another registration. Only a collision on users is a name/phone conflict.
        if ((error as { code?: string })?.code === 'ER_DUP_ENTRY')
          throw new ApiError(409, '用户名或手机号已存在')
        throw error
      })
    await check_terms(terms, c)
    const id = await append(c, result.insertId, row, 'accepted', 'registration', terms.submission_id)
    await save_receipt(c, result.insertId, terms.submission_id, digest(terms), id)
    await record_registration_answer(c, result.insertId, id)
    return result.insertId
  })
}
