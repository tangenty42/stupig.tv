import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { runtime_config } from '@config/loader'
import mysql from 'mysql2/promise'
import { initialize_cli_environment } from '../../config/lib/environment.mjs'
import { run_migrations } from '../migration/local'

// Explicit local integration test. No live user accounts, SMS or Turnstile.
initialize_cli_environment()
assert.equal(process.env.NODE_ENV, 'development')
const config = runtime_config()
const origin = 'https://localhost:3042'
assert.equal(config.db.host, '127.0.0.1')
assert.equal(new URL(config.site.url).origin, origin)
const remote = process.argv.includes('--thirdsword')
if (remote) {
  assert.equal(config.thirdsword?.apiOrigin, 'https://localhost:4180')
  assert.equal(config.thirdsword.collectOrigin, 'https://localhost:4181')
}
else {
  config.thirdsword = null
}
assert(process.env.MYSQL_DEV_ROOT_PASSWORD)
const name = `stupig_limits_qa_${randomUUID().replaceAll('-', '')}`
assert.match(name, /^stupig_limits_qa_[a-f0-9]{32}$/)
const local = { host: config.db.host, port: config.db.port, user: 'root', password: process.env.MYSQL_DEV_ROOT_PASSWORD }
// A separate process owns a separate pool. Both processes wait until the
// schema and imports are ready before contending for the very first row.
async function compete(nonce, device_id) {
  const { consume_challenge } = await import('@server/services/device-challenge.service')
  const { execute_action } = await import('@server/services/actions.service')
  const outcome = async (task) => {
    try {
      await task
      return 200
    }
    catch (error) {
      if (! error.statusCode)
        throw error
      return error.statusCode
    }
  }
  return Promise.all([
    outcome(consume_challenge(nonce)),
    outcome(execute_action({ action: 'sms.send', purpose: 'change_password', identification: 'disabled', device_id, phone: '13300000000' }, async () => true)),
  ])
}

if (process.send) {
  const [fixture] = await once(process, 'message')
  assert.match(fixture.name, /^stupig_limits_qa_[a-f0-9]{32}$/)
  Object.assign(config.db, local, { name: fixture.name })
  const { db } = await import('@server/lib/db')
  try {
    const [[current]] = await db.query('SELECT DATABASE() AS name')
    assert.equal(current.name, fixture.name)
    process.send('ready')
    await once(process, 'message')
    process.send(await compete(fixture.nonce, fixture.device))
  }
  finally {
    await db.end()
    process.disconnect()
  }
}
else {
  await verify()
}

