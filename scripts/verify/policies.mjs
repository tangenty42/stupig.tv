import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { runtime_config } from '@config/loader'
import { policy_stml_source } from '@shared/policies'
import mysql from 'mysql2/promise'
import { initialize_cli_environment } from '../../config/lib/environment.mjs'
import { run_migrations } from '../migration/local'
import { acquire_policy_lease, draft_actor, save_policy_draft } from './draft-actor'

initialize_cli_environment()
const config = runtime_config()
assert.equal(process.env.NODE_ENV, 'development')
assert.equal(config.db.host, '127.0.0.1')
assert(process.env.MYSQL_DEV_ROOT_PASSWORD)
const name = `stupig_policies_qa_${randomUUID().replaceAll('-', '')}`
const local = { host: config.db.host, port: config.db.port, user: 'root', password: process.env.MYSQL_DEV_ROOT_PASSWORD }
const c = await mysql.createConnection({ ... local, timezone: 'Z' })
let pool
let stop
let created = false
try {
  await c.query('CREATE DATABASE ??', [name])
  created = true
  await c.changeUser({ database: name })
  const options = { maintenance: true, database_config: { ... config.db, ... local, name } }
  await run_migrations({ ... options, through: '20261214060000_action_search_audit.sql' })
  await c.query('INSERT INTO users(id,username,phone,password_hash) VALUES(1,\'one\',\'13800000001\',\'unused\'),(2,\'two\',\'13800000002\',\'unused\'),(3,\'three\',\'13800000003\',\'unused\')')
  await c.query('INSERT INTO account_social_privacy(user_id,visits,visits_changed_at) VALUES(1,1,NOW()),(2,0,NOW()),(3,NULL,NULL)')
  await c.query('INSERT INTO content_stories(id,title,event_precision,event_dates,markdown,public_html_body) VALUES(1,\'fixture\',\'day\',JSON_ARRAY(),\'test\',\'fixture\')')
  await c.query('INSERT INTO content_story_views(story_id,total) VALUES(1,1)')
  await c.query('INSERT INTO content_story_readers(story_id,user_id,last_viewed_at) VALUES(1,1,NOW())')
  await c.execute('UPDATE users SET permissions=? WHERE id=1', [JSON.stringify([{ field: 'content_access', level: 'private_read' }, { field: 'admin_access', level: 'readonly' }])])
  await run_migrations({ ... options, through: '20261218000000_story_access.sql' })
  await c.query(`INSERT INTO action_logs(request_id,action,identification,policy_version,created_at,admitted,status,completed_at,expires_at)
    VALUES(UUID_TO_BIN(UUID()),'policy.respond','not_required','legacy',NOW(),1,'succeeded',NOW(),NOW()+INTERVAL 1 DAY)`)
  await run_migrations({ ... options, through: '20261219020000_action_resource_audit.sql' })
  await c.query(`UPDATE action_logs SET resource_type='policy_decision',resource_id=1 WHERE id=1`)
  await c.query(`INSERT INTO action_access_audit(actor_user_id,action_log_id,access_type,created_at,expires_at)
    VALUES(1,1,'resource',UTC_TIMESTAMP(3),UTC_TIMESTAMP(3)+INTERVAL 1 DAY)`)
  await run_migrations({ ... options, through: '20261219050000_story_action_resources.sql' })
  for (const [action, type, relation, version] of [
    ['policy.publish', 'content_version', 'created', null],
    ['policy.cancel_schedule', 'content_version', 'target', null],
    ['policy.restore_draft', 'content_version', 'source', null],
    ['policy.respond', 'policy_decision', 'replayed', null],
    ['story.publish', 'story_entry', 'published', 3],
  ]) {
    await c.execute(`INSERT INTO action_logs(request_id,action,identification,policy_version,created_at,admitted,status,completed_at,expires_at,
      resource_type,resource_id,resource_relation,resource_version)
      VALUES(UUID_TO_BIN(UUID()),?,'not_required','legacy',NOW(),1,'succeeded',NOW(),NOW()+INTERVAL 1 DAY,?,18446744073709551615,?,?)`,
    [action, type, relation, version])
  }
  const [legacy] = await c.query('SELECT * FROM action_logs ORDER BY id')
  await run_migrations({ ... options, through: '20261220000000_legal_action_codes.sql' })
  assert.deepEqual((await c.query('SELECT * FROM action_logs ORDER BY id'))[0], legacy.map(row => ({
    ... row, action: row.action.replace(/^policy\./u, 'legal.'),
  })))
  await assert.rejects(c.execute('UPDATE action_logs SET action=? WHERE id=1', ['policy.respond']), { code: 'ER_CHECK_CONSTRAINT_VIOLATED' })
  assert.equal((await c.query('SELECT resource_relation FROM action_logs WHERE id=1'))[0][0].resource_relation, null)
  assert.equal((await c.query('SELECT resource_result FROM action_access_audit'))[0][0].resource_result, null)
  await assert.rejects(c.query(`UPDATE action_logs SET resource_relation='target' WHERE id=1`), { code: 'ER_CHECK_CONSTRAINT_VIOLATED' })
  await assert.rejects(c.query(`UPDATE action_access_audit SET resource_result='resolved'`), { code: 'ER_CHECK_CONSTRAINT_VIOLATED' })
  await c.query('UPDATE action_logs SET resource_type=NULL, resource_id=NULL WHERE id=1')
  await assert.rejects(c.query(`UPDATE action_logs SET resource_relation='created' WHERE id=1`), { code: 'ER_CHECK_CONSTRAINT_VIOLATED' })
  for (const pair of [[null, 1], ['content_version', null], ['invalid', 1], ['policy_decision', 0]])
    await assert.rejects(c.execute('UPDATE action_logs SET resource_type=?,resource_id=?', pair), { code: 'ER_CHECK_CONSTRAINT_VIOLATED' })
  assert.deepEqual((await c.execute('SELECT permissions FROM users WHERE id=1'))[0][0].permissions,
    [{ field: 'story_access', level: 'private_read' }, { field: 'admin_access', level: 'readonly' }])
  // This intermediate schema still requires the retired column while we seed the actor backfill.
  await c.query('ALTER TABLE policy_version_settings ALTER COLUMN answer_options SET DEFAULT (JSON_ARRAY())')
  Object.assign(config.db, local, { name })
  config.integrations.mqtt.topicPrefix = `stupig/qa/${name}`
  config.mqtt.host = '127.0.0.1'
  config.mqtt.port = 1
  pool = (await import('@server/lib/db')).db
  assert.equal((await pool.query('SELECT DATABASE() db'))[0][0].db, name)
  stop = (await import('@server/lib/mqtt')).stop_mqtt_client
  const a = await import('@server/services/content/kinds/legal/policy-admin.service')
  const d = await import('@server/services/policy-decisions.service')
  const pub = await import('@server/services/policy-store')
  const { action_detail, action_resource, list_actions } = await import('@server/services/action-admin.service')
  await c.query('UPDATE users SET is_admin=1 WHERE id=1')
  const actor = await draft_actor(c, 1)
  async function linked(action, id) {
    const [rows] = await c.execute(`SELECT CAST(id AS CHAR) id,resource_relation FROM action_logs WHERE action=? AND resource_id=CAST(? AS UNSIGNED)
      AND status='succeeded' ORDER BY action_logs.id DESC`, [action, id])
    assert.ok(rows.length, action)
    return rows
  }
  const visits = await import('@server/services/content/kinds/story/story-visits.service')
  const { sweep_policies } = await import('@server/services/policy-maintenance.service')
  async function notifications(resource = 'policies:all') {
    const [[row]] = await c.execute('SELECT COUNT(*) n FROM content_sync_outbox WHERE resource=?', [resource])
    return Number(row.n)
  }
  async function notified(id) {
    const [[row]] = await c.execute('SELECT notified_at FROM policy_version_settings WHERE version_id=?', [id])
    return row.notified_at
  }
  async function reject_directory_event(operation) {
    await c.query(`CREATE TRIGGER qa_reject_directory BEFORE INSERT ON content_sync_outbox FOR EACH ROW
      BEGIN IF NEW.resource='policies:all' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='qa directory unavailable'; END IF; END`)
    try {
      await assert.rejects(operation, /qa directory unavailable/)
    }
    finally {
      await c.query('DROP TRIGGER qa_reject_directory')
    }
  }
  const text = { title: '隔离样稿', summary: '仅测试', source: '<p>请阅读</p>', scope: { audience: '本人', purpose: '测试', fields: '参与', retention: '会话' } }
  assert.deepEqual(await pub.directory(), [])
  await assert.rejects(d.check_terms({}), { statusCode: 503 })
  async function publish(key, mode = 'renew', effective_at = null, body = text) {
    const before = await notifications()
    const { channel, entry_id } = await a.get_policy_item(key)
    const draft_events = await notifications(channel)
    const base_id = (await pub.current(pool, key))?.id ?? null
    const input = { key, base_id, source: policy_stml_source(body), revision: 0 }
    const { revision, id } = await save_policy_draft(actor, { ... input, draft_id: null })
    await assert.rejects(save_policy_draft(actor, input), { statusCode: 409 })
    const preview = await a.preview({ ... input, draft_id: id, revision, for_publication: true })
    assert.equal(preview.has_base, base_id !== null)
    assert(! ('base' in preview))
    const { publication_hash } = preview
    const lease = await acquire_policy_lease(actor, key)
    const cmd = { key, lease, base_id, draft_id: id, mode, effective_at, revision, publication_hash, submission_id: randomUUID(), reason: '测试' }
    assert.equal(await notifications(), before)
    assert((await notifications(channel)) > draft_events)
    const attachments = `content_attachments:${entry_id}`
    const changed = await notifications(attachments)
    if (key === 'terms' && ! base_id) {
      assert(! a.publish_input.safeParse({ ... cmd, lease: undefined }).success)
      await assert.rejects(a.publish(actor, { ... cmd, lease: { ... lease, epoch: lease.epoch + 1 } }), { statusCode: 409 })
      await reject_directory_event(() => a.publish(actor, cmd))
      assert.equal(await notifications(attachments), changed)
      assert.equal((await a.versions(key)).find(row => ! row.version)?.id, id)
    }
    const notifications_before_publish = await notifications(channel)
    const result = await a.publish(actor, cmd)
    const [[editor]] = await c.execute('SELECT lease_until FROM content_story_drafts WHERE entry_id=?', [entry_id])
    assert.equal(editor.lease_until, null)
    assert.deepEqual(await a.publish(actor, cmd), result)
    assert.equal(await notifications(channel), notifications_before_publish + 1)
    assert.equal(await notifications(), before + 1)
    assert.equal(await notifications(attachments), changed + 1)
    assert.equal((await notified(result.id)) === null, !! effective_at)
    return result
  }
  for (const key of ['terms', 'privacy', 'presence', 'story_visits', 'cookies']) await publish(key, key === 'cookies' ? 'document' : 'renew')
  assert.equal((await pub.directory()).length, 5)
  const published = await a.list_policies({ page: 1 })
  assert.equal(published.items.length, 5)
  assert.deepEqual(published.pagination, { page: 1, page_size: 20, total: 5 })
  const { editor_reference_targets } = await import('@server/services/content/references/reference-editor.service')
  const names = [
    { scheme: 'legal', name: '隔离样稿', search: true },
    { scheme: 'legal', name: 'terms', latest: true },
    { scheme: 'legal', name: 'terms', version: 1 },
    { scheme: 'legal', name: '隔离样稿', latest: true },
    { scheme: 'legal', name: 'Terms', latest: true },
  ]
  const termsId = (await a.get_policy_item('terms')).entry_id
  const ids = [{ scheme: 'legal', id: termsId, version: 1 }]
  for (const legal of [false, true]) {
    const actor = { permissions: [{ field: legal ? 'policy_access' : 'story_access', level: 'full' }] }
    const result = await editor_reference_targets(actor, { scope: null, kind: legal ? 'legal' : 'story', ids, names })
    if (! legal) {
      assert.deepEqual(result, { ids: [null], names: names.map(() => []) })
      const versions = await editor_reference_targets(actor, { scope: null, kind: 'story', ids: [],
        names: [{ scheme: 'legal', name: '', search: true, entryId: termsId }] })
      assert.deepEqual(versions.names, [[]])
      continue
    }
    assert.equal(result.ids[0]?.url, '/legal/terms/1')
    assert.equal(result.names[0].length, 5)
    assert(result.names[0].every(target => target.version === 1 && target.url.endsWith('/1')))
    assert.deepEqual(result.names[1].map(target => [target.id, target.key, target.latest, target.version, target.url]),
      [[termsId, 'terms', true, undefined, '/legal/terms/latest']])
    assert.deepEqual(result.names[2].map(target => [target.id, target.version, target.url]), [[termsId, 1, '/legal/terms/1']])
    assert.deepEqual(result.names.slice(3), [[], []])
  }
  const terms = await pub.get_public('terms')
  assert.equal(terms.change_summary, '测试')
  for (const field of ['options', 'format_version', 'hash_version'])
    assert(! (field in terms))
  const [[signature]] = await c.execute('SELECT hash_version FROM policy_version_settings WHERE version_id=?', [terms.id])
  assert.equal(signature.hash_version, 3)
  const acceptance = { version_id: terms.id, content_hash: terms.content_hash, accepted: true, submission_id: randomUUID() }
  // Exercise actor backfill against a pre-upgrade decision before running today's registration code.
  await c.execute(`INSERT INTO account_policy_decisions(user_id,policy_id,policy_version_id,decision,source,submission_id)
    SELECT 2,policy_id,version_id,'accepted','registration',UUID_TO_BIN(UUID()) FROM policy_version_settings WHERE version_id=?`, [terms.id])
  await c.query(`UPDATE action_logs SET resource_id=(SELECT id FROM account_policy_decisions WHERE user_id=2 LIMIT 1)
    WHERE action='legal.respond' AND resource_relation='replayed'`)
  await run_migrations({ ... options, through: '20261227000400_retire_policy_snapshots.ts' })
  const [backfilled] = await c.query('SELECT actor_user_id, result_user_id FROM action_logs WHERE actor_user_id IS NOT NULL OR result_user_id IS NOT NULL')
  assert.deepEqual(backfilled, [{ actor_user_id: 2, result_user_id: null }])
  await c.query('CREATE TRIGGER fail_decision BEFORE INSERT ON account_policy_decisions FOR EACH ROW SIGNAL SQLSTATE \'45000\' SET MESSAGE_TEXT=\'decision failure\'')
  try {
    await assert.rejects(d.create_account('rollback', '13800000005', 'hash', acceptance), /decision failure/)
    assert.equal((await c.query('SELECT COUNT(*) n FROM users'))[0][0].n, 3)
    assert.equal((await c.query('SELECT COUNT(*) n FROM account_policy_receipts'))[0][0].n, 0)
  }
  finally {
    await c.query('DROP TRIGGER fail_decision')
  }
  await c.query(`CREATE TRIGGER fail_registration_log BEFORE UPDATE ON action_logs
    FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='registration log failure'`)
  try {
    await assert.rejects(d.create_account('rollback', '13800000005', 'hash', acceptance), /registration log failure/)
    assert.equal((await c.query('SELECT COUNT(*) n FROM users'))[0][0].n, 3)
    assert.equal((await c.query('SELECT COUNT(*) n FROM account_policy_decisions'))[0][0].n, 1)
    assert.equal((await c.query('SELECT COUNT(*) n FROM account_policy_receipts'))[0][0].n, 0)
    assert.equal((await c.query('SELECT COUNT(*) n FROM action_logs'))[0][0].n, legacy.length)
  }
  finally {
    await c.query('DROP TRIGGER fail_registration_log')
  }
  const user = await d.create_account('newbie', '13800000004', 'hash', acceptance)
  // The UI shows the final answer per version. Check every stored decision for duplicates and rollback.
  async function recorded_decisions(user_id) {
    const [rows] = await c.execute(`SELECT CAST(d.id AS CHAR) id,d.policy_version_id,d.decision,d.source,d.submission_id,d.decided_at,
      e.\`key\`,v.metadata->>'$.title' title,v.version
      FROM account_policy_decisions d JOIN content_versions v ON v.id=d.policy_version_id JOIN content_entries e ON e.id=v.entry_id
      WHERE d.user_id=? ORDER BY d.id`, [user_id])
    return rows
  }
  const [registration] = await recorded_decisions(user)
  assert.equal(registration.decision, 'accepted')
  const [signup] = await linked('legal.respond', registration.id)
  const signupDetail = await action_detail(signup.id, actor)
  assert.equal(signupDetail.actor_user_id, String(user))
  assert.equal(signupDetail.expires_at, null)
  assert.equal(signupDetail.identification, 'not_required')
  assert.equal(signupDetail.result_code, 'ok')
  assert.equal(signup.resource_relation, 'created')
  await c.execute('UPDATE action_logs SET created_at=UTC_TIMESTAMP(3)-INTERVAL 30 DAY,completed_at=UTC_TIMESTAMP(3)-INTERVAL 30 DAY WHERE id=?', [signup.id])
  const filter = { limit: 100, user_id: String(user), action: ['legal.respond'] }
  assert.deepEqual((await list_actions(filter, actor)).items, [])
  const all = await list_actions({ ... filter, from: null }, actor)
  assert.deepEqual(all.items.map(row => row.id), [signup.id])
  assert.equal(all.summary[0].admitted, 1)
  assert.equal(all.from, null)
  const accepted = await action_resource(signup.id, actor)
  assert.equal(accepted.data.id, registration.id)
  assert.equal(accepted.data.is_current, true)
  assert.equal(accepted.data.source, 'registration')
  const oldDetail = await action_detail('1', actor)
  assert.equal(oldDetail.linked, false)
  assert.equal(oldDetail.action, 'legal.respond')
  assert.equal(oldDetail.actor_user_id, null)
  await publish('terms', 'keep')
  await assert.rejects(d.create_account('expired', '13800000005', 'hash', acceptance), { statusCode: 409 })
  assert.equal((await c.query('SELECT COUNT(*) n FROM users WHERE username=\'expired\''))[0][0].n, 0)
  const item = async (user_id, key = 'story_visits') => (await d.mine(user_id, 1)).items.find(i => i.key === key)
  assert.equal((await item(user, 'terms')).valid, true)
  assert.equal((await item(1)).pending, true)
  // The former privacy toggle is not a decision on the first published policy.
  assert.equal((await item(2)).pending, true)
  assert.equal((await item(3)).pending, true)
  const input = async (user_id, key = 'story_visits', decision = 'accepted') => {
    const row = await item(user_id, key)
    return { user_id, key, source: 'settings', submission_id: randomUUID(), version_id: row.id, content_hash: row.content_hash, previous: row.previous, decision }
  }
  const withdraw = async (user_id, key = 'story_visits') => {
    const row = await item(user_id, key)
    return d.withdrawal.parse({ user_id, key, submission_id: randomUUID(), version_id: row.id, content_hash: row.content_hash, previous: row.previous })
  }
  assert.equal(d.withdrawal.safeParse({ key: 'story_visits', user_id: 1, submission_id: randomUUID() }).success, false)
  const notice = await item(user, 'privacy')
  assert.equal(notice.answer, null)
  assert.equal(notice.pending, true)
  await assert.rejects(d.decide_policy(user, await input(user, 'privacy')), { statusCode: 400 })
  const noticeReceipt = await d.decide_policy(user, await input(user, 'privacy', 'acknowledged'))
  const [noticeLog] = await linked('legal.respond', noticeReceipt.id)
  assert.equal((await action_detail(noticeLog.id, actor)).expires_at, null)
  assert.equal((await action_resource(noticeLog.id, actor)).data.decision, 'acknowledged')
  assert.equal((await item(user, 'privacy')).answer, 'acknowledged')
  // Exercise the final enum cutover on a populated ledger, including a preflight failure.
  const original = await recorded_decisions(user)
  const all_decisions = async () => (await c.query('SELECT * FROM account_policy_decisions ORDER BY id'))[0]
  const all_receipts = async () => (await c.query('SELECT * FROM account_policy_receipts ORDER BY user_id,submission_id'))[0]
  const before = await all_decisions()
  const receipts = await all_receipts()
  await c.execute('UPDATE account_policy_decisions SET decision=\'deferred\' WHERE id=?', [noticeReceipt.id])
  const invalid = await all_decisions()
  const [plan] = (await run_migrations({ ... options, dry_run: true })).pending
  assert.equal(plan.filename, '20261227000500_retire_policy_deferred.ts')
  assert.equal(plan.report.counts.invalid_decisions, 1)
  await assert.rejects(run_migrations(options), { code: 'plan_blocked' })
  assert.deepEqual(await all_decisions(), invalid)
  assert.deepEqual(await all_receipts(), receipts)
  await c.execute('UPDATE account_policy_decisions SET decision=\'acknowledged\' WHERE id=?', [noticeReceipt.id])
  await run_migrations(options)
  const [[column]] = await c.query('SHOW COLUMNS FROM account_policy_decisions LIKE \'decision\'')
  assert.equal(column.Type, 'enum(\'accepted\',\'declined\',\'acknowledged\',\'withdrawn\')')
  assert.deepEqual(await all_decisions(), before)
  assert.deepEqual(await all_receipts(), receipts)
  await assert.rejects(d.decide_policy(user, await input(user, 'terms', 'deferred')), { statusCode: 400 })
  const retired = await input(user, 'privacy', 'deferred')
  assert.equal(d.choice.safeParse(retired).success, false)
  await assert.rejects(d.decide_policy(user, retired), { statusCode: 400 })
  assert.equal((await item(user, 'privacy')).pending, false)
  assert.deepEqual(await d.version_decisions(user, 'privacy'), [{ version: 1, decision: 'acknowledged' }])
  assert.deepEqual(await recorded_decisions(user), original)
  const noticeStats = await a.stats('privacy')
  assert.equal(noticeStats.renew, 0)
  assert.equal(noticeStats.confirmed, 1)
  assert.equal((await item(user)).answer, null)
  const first = await input(1)
  await assert.rejects(d.decide_policy(2, first), { statusCode: 403 })
  const results = await Promise.allSettled([first, { ... first, submission_id: randomUUID() }].map(i => d.decide_policy(1, i)))
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(results.find(r => r.status === 'rejected').reason.statusCode, 409)
  const same = await input(1)
  const receipt = await d.decide_policy(1, same)
  assert.deepEqual((await recorded_decisions(1)).map(row => row.id), [receipt.id])
  await assert.rejects(d.decide_policy(1, { ... same, decision: 'declined' }), { statusCode: 409 })
  assert.equal((await visits.get_story_visitors(1, 1)).latest_user, null)
  await visits.record_story_visit(1, 1)
  assert.equal((await visits.get_story_visitors(1, 2)).latest_user, null)
  await d.decide_policy(2, await input(2))
  assert.equal((await visits.record_story_visit(1, 2)).latest_user?.id, 1)
  const old_withdrawal = await withdraw(1)
  await publish('story_visits', 'keep')
  await assert.rejects(d.decide_policy(1, old_withdrawal), { statusCode: 409 })
  assert.equal((await item(1)).valid, true)
  // A new submission for the second edition can point to the first edition's decision.
  assert.deepEqual(await d.decide_policy(1, await input(1)), receipt)
  assert.equal((await visits.get_story_visitors(1, 2)).latest_user?.id, 1)
  await publish('story_visits')
  await publish('story_visits', 'keep')
  assert.equal((await item(1)).pending, true)
  assert.deepEqual((await item(1)).changes, ['测试', '测试', '测试'])
  assert.equal((await visits.get_story_visitors(1, 2)).latest_user, null)
  const paused_withdrawal = await withdraw(1)
  await d.decide_policy(1, await input(1))
  assert.equal((await visits.record_story_visit(1, 1)).latest_user, null)
  await assert.rejects(d.decide_policy(1, paused_withdrawal), { statusCode: 409 })
  await assert.rejects(d.decide_policy(1, old_withdrawal), { statusCode: 409 })
  const latest_withdrawal = await withdraw(1)
  await assert.rejects(d.decide_policy(1, { ... latest_withdrawal, content_hash: '0'.repeat(64) }), { statusCode: 409 })
  assert.equal((await item(1)).valid, true)
  assert.equal((await visits.get_story_visitors(1, 1)).latest_user, null)
  await sweep_policies(new AbortController().signal)
  assert.deepEqual((await c.query('SELECT user_id FROM content_story_readers WHERE story_id=1'))[0], [{ user_id: 1 }])
  await Promise.all([visits.record_story_visit(1, 1), d.decide_policy(1, latest_withdrawal)])
  assert.equal((await c.query('SELECT COUNT(*) n FROM content_story_readers'))[0][0].n, 0)
  assert.deepEqual(await d.decide_policy(1, same), receipt)
  const retries = await linked('legal.respond', receipt.id)
  assert.deepEqual(retries.map(log => log.resource_relation), ['replayed', 'reused', 'reused', 'created'])
  for (const log of retries) {
    const resource = await action_resource(log.id, actor)
    assert.equal(resource.relation, log.resource_relation)
    assert.equal(resource.data.id, receipt.id)
    assert.equal(resource.data.version, 1)
    assert.equal(resource.data.is_current, false)
    assert.equal(resource.data.decision, 'accepted')
    assert.equal(resource.data.key, 'story_visits')
    assert.equal('user_id' in resource.data, false)
  }
  assert.equal((await item(1)).answer, 'withdrawn')
  assert.deepEqual((await recorded_decisions(1)).map(row => [row.version, row.decision]), [[1, 'accepted'], [4, 'accepted'], [4, 'withdrawn']])
  assert.deepEqual((await d.version_decisions(1, 'story_visits')).sort((a, b) => a.version - b.version),
    [{ version: 1, decision: 'accepted' }, { version: 4, decision: 'withdrawn' }])
  const stats = await a.stats('story_visits')
  assert.equal(stats.withdrawn, 1)
  assert.equal(stats.renew, 1)
  assert.equal((await a.stats('story_visits', 1)).confirmed, 2)
  const schedule = await publish('presence', 'renew', new Date(Date.now() + 3600000).toISOString(), { ... text, title: '排期样稿' })
  await assert.rejects(pub.get_public('presence', schedule.version), { statusCode: 404 })
  assert.equal((await pub.public_versions('presence')).length, 1)
  assert.equal((await pub.get_managed_version('presence', schedule.version)).state, 'scheduled')
  const presence = await pub.current(pool, 'presence')
  const restore = { key: 'presence', revision: 0, base_id: presence.id, draft_id: null, restored_from: presence.id,
    source: await a.policy_source_for_editing({ key: 'presence', id: presence.id }) }
  await assert.rejects(save_policy_draft(actor, { ... restore, restored_from: terms.id }), { statusCode: 409 })
  const saved = await save_policy_draft(actor, restore)
  assert.ok(saved.revision > 2)
  await assert.rejects(save_policy_draft(actor, { ... restore, revision: 2 }), { statusCode: 409 })
  assert.equal((await a.versions('presence')).find(row => ! row.version).restored_id, presence.id)
  const origin = { key: 'presence', id: schedule.id }
  const source = await a.policy_source_for_editing(origin)
  assert.match(source, /排期样稿/u)
  const scheduledDraft = await save_policy_draft(actor, { key: 'presence', base_id: presence.id, draft_id: saved.id, revision: saved.revision, source, restored_from: schedule.id })
  assert.equal((await pub.get_managed_version('presence', schedule.version)).state, 'scheduled')
  assert.equal((await a.versions('presence')).find(row => ! row.version).restored_id, schedule.id)
  assert.equal((await pub.public_versions('presence')).length, 1)
  const before_cancel = await notifications()
  await reject_directory_event(() => a.cancel(actor, 'presence', schedule.id))
  assert.equal((await pub.get_managed_version('presence', schedule.version)).state, 'scheduled')
  await a.cancel(actor, 'presence', schedule.id)
  assert.equal(await notifications(), before_cancel + 1)
  const cancelledSource = await a.policy_source_for_editing(origin)
  assert.equal(cancelledSource, source)
  const cancelledDraft = await save_policy_draft(actor, { key: origin.key, base_id: presence.id, draft_id: saved.id, revision: scheduledDraft.revision,
    source: cancelledSource, restored_from: origin.id })
  await assert.rejects(save_policy_draft(actor, { ... restore, draft_id: saved.id, revision: cancelledDraft.revision, restored_from: saved.id }), { statusCode: 409 })
  assert.equal((await pub.get_managed_version('presence', schedule.version)).state, 'cancelled')
  assert.equal((await pub.public_versions('presence')).length, 1)
  await assert.rejects(pub.get_public('presence', schedule.version), { statusCode: 404 })
  await d.decide_policy(1, await input(1, 'presence'))
  const changed = { ... text, scope: { ... text.scope, audience: '另一组参与者' } }
  const changes = { key: 'presence', base_id: presence.id, draft_id: saved.id, revision: cancelledDraft.revision, source: policy_stml_source(changed) }
  const { revision } = await save_policy_draft(actor, changes)
  const { publication_hash } = await a.preview({ ... changes, revision, for_publication: true })
  const command = { key: 'presence', lease: await acquire_policy_lease(actor, 'presence'), base_id: presence.id, draft_id: saved.id, revision, publication_hash, mode: 'keep', reason: '范围测试', submission_id: randomUUID(), effective_at: new Date(Date.now() + 3600000).toISOString() }
  await assert.rejects(a.publish(actor, command), { statusCode: 400 })
  await d.decide_policy(2, await input(2, 'presence', 'declined'))
  const due = await a.publish(actor, { ... command, mode: 'renew' })
  assert.equal(due.version, 3)
  assert(! ('confirmation_epoch' in due))
  const [[renewal]] = await c.execute('SELECT confirmation_epoch FROM policy_version_settings WHERE version_id=?', [due.id])
  assert.equal(renewal.confirmation_epoch, 2)
  await c.execute('UPDATE content_versions SET effective_at=UTC_TIMESTAMP(3) WHERE id=?', [due.id])
  const before_effective = await notifications()
  await reject_directory_event(() => sweep_policies(new AbortController().signal))
  assert.equal(await notified(due.id), null)
  assert.equal(await notifications(), before_effective)
  await Promise.all([1, 2].map(() => sweep_policies(new AbortController().signal)))
  assert(await notified(due.id))
  assert.equal(await notified(schedule.id), null)
  assert.equal(await notifications(), before_effective + 1)
  assert.equal((await item(1, 'presence')).valid, false)
  await d.decide_policy(1, await withdraw(1, 'presence'))
  assert.equal((await item(1, 'presence')).answer, 'withdrawn')
  assert.equal((await item(2, 'presence')).pending, false)
  assert.equal((await item(2, 'presence')).answer, 'declined')
  await assert.rejects(a.cancel(actor, 'presence', due.id), { statusCode: 409 })
  assert.equal((await c.query(`SELECT COUNT(*) n FROM action_logs WHERE action<>'legal.respond'`))[0][0].n, 4)
  await assert.rejects(action_detail('2', actor), { statusCode: 404 })
  assert.deepEqual(await action_resource('2', actor), { type: 'missing' })
  const page = await list_actions({ limit: 100 }, actor)
  assert.deepEqual(page.summary.map(row => row.action), ['legal.respond'])
  const filtered = await list_actions({ limit: 100, user_id: '1' }, actor)
  assert(filtered.items.length && filtered.items.every(row => row.actor_user_id === '1' && ! row.result_user_id))
  assert.equal(filtered.summary[0].admitted, filtered.items.length)
  assert.equal((await list_actions({ limit: 100, action: 'story.publish' }, actor)).items.length, 0)
  await assert.rejects(c.query(`UPDATE action_logs SET result_user_id=1 WHERE id=1`), { code: 'ER_CHECK_CONSTRAINT_VIOLATED' })
  assert.ok(page.items.length > 10)
  const responses = await list_actions({ limit: 100, action: 'legal.respond' }, actor)
  assert.deepEqual(responses.summary.map(group => group.action), ['legal.respond'])
  assert(responses.items.some(row => row.id === '1'))
  assert(responses.items.some(row => row.id === noticeLog.id))
  assert(responses.items.every(row => row.action === 'legal.respond'))
  assert.equal(responses.summary[0].admitted, responses.items.length)
  assert.ok(page.items.every(row => ! ('resource_id' in row) && ! ('resource_type' in row) && ! ('resource_relation' in row)))
  assert.equal((await c.query(`SELECT COUNT(*) n FROM action_logs WHERE id<>1 AND
    ((status='succeeded') <> (resource_id IS NOT NULL) OR status='pending')`))[0][0].n, 0)
  const resourceAudits = async () => (await c.query('SELECT COUNT(*) n FROM action_access_audit WHERE access_type=\'resource\' AND resource_result IS NOT NULL AND expires_at>UTC_TIMESTAMP()'))[0][0].n
  assert.equal(await resourceAudits(), 6)
  const refusalInput = await input(3, 'terms', 'declined')
  await c.query('CREATE TRIGGER fail_receipt BEFORE INSERT ON account_policy_receipts FOR EACH ROW SIGNAL SQLSTATE \'45000\' SET MESSAGE_TEXT=\'receipt failure\'')
  try {
    await assert.rejects(d.decide_policy(3, refusalInput), /receipt failure/)
    assert.deepEqual(await recorded_decisions(3), [])
    assert.equal(await d.receipt(3, refusalInput.submission_id), undefined)
    const [[failed]] = await c.query('SELECT status,resource_type,resource_id,resource_relation FROM action_logs ORDER BY id DESC LIMIT 1')
    assert.deepEqual(failed, { status: 'unknown', resource_type: null, resource_id: null, resource_relation: null })
  }
  finally {
    await c.query('DROP TRIGGER fail_receipt')
  }
  await c.query('ALTER TABLE account_policy_decisions AUTO_INCREMENT=9007199254740993')
  const refusal = await d.decide_policy(3, refusalInput)
  assert.equal(refusal.id, '9007199254740993')
  const [removed] = await linked('legal.respond', refusal.id)
  const reviewer = { id: 2, is_admin: false, permissions: [{ field: 'admin_access', level: 'readonly' }] }
  const [seen, denied, again] = await Promise.all([
    action_resource(removed.id, actor), action_resource(removed.id, reviewer), action_resource(removed.id, actor),
  ])
  assert.equal(seen.data.id, refusal.id)
  assert.equal(seen.relation, 'created')
  assert.deepEqual(again, seen)
  assert.deepEqual(denied, { type: 'forbidden' })
  await c.query(`CREATE TRIGGER fail_resource_audit BEFORE UPDATE ON action_access_audit
    FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='resource audit failure'`)
  try {
    await assert.rejects(action_resource(removed.id, actor), /resource audit failure/)
  }
  finally {
    await c.query('DROP TRIGGER fail_resource_audit')
  }
  await c.execute('DELETE FROM account_policy_receipts WHERE decision_id=CAST(? AS UNSIGNED)', [refusal.id])
  await c.execute('DELETE FROM account_policy_decisions WHERE id=CAST(? AS UNSIGNED)', [refusal.id])
  assert.deepEqual(await action_resource(removed.id, actor), { type: 'missing' })
  assert.equal((await action_detail(removed.id, actor)).linked, true)
  assert.equal((await c.query('SELECT COUNT(*) n FROM action_log_subjects'))[0][0].n, 0)
  const { sweep_actions } = await import('@server/services/action-cleanup.service')
  await c.query('UPDATE action_log_subjects SET created_at=NOW()-INTERVAL 2 DAY,expires_at=NOW()-INTERVAL 1 DAY')
  await c.query('UPDATE action_logs SET created_at=NOW()-INTERVAL 2 DAY,expires_at=NOW()-INTERVAL 1 DAY')
  await sweep_actions(new AbortController().signal)
  assert.equal((await c.query('SELECT COUNT(*) n FROM action_logs'))[0][0].n, 0)
  assert.equal((await d.receipt(1, same.submission_id)).id, receipt.id)
  assert.equal(await resourceAudits(), 11)
  const expired = await list_actions({ ... filter, from: null }, actor)
  assert.deepEqual(expired.items, [])
  assert.deepEqual(expired.summary, [])
  assert.deepEqual((await recorded_decisions(user)).filter(row => row.key === 'terms'), [registration])
  const [readOutcomes] = await c.query(`SELECT access_type,resource_result FROM action_access_audit WHERE action_log_id=? ORDER BY resource_result`, [removed.id])
  assert.deepEqual(readOutcomes.filter(row => row.access_type === 'detail'), [])
  assert.deepEqual(readOutcomes.filter(row => row.access_type === 'resource').map(row => row.resource_result), ['forbidden', 'missing', 'pending', 'resolved', 'resolved'])
  assert.equal((await item(1)).answer, 'withdrawn')
  // Empty entries can only be counted by a manager. Tied sort orders use policy IDs.
  for (let i = 1; i <= 41; i ++) {
    const [entry] = await c.execute('INSERT INTO content_entries(kind,`key`) VALUES (?,?)', ['legal', `pager_${i}`])
    await c.execute('INSERT INTO policies(entry_id,kind,sort_order) VALUES (?,?,100)', [entry.insertId, 'document'])
  }
  const directory = { keyword: 'pager_', status: 'empty', kind: 'document' }
  const third = await a.list_policies({ ... directory, page: 3 })
  assert.deepEqual(third.pagination, { page: 3, page_size: 20, total: 41 })
  assert.deepEqual(third.items.map(row => row.key), ['pager_41'])
  assert.deepEqual(await a.list_policies({ ... directory, page: 4 }), third)
  assert.ok((await pub.directory()).every(row => ! row.key.startsWith('pager_')))

  const privacy = await pub.current(pool, 'privacy')
  const floating = `legal-id://${privacy.entry_id}/latest`
  const pinned = `legal-id://${privacy.entry_id}/${privacy.version}`
  const cards = await publish('cookies', 'document', null, {
    ... text, source: `<p><content-card src="${floating}" /><content-card src="${pinned}" /></p>`,
  })
  const readCards = async (current) => {
    const view = await pub.get_public('cookies', cards.version)
    assert.deepEqual(view.nodes[0].children.map(({ resource }) => [resource.url, resource.legal.version, resource.title]), [
      ['/legal/privacy/latest', current.version, current.title],
      [`/legal/privacy/${privacy.version}`, privacy.version, privacy.title],
    ])
    return view.content_hash
  }
  const originalHash = await readCards(privacy)
  await publish('privacy', 'renew', null, { ... text, title: '另一版隐私政策' })
  const nextPrivacy = await pub.current(pool, 'privacy')
  assert.notEqual(nextPrivacy.version, privacy.version)
  assert.equal(await readCards(nextPrivacy), originalHash)
  const [bindings] = await c.execute(`SELECT destination,CAST(target_entry_id AS CHAR) entry_id,CAST(target_version_id AS CHAR) version_id
    FROM content_references WHERE version_id=? ORDER BY source_from`, [cards.id])
  assert.deepEqual(bindings, [
    { destination: floating, entry_id: privacy.entry_id, version_id: null },
    { destination: pinned, entry_id: privacy.entry_id, version_id: privacy.id },
  ])
  console.log('Policy migration, publication, registration, receipts, epochs, withdrawal, history, scheduling and pagination passed')
}
finally {
  await stop?.()
  await pool?.end()
  if (created)
    await c.query('DROP DATABASE ??', [name])
  await c.end()
}