async function verify() {
  const conn = await mysql.createConnection({ ... local, multipleStatements: true })
  let pool
  let created = false
  try {
    await conn.query(`CREATE DATABASE \`${name}\``)
    created = true
    await conn.changeUser({ database: name })
    const options = { database_config: { ... config.db, ... local, name }, maintenance: true }
    await run_migrations({ ... options, through: '20261214030000_auth_device_limits.sql' })
    const prior = randomUUID()
    await conn.execute(`INSERT INTO users(id,username,phone,password_hash) VALUES(7,'fixture','13500000001','unused')`)
    await conn.execute(`INSERT INTO user_login_sessions(id,user_id,identity_token,login_at,last_seen_at,expires_at) VALUES(9,7,?,NOW(),NOW(),NOW()+INTERVAL 1 DAY)`, [prior])
    await conn.execute(`INSERT INTO user_login_session_tokens(session_id,token_hash,expires_at) VALUES(9,REPEAT('a',64),NOW()+INTERVAL 1 DAY)`)
    await conn.execute(`INSERT INTO otp_send_logs(phone,identity_token,purpose,requested_at,cooldown_until,thirdsword_key) VALUES('13500000001',?,'login',NOW(),NOW()+INTERVAL 60 SECOND,?)`, [prior, randomBytes(32)])
    const blocked = async () => assert.rejects(run_migrations(options), { code: 'active_action_limits' })
    await blocked()
    const [[original]] = await conn.query('SELECT identity_token FROM user_login_sessions WHERE id=9')
    assert.equal(original.identity_token, prior)
    await conn.query('UPDATE otp_send_logs SET requested_at=UTC_DATE()-INTERVAL 1 DAY')
    await blocked() // Cross-day cooldown alone still protects the old table.
    await conn.query('UPDATE otp_send_logs SET requested_at=UTC_DATE(), cooldown_until=UTC_TIMESTAMP()-INTERVAL 1 SECOND')
    await blocked() // Daily budget remains after the cooldown.
    await conn.query('UPDATE otp_send_logs SET requested_at=UTC_DATE()-INTERVAL 1 DAY')
    await conn.query('INSERT INTO auth_device_windows VALUES (RANDOM_BYTES(32),JSON_ARRAY(1),UTC_TIMESTAMP()+INTERVAL 1 HOUR)')
    await blocked()
    await conn.query('UPDATE auth_device_windows SET expires_at=UTC_TIMESTAMP()')
    await run_migrations({ ... options, through: '20261214040000_action_logs.sql' })
    await conn.query('INSERT INTO auth_device_uses(nonce,expires_at) VALUES (RANDOM_BYTES(16),UTC_TIMESTAMP()+INTERVAL 1 HOUR)')
    await blocked()
    await conn.query('UPDATE auth_device_uses SET expires_at=UTC_TIMESTAMP()')
    await conn.query('UPDATE otp_send_logs SET cooldown_until=NOW()+INTERVAL 1 HOUR')
    await blocked()
    const [[old]] = await conn.query('SELECT COUNT(*) n FROM otp_send_logs WHERE cooldown_until>NOW()')
    assert.equal(old.n, 1)
    const [[empty]] = await conn.query('SELECT COUNT(*) n FROM action_log_subjects')
    assert.equal(empty.n, 0)
    await conn.query('UPDATE otp_send_logs SET cooldown_until=NOW()')
    await run_migrations({ ... options, through: '20261220154300_action_audit_timeline.sql' })
    // Exercise the maintenance cutover with every retained kind and both expired and live detail reads.
    await conn.query(`INSERT INTO action_access_audit(actor_user_id,access_type,action_log_id,target_user_id,match_count,created_at,expires_at)
      VALUES (101,'detail',1,NULL,NULL,NOW()-INTERVAL 2 DAY,NOW()-INTERVAL 1 DAY),
             (101,'detail',2,NULL,NULL,NOW(),NOW()+INTERVAL 1 DAY),
             (101,'inspect',1,NULL,NULL,NOW(),NOW()+INTERVAL 1 DAY),
             (101,'search',2,NULL,NULL,NOW(),NOW()+INTERVAL 1 DAY),
             (101,'resource',2,NULL,NULL,NOW(),NOW()+INTERVAL 1 DAY),
             (101,'search_query',NULL,NULL,1,NOW(),NOW()+INTERVAL 1 DAY),
             (101,'user_query',NULL,7,0,NOW(),NOW()+INTERVAL 1 DAY),
             (101,'decision_query',NULL,7,2,NOW(),NOW()+INTERVAL 1 DAY),
             (101,'session_query',NULL,7,NULL,NOW(),'9999-12-31 23:59:59.999')`)
    const [before] = await conn.query('SELECT * FROM action_access_audit ORDER BY id')
    assert.equal(before.length, 9)
    await run_migrations({ ... options, through: '20261220163300_retire_action_detail_audit.sql' })
    const [after] = await conn.query('SELECT * FROM action_access_audit ORDER BY id')
    assert.deepEqual(after, before.filter(row => row.access_type !== 'detail'))
    assert.equal(after.length, 7)
    await run_migrations({ ... options, through: '20261220175300_action_search_audit.sql' })
    const [upgraded] = await conn.query('SELECT * FROM action_access_audit ORDER BY id')
    assert.deepEqual(upgraded, after.map(row => ({ ... row, query_from: null, query_to: null, search_query_id: null })))
    await conn.query(`INSERT INTO action_access_audit(actor_user_id,access_type,target_user_id,match_count,created_at,expires_at)
      VALUES(101,'decision_query',7,0,NOW()-INTERVAL 2 DAY,NOW()-INTERVAL 1 DAY)`)
    await run_migrations(options)
    const [retainedAudits] = await conn.query('SELECT * FROM action_access_audit ORDER BY id')
    assert.deepEqual(retainedAudits, upgraded.filter(row => row.access_type !== 'decision_query'))
    assert.equal(retainedAudits.length, 6)
    await assert.rejects(conn.query(`INSERT INTO action_access_audit(actor_user_id,access_type,target_user_id,match_count,created_at,expires_at)
      VALUES(101,'decision_query',7,1,NOW(),NOW()+INTERVAL 1 DAY)`), { code: 'ER_CHECK_CONSTRAINT_VIOLATED' })
    await assert.rejects(conn.query(`INSERT INTO action_access_audit(actor_user_id,action_log_id,access_type,created_at,expires_at)
      VALUES(101,1,'detail',NOW(),NOW()+INTERVAL 1 DAY)`), { code: 'ER_CHECK_CONSTRAINT_VIOLATED' })
    await conn.query('DELETE FROM action_access_audit WHERE actor_user_id=101')
    Object.assign(config.db, local, { name })
    config.app.captcha.debug = true
    config.app.otp.debug = true
    const { db } = await import('@server/lib/db')
    pool = db
    const [[target]] = await db.query('SELECT DATABASE() AS db_name')
    assert.equal(target.db_name, name)
    const { execute_action, execute_admin_action, preview_sms } = await import('@server/services/actions.service')
    const { admin_actions } = await import('@config/actions')
    const { ApiError } = await import('@server/errors/ApiError')
    const { consume_challenge } = await import('@server/services/device-challenge.service')
    const { sweep_actions, preview_deletions } = await import('@server/services/action-cleanup.service')
    const { inspect_action, action_detail, audit_detail, list_actions, audit_user_query } = await import('@server/services/action-admin.service')
    const ok = async () => true
    const tsi = { identification: 'new', thirdsword_app_id: 'Site', thirdsword_identity_id: randomUUID() }
    const registration = () => ({ action: 'auth.register', device_id: randomUUID(), ... tsi })
    const race = async (n, run, expected, status) => {
      const attempts = await Promise.allSettled(Array.from({ length: n }, (_, i) => run(i)))
      for (const result of attempts) {
        if (result.status === 'rejected' && result.reason.statusCode !== status)
          throw result.reason
      }
      assert.equal(attempts.filter(r => r.status === 'fulfilled').length, expected)
    }
    const saturated = await Promise.all(Array.from({ length: 10 }, () => db.getConnection()))
    let invoked = false
    try {
      await Promise.race([
        race(15, () => execute_action(registration(), async () => { invoked = true }), 0, 503),
        new Promise((_, reject) => setTimeout(() => reject(new Error('unbounded pool wait')), 5000).unref()),
      ])
    }
    finally { saturated.forEach(connection => connection.release()) }
    const recovered = await Promise.all(Array.from({ length: 10 }, () => db.getConnection()))
    recovered.forEach(connection => connection.release())
    assert.equal(invoked, false)
    const fixture = { name, nonce: randomUUID(), device: randomUUID() }
    const child = fork(new URL(import.meta.url), [], { timeout: 30000 })
    const done = once(child, 'exit')
    const message = () => Promise.race([once(child, 'message'), done.then(() => {
      throw new Error('QA child stopped')
    })])
    child.send(fixture)
    assert.equal((await message())[0], 'ready')
    const response = message()
    child.send('start')
    const [first, [second]] = await Promise.all([compete(fixture.nonce, fixture.device), response])
    assert.equal((await done)[0], 0)
    assert.deepEqual([first[0], second[0]].sort(), [200, 403])
    assert.deepEqual([first[1], second[1]].sort(), [200, 429])
    console.log('Separate process nonce and SMS contention passed')
    const nonce = randomUUID()
    await race(12, () => consume_challenge(nonce), 1, 403)
    await race(15, () => execute_action(registration(), ok), 5, 429)
    await execute_action({ ... registration(), thirdsword_app_id: 'site' }, ok)
    const viewer = { id: 7, is_admin: true, permissions: [] }
    const page = await list_actions({ limit: 2, app: 'Site', uuid: tsi.thirdsword_identity_id }, viewer)
    assert.equal(page.items.length, 2)
    assert.equal(page.summary[0].admitted, 5)
    assert.equal(page.summary[0].limited, 10)
    assert(! JSON.stringify(page).includes(tsi.thirdsword_identity_id))
    const next = await list_actions({ limit: 2, app: 'Site', uuid: tsi.thirdsword_identity_id, cursor: page.cursor }, viewer)
    assert(next.items.every(row => BigInt(row.id) < BigInt(page.items[1].id)))
    const last = await list_actions({ limit: 2, app: 'Site', uuid: tsi.thirdsword_identity_id, from: page.from, to: page.to, offset: 14 }, viewer)
    assert.equal(last.items.length, 1)
    assert.deepEqual(last.summary, page.summary)
    assert(BigInt(last.items[0].id) < BigInt(next.items[1].id))
    const id = page.items[0].id
    assert.equal((await inspect_action(id, 7)).uuid, tsi.thirdsword_identity_id)
    assert.equal((await action_detail(id, viewer)).id, id)
    const beyond = await list_actions({ limit: 2, app: 'Site', uuid: tsi.thirdsword_identity_id, cursor: { created_at: page.from, id: '1' } }, viewer)
    assert.equal(beyond.items.length, 0)
    assert.equal(beyond.summary[0].admitted, 5)
    const missing_id = randomUUID()
    const missing = await list_actions({ limit: 2, app: 'Site', uuid: missing_id, from: null }, viewer)
    assert.equal(missing.from, null)
    assert.deepEqual(missing.summary, [])
    const [queries] = await conn.query(`SELECT match_count FROM action_access_audit WHERE actor_user_id=7 AND access_type='search_query' AND action_log_id IS NULL ORDER BY match_count`)
    assert.deepEqual(queries.map(row => row.match_count), [0, 15, 15, 15, 15])
    const [[audit]] = await conn.query('SELECT COUNT(*) n FROM action_access_audit WHERE actor_user_id=7 AND action_log_id IS NOT NULL')
    assert.equal(audit.n, 6)
    assert.equal((await conn.query(`SELECT COUNT(*) n FROM action_access_audit WHERE access_type='detail'`))[0][0].n, 0)
    const reads = async () => (await list_actions({ scope: 'audit', action: ['search_query', 'search'], limit: 100 }, viewer)).items
    const events = await reads()
    const searches = events.filter(row => row.action === 'search_query').reverse()
    const hits = events.filter(row => row.action === 'search')
    const exactAction = await list_actions({ limit: 10, record_id: id }, viewer)
    assert.deepEqual(exactAction.items.map(row => row.id), [id])
    assert.equal(exactAction.summary[0].admitted + exactAction.summary[0].limited, 1)
    assert(! ('request_id' in exactAction.items[0]))
    assert(! ('request_id' in await action_detail(id, viewer)))
    const exactAudit = await list_actions({ limit: 10, scope: 'audit', record_id: hits[0].id }, viewer)
    assert.deepEqual(exactAudit.items, [hits[0]])
    assert.deepEqual(exactAudit.audits, [{ action: 'search', count: 1 }])
    assert.deepEqual(await audit_detail(hits[0].search_query_id, viewer), searches.find(row => row.id === hits[0].search_query_id))
    await assert.rejects(audit_detail(hits[0].id, { ... viewer, is_admin: false }), { statusCode: 403 })
    assert.equal(searches.length, 5)
    assert.equal(hits.length, 5)
    assert(! JSON.stringify(events).includes(tsi.thirdsword_identity_id))
    assert(! JSON.stringify(events).includes(missing_id))
    for (const [i, result] of [page, next, last, beyond, missing].entries()) {
      const query = searches[i]
      const uuid = result === missing ? missing_id : tsi.thirdsword_identity_id
      assert.equal(query.search.from, result.from)
      assert.equal(query.search.to, result.to)
      assert.equal(query.search.masked_uuid, `${uuid.slice(0, 8)}-…-${uuid.slice(- 10)}`)
      assert.equal(Date.parse(query.search.expires_at) - Date.parse(query.created_at), 24 * 3600000)
      const linked = hits.filter(row => row.search_query_id === query.id)
      assert.deepEqual(linked.map(row => row.action_log_id).sort(), result.items.map(row => row.id).sort())
      assert(linked.every(row => ! row.search && row.created_at === query.created_at && row.expires_at === query.expires_at))
    }
    const concurrent = await Promise.all([0, 1].map(offset => list_actions({
      limit: 1, offset, app: 'Site', uuid: tsi.thirdsword_identity_id, from: page.from, to: page.to,
    }, viewer)))
    const additional = (await reads()).filter(row => ! events.some(old => old.id === row.id))
    const parents = additional.filter(row => row.action === 'search_query')
    assert.equal(parents.length, 2)
    assert.deepEqual(parents.map(parent => additional.find(hit => hit.search_query_id === parent.id).action_log_id).sort(),
      concurrent.map(result => result.items[0].id).sort())
    const ttl = config.app.actionRetention
    const previousHours = ttl.accessAuditHours
    try {
      for (const hours of ['forever', 1]) {
        ttl.accessAuditHours = hours
        await list_actions({ limit: 1, app: 'Site', uuid: randomUUID() }, viewer)
        const [latest] = await reads()
        assert.equal(Date.parse(latest.search.expires_at) - Date.parse(latest.created_at), (hours === 'forever' ? 24 : 1) * 3600000)
        assert.equal(latest.expires_at === null, hours === 'forever')
      }
    }
    finally {
      ttl.accessAuditHours = previousHours
    }
    await conn.execute('UPDATE action_search_subjects SET created_at=UTC_TIMESTAMP(3)-INTERVAL 1 DAY,expires_at=UTC_TIMESTAMP(3) WHERE query_audit_id=?', [searches[0].id])
    const expiredHint = (await reads()).find(row => row.id === searches[0].id)
    assert.deepEqual(await audit_detail(searches[0].id, viewer), expiredHint)
    assert.deepEqual(expiredHint.search, { from: page.from, to: page.to, masked_uuid: null, expires_at: null })
    await assert.rejects(conn.query('UPDATE action_search_subjects SET expires_at=created_at+INTERVAL 25 HOUR'), { code: 'ER_CHECK_CONSTRAINT_VIOLATED' })
    await assert.rejects(conn.query(`UPDATE action_access_audit SET search_query_id=1 WHERE access_type='inspect'`), { code: 'ER_CHECK_CONSTRAINT_VIOLATED' })
    const login = randomUUID()
    await race(16, i => execute_action({ action: i % 2 ? 'auth.login.phone' : 'auth.login.password', device_id: login, identification: 'disabled' }, ok), 10, 429)
    await race(34, () => execute_action({ action: 'security.challenge', device_id: login, purpose: 'register', identification: 'not_required' }, ok), 30, 429)
    const sms = () => ({ action: 'sms.send', purpose: 'login', device_id: randomUUID(), identification: 'disabled' })
    for (const [i, common] of [{ phone: '13800000000' }, { device_id: randomUUID() }, { ... tsi }].entries()) {
      let calls = 0
      await race(12, j => execute_action({ ... sms(), phone: String(13900000000 + i * 100 + j), ... common }, async () => {
        calls ++
      }), 1, 429)
      assert.equal(calls, 1)
    }
    const device_id = randomUUID()
    const payload = { ... sms(), phone: '13700000000', device_id }
    await assert.rejects(execute_action(payload, async () => {
      throw new Error('timeout')
    }), /timeout/)
    assert(await preview_sms({ device_id }))
    assert(await preview_sms({ device_id: randomUUID(), phone: payload.phone }))
    const keys = config.app.actionKeys
    keys.versions.push({ version: 2, secret: randomUUID() })
    keys.current = 2
    await assert.rejects(execute_action(payload, ok), { statusCode: 429 })
    const [held] = await conn.query('SELECT * FROM performance_schema.metadata_locks WHERE OBJECT_TYPE=\'USER LEVEL LOCK\' AND OWNER_THREAD_ID IN (SELECT THREAD_ID FROM performance_schema.threads WHERE PROCESSLIST_DB=DATABASE())')
    assert.equal(held.length, 0)
    await conn.query('UPDATE action_log_subjects SET expires_at=UTC_TIMESTAMP(3) WHERE subject_type=\'thirdsword_identity\' AND action_log_id IN (SELECT id FROM action_logs WHERE action=\'auth.register\')')
    assert.equal(await inspect_action(id, 7), null)
    const count = async () => Number((await conn.query('SELECT COUNT(*) n FROM action_log_subjects WHERE subject_type=\'thirdsword_identity\' AND action_log_id IN (SELECT id FROM action_logs WHERE action=\'auth.register\')'))[0][0].n)
    const n = await count()
    assert(n > 0)
    const signal = new AbortController().signal
    config.app.actionRetention.mode = 'preview'
    assert.equal((await preview_deletions(signal)).find(row => row.table === 'action_search_subjects').ready, 1)
    await sweep_actions(signal)
    assert.equal(await count(), n)
    config.app.actionRetention.mode = 'enforce'
    await Promise.all([sweep_actions(signal), sweep_actions(signal)])
    assert.equal((await conn.execute('SELECT COUNT(*) n FROM action_search_subjects WHERE query_audit_id=?', [searches[0].id]))[0][0].n, 0)
    assert.deepEqual((await reads()).find(row => row.id === searches[0].id), expiredHint)
    assert.equal(await count(), 0)
    assert(await preview_sms({ device_id }))
    await conn.query('UPDATE action_logs SET status=\'pending\',created_at=UTC_TIMESTAMP(3)-INTERVAL 1 DAY,completed_at=NULL WHERE action=\'auth.register\' AND admitted=1')
    await sweep_actions(signal)
    const [[stale]] = await conn.query('SELECT COUNT(*) n FROM action_logs WHERE result_code=\'interrupted\'')
    assert.equal(stale.n, 6)
    await conn.query(`UPDATE action_logs SET created_at=NOW()-INTERVAL 2 DAY,expires_at=NOW()-INTERVAL 1 DAY WHERE action='auth.register'`)
    await conn.query(`UPDATE action_log_subjects SET expires_at=UTC_TIMESTAMP(3) WHERE action_log_id IN (SELECT id FROM action_logs WHERE action='auth.register')`)
    await conn.query('UPDATE action_access_audit SET expires_at=UTC_TIMESTAMP(3)')
    await conn.query('UPDATE auth_challenge_redemptions SET expires_at=UTC_TIMESTAMP(3) WHERE nonce=UUID_TO_BIN(?)', [nonce])
    config.app.actionRetention.mode = 'preview'
    const preview = await preview_deletions(signal)
    const main = preview.find(row => row.table === 'action_logs')
    assert.equal(main.total, 16)
    assert.equal(main.ready, 0)
    assert.equal(main.blocked, 16)
    assert.equal(preview.find(row => row.table === 'action_log_subjects').ready, 16)
    config.app.actionRetention.mode = 'enforce'
    const retention = { ... config.app.actionRetention }
    Object.assign(config.app.actionRetention, { scanLimit: 2, maxBatches: 5 })
    assert.deepEqual(await sweep_actions(signal), { retryAfterSeconds: retention.backlogIntervalSeconds })
    const partial = await preview_deletions(signal)
    assert.equal(partial.find(row => row.table === 'action_log_subjects').total, 14)
    assert.equal(partial.find(row => row.table === 'action_logs').blocked, 14)
    config.app.actionRetention.maxBatches = 50
    await sweep_actions(signal)
    Object.assign(config.app.actionRetention, retention)
    const [[remaining]] = await conn.query(`SELECT (SELECT COUNT(*) FROM action_logs WHERE action='auth.register') actions,
  (SELECT COUNT(*) FROM action_access_audit) audits,(SELECT COUNT(*) FROM auth_challenge_redemptions) redemptions`)
    assert.deepEqual({ ... remaining }, { actions: 0, audits: 0, redemptions: 1 })
    assert.equal((await conn.query('SELECT COUNT(*) n FROM action_search_subjects'))[0][0].n, 0)
    // Verify independent lifetimes on the actual DATETIME(3) columns and cleanup paths.
    const saved = structuredClone(config.app.actionRetention)
    try {
      const { logHours } = config.app.actionRetention
      logHours['legal.respond'] = 'forever'
      logHours['auth.register'] = 'forever'
      config.app.actionRetention.accessAuditHours = 'forever'
      const answer = { action: 'legal.respond', actor_user_id: 7, identification: 'not_required' }
      await execute_action(answer, ok)
      logHours['legal.respond'] = 48
      await execute_action(answer, ok)
      await execute_action({ action: 'auth.register', device_id: randomUUID(), identification: 'disabled' }, async complete => complete({ result_user_id: 7 }))
      const [entries] = await conn.query(`SELECT CAST(l.id AS CHAR) id,l.action,
        TIMESTAMPDIFF(HOUR,l.created_at,l.expires_at) hours,
        TIMESTAMPDIFF(HOUR,s.created_at,s.expires_at) subject_hours
        FROM action_logs l LEFT JOIN action_log_subjects s ON s.action_log_id=l.id
        WHERE l.action IN ('legal.respond','auth.register') ORDER BY l.id DESC LIMIT 3`)
      const [registration, timed, response] = entries
      assert.equal(registration.subject_hours, saved.subjectHours.device)
      assert.equal(timed.hours, 48)
      assert.equal(timed.subject_hours, null)
      assert.equal(response.subject_hours, null)
      assert.equal((await action_detail(response.id, viewer)).expires_at, null)
      assert.equal((await action_detail(registration.id, viewer)).expires_at, null)
      await audit_user_query(7, '9', 'user_query', 0)
      config.app.actionRetention.accessAuditHours = 72
      assert.ok((await action_detail(timed.id, viewer)).expires_at)
      await audit_user_query(7, '9', 'user_query', 2)
      await sweep_actions(signal)
      const [[audit]] = await conn.query(`SELECT COUNT(IF(expires_at='9999-12-31 23:59:59.999',1,NULL)) permanent,
        COUNT(IF(TIMESTAMPDIFF(HOUR,created_at,expires_at)=72,1,NULL)) timed FROM action_access_audit`)
      assert.deepEqual({ ... audit }, { permanent: 1, timed: 1 })
      const first = await list_actions({ limit: 1, user_id: '7' }, viewer)
      assert.equal(first.items[0].result_user_id, '7')
      assert.equal(first.items[0].actor_user_id, null)
      const more = await list_actions({ limit: 10, user_id: '7', cursor: first.cursor }, viewer)
      assert.deepEqual(more.summary, first.summary)
      assert.deepEqual(more.items.map(row => row.actor_user_id), ['7', '7'])
      logHours['admin.reset_password'] = 'forever'
      for (const action of admin_actions)
        await execute_admin_action(action, 12, 34, ok)
      const refused = new ApiError(400, 'cannot ban oneself')
      await assert.rejects(execute_admin_action('admin.ban', 12, 12, async () => {
        throw refused
      }), refused)
      const byUser = user_id => list_actions({ user_id, limit: 100 }, viewer)
      const actorPage = await byUser('12')
      const targetPage = await byUser('34')
      assert.equal(actorPage.items.length, admin_actions.length + 1)
      assert.equal(Number(actorPage.summary.find(row => row.action === 'admin.ban').admitted), 2)
      assert.equal(Number(targetPage.summary.find(row => row.action === 'admin.ban').admitted), 1)
      assert.deepEqual(actorPage.items.slice(1), targetPage.items)
      assert.deepEqual(targetPage.items.map(row => row.action), [... admin_actions].reverse())
      assert.equal(actorPage.items[0].status, 'failed')
      assert.equal(actorPage.items[0].target_user_id, '12')
      for (const row of targetPage.items) {
        assert.equal(row.actor_user_id, '12')
        assert.equal(row.target_user_id, '34')
        assert.equal(row.result_user_id, null)
        assert.equal(row.identification, 'not_required')
        assert.equal(row.status, 'succeeded')
        if (logHours[row.action] === 'forever')
          assert.equal(row.expires_at, null)
        else
          assert.equal(+ new Date(row.expires_at) - + new Date(row.created_at), logHours[row.action] * 3600000)
      }
      const adminLog = targetPage.items[0].id
      assert.equal((await action_detail(adminLog, viewer)).target_user_id, '34')
      const redacted = await action_detail(adminLog, { ... viewer, is_admin: false })
      for (const key of ['actor_user_id', 'target_user_id', 'result_user_id'])
        assert.equal(Object.hasOwn(redacted, key), false)
      assert.equal((await conn.query(`SELECT COUNT(*) n FROM action_log_subjects s JOIN action_logs l ON l.id=s.action_log_id WHERE l.target_user_id IS NOT NULL`))[0][0].n, 0)
      const violation = { code: 'ER_CHECK_CONSTRAINT_VIOLATED' }
      await audit_user_query(12, '34', 'phone_view')
      await audit_user_query(12, '12', 'phone_view')
      await audit_user_query(12, null, 'phone_filter', 0)
      await assert.rejects(audit_user_query(12, null, 'phone_view'), violation)
      await assert.rejects(audit_user_query(12, '34', 'phone_view', 1), violation)
      await assert.rejects(audit_user_query(12, '34', 'phone_filter', 1), violation)
      await assert.rejects(audit_user_query(12, null, 'phone_filter'), violation)
      const phoneReads = await list_actions({ scope: 'audit', action: ['phone_view', 'phone_filter'], limit: 5 }, viewer)
      assert.deepEqual(phoneReads.items.map(row => [row.action, row.target_user_id, row.match_count]), [
        ['phone_filter', null, '0'], ['phone_view', '12', null], ['phone_view', '34', null],
      ])
      await audit_user_query(12, '34', 'session_query')
      config.app.actionRetention.accessAuditHours = 'forever'
      await audit_user_query(12, '34', 'session_query')
      const [reads] = await conn.query(`SELECT actor_user_id, target_user_id, action_log_id, match_count, resource_read_id, resource_result,
        TIMESTAMPDIFF(HOUR,created_at,expires_at) hours, expires_at='9999-12-31 23:59:59.999' permanent
        FROM action_access_audit WHERE access_type='session_query' ORDER BY expires_at`)
      assert.equal(reads.length, 2)
      assert.equal(reads[0].hours, 72)
      assert.equal(reads[1].permanent, 1)
      for (const { hours: _hours, permanent: _permanent, ... read } of reads)
        assert.deepEqual(read, { actor_user_id: 12, target_user_id: 34, action_log_id: null, match_count: null, resource_read_id: null, resource_result: null })
      await assert.rejects(audit_user_query(12, '12', 'session_query'), violation)
      await assert.rejects(conn.query(`UPDATE action_access_audit SET match_count=1 WHERE access_type='session_query'`), violation)
      // Tied timestamps must paginate independently in each table.
      await conn.query(`UPDATE action_access_audit SET created_at=UTC_TIMESTAMP(3)-INTERVAL 1 MINUTE WHERE access_type='session_query'`)
      await conn.query(`UPDATE action_logs SET created_at=(SELECT created_at FROM action_access_audit WHERE access_type='session_query' LIMIT 1)
        WHERE action='admin.ban'`)
      const tied = async (scope) => {
        const query = { scope, action: ['admin.ban', 'session_query'], limit: 1 }
        const first = await list_actions(query, viewer)
        const second = await list_actions({ ... query, cursor: first.cursor }, viewer)
        const jump = await list_actions({ ... query, from: first.from, to: first.to, offset: 1 }, viewer)
        assert.deepEqual(jump.items, second.items)
        assert.deepEqual(jump.audits, first.audits)
        assert.deepEqual(jump.summary, first.summary)
        assert.equal(first.cursor.kind, scope)
        assert.equal(second.cursor, undefined)
        assert.equal(first.items[0].kind, scope)
        assert.equal(second.items[0].kind, scope)
        assert(BigInt(first.items[0].id) > BigInt(second.items[0].id))
        assert.equal(first.audits.length, scope === 'audit' ? 1 : 0)
        assert.equal(first.summary.length, scope === 'action' ? 1 : 0)
        assert.equal(Number(first.audits[0]?.count ?? first.summary[0].admitted), 2)
        return [... first.items, ... second.items]
      }
      await tied('action')
      const walk = await tied('audit')
      assert.equal(walk[0].expires_at, null)
      assert.equal(walk[0].match_count, null)
      assert.equal(walk[0].actor_user_id, '12')
      assert.equal(walk[0].target_user_id, '34')
      assert.equal((await list_actions({ scope: 'action', action: 'admin.ban', status: 'failed', limit: 1 }, viewer)).items[0].kind, 'action')
      const readsFor = async user_id => list_actions({ scope: 'audit', action: 'session_query', user_id, limit: 5 }, viewer)
      assert.deepEqual((await readsFor('12')).items, walk.slice(0, 2))
      assert.deepEqual((await readsFor('34')).items, walk.slice(0, 2))
      assert.equal((await readsFor('7')).items.length, 0)
      await conn.execute('UPDATE action_access_audit SET expires_at=UTC_TIMESTAMP(3) WHERE id=?', [walk[0].id])
      assert.deepEqual((await readsFor('34')).items, [walk[1]])
      for (const field of ['actor_user_id', 'target_user_id'])
        await assert.rejects(conn.execute(`UPDATE action_logs SET ${field}=NULL WHERE id=?`, [adminLog]), violation)
      await assert.rejects(conn.execute('UPDATE action_logs SET target_user_id=34 WHERE id=?', [registration.id]), violation)
      await assert.rejects(conn.execute('UPDATE action_logs SET result_user_id=34 WHERE id=?', [adminLog]), violation)
    }
    finally {
      Object.assign(config.app.actionRetention, saved)
    }
    const [[session]] = await conn.query(`SELECT device_id,token_hash FROM user_login_sessions s JOIN user_login_session_tokens t ON t.session_id=s.id WHERE s.id=9 AND t.expires_at>NOW()`)
    assert.equal(session.device_id, prior)
    assert.equal(session.token_hash, 'a'.repeat(64))
    const [plan] = await conn.execute(`EXPLAIN SELECT action_log_id FROM action_log_subjects WHERE thirdsword_app_id=? AND thirdsword_identity_id=UUID_TO_BIN(?) AND created_at>UTC_TIMESTAMP(3)-INTERVAL 1 DAY`, [tsi.thirdsword_app_id, tsi.thirdsword_identity_id])
    assert.equal(plan[0].key, 'by_identity')
    console.log('Concurrency, nonce, shared limits, key rotation, audit, pending and retention passed')
    if (remote) {
      const { prepare_security, verify_security } = await import('@server/services/device-observation.service')
      const digest = randomBytes(16).toString('hex')
      const event = () => ({ context: { device_id: randomUUID() }, node: { req: { headers: { origin } } } })
      async function collect(req, action) {
        const { proof, ticket } = await prepare_security(req, { action })
        assert(ticket, 'Local ThirdSword did not issue a collect ticket')
        const response = await fetch(`${config.thirdsword.collectOrigin}/v1/collect`, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
          headers: {
            'origin': origin,
            'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
            'content-type': 'application/json',
            'authorization': `Bearer ${ticket.collectTicket}`,
          },
          body: JSON.stringify({ appId: ticket.appId, attemptId: ticket.attemptId, collection: { status: 'ok', resume: { ... ticket.collector, digest } } }),
        })
        assert.equal(response.status, 200)
        const { eventId } = await response.json()
        return { device_proof: proof, event_id: eventId }
      }

      const first = event()
      const second = event()
      const local_id = first.context.device_id
      const check = await collect(first, 'login_password')
      const key = await verify_security(first, check, 'login_password')
      assert(key.thirdsword_identity_id)
      await assert.rejects(verify_security(first, check, 'login_password'), { statusCode: 403 })
      config.app.actions.rules.login.limit = 1
      await execute_action({ action: 'auth.login.password', device_id: local_id, ... key }, ok)
      const other = await verify_security(second, await collect(second, 'login_phone'), 'login_phone')
      await assert.rejects(execute_action({ action: 'auth.login.phone', device_id: second.context.device_id, ... other }, ok), { statusCode: 429 })
      const security = await verify_security(first, await collect(first, 'sms_login'), 'sms_login')
      await execute_action({ ... sms(), phone: '13600000000', device_id: local_id, ... security }, ok)
      const repeated = await verify_security(second, await collect(second, 'sms_register'), 'sms_register')
      const fresh = { ... sms(), purpose: 'register', device_id: second.context.device_id, phone: '13500000000' }
      assert.equal(await preview_sms(fresh), null)
      await assert.rejects(execute_action({ ... fresh, ... repeated }, ok), { statusCode: 429 })
      console.log('Local ThirdSword, replay rejection, cross-cookie login and SMS limits passed')
      config.thirdsword.apiOrigin = 'https://localhost:1'
      const { proof, ticket } = await prepare_security(first, { action: 'login_phone' })
      assert.equal(ticket, null)
      const degraded = await verify_security(first, { device_proof: proof }, 'login_phone')
      assert.equal(degraded.identification, 'unavailable')
      await assert.rejects(execute_action({ action: 'auth.login.phone', device_id: local_id, ... degraded }, ok), { statusCode: 429 })
      await execute_action({ action: 'auth.login.phone', device_id: randomUUID(), ... degraded }, ok)
      console.log('Provider outage preserves local limits and admits fresh devices')
    }
  }
  finally {
    await pool?.end()
    if (created)
      await conn.query(`DROP DATABASE \`${name}\``)
    await conn.end()
  }
}
