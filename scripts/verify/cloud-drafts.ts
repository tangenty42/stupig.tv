import type { AuthUser } from '@server/types/auth'
import type { DraftCommand, DraftLease } from '@shared/types/content-draft'
import type { Pool, RowDataPacket } from 'mysql2/promise'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { load_database_config, runtime_config } from '@config/loader'
import { workspace_command_schema } from '@shared/content-workspace'
import mysql from 'mysql2/promise'
import { initialize_cli_environment } from '../../config/lib/environment.mjs'
import { run_migrations } from '../migration/local'
import { draft_actor } from './draft-actor'

/** Writes only a newly created random QA database; never migrate a business DB. */
async function verify() {
  initialize_cli_environment()
  assert.equal(process.env.NODE_ENV, 'development')
  // These providers are not exercised by protocol QA; never load their real
  // credentials merely to construct the API service dependency graph.
  Object.assign(process.env, {
    ALIYUN_OSS_ACCESS_KEY_ID: 'qa-local-only', ALIYUN_OSS_ACCESS_KEY_SECRET: 'qa-local-only',
    ALIYUN_DYPNS_ACCESS_KEY_ID: 'qa-local-only', ALIYUN_DYPNS_ACCESS_KEY_SECRET: 'qa-local-only', TURNSTILE_SITE_KEY: 'test-site', TURNSTILE_SECRET_KEY: 'qa-local-only',
    JWT_SECRET: randomBytes(32).toString('hex'), NUXT_OTP_DEBUG: 'true', NUXT_CAPTCHA_DEBUG: 'true',
    ACTION_SUBJECT_SECRET: randomBytes(32).toString('hex'), IDENTITY_SECRET: randomBytes(32).toString('hex'), IDENTITY_PREVIOUS_SECRET: '',
  })
  const base = load_database_config()
  assert(['127.0.0.1', 'localhost'].includes(base.host))
  const password = process.env.MYSQL_DEV_ROOT_PASSWORD
  assert(password, 'Local QA requires MYSQL_DEV_ROOT_PASSWORD')
  const name = `stupig_cloud_draft_qa_${randomBytes(16).toString('hex')}`
  assert.match(name, /^stupig_cloud_draft_qa_[a-f0-9]{32}$/)
  const config = { ... base, name, user: 'root', password }
  const root = await mysql.createConnection({ host: base.host, port: base.port, user: 'root', password, timezone: 'Z' })
  let pool: Pool | undefined
  let created = false
  let checks = 0
  const check = (label: string) => {
    checks ++
    console.log(`cloud-draft QA: ${label}`)
  }
  try {
    await root.query(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`)
    created = true
    await run_migrations({ database_config: config, maintenance: true, through: '20261214100000_policies.sql' })
    const initial_source = '---\ntitle: Target\ntime: 2026/10/30\n---\n<p><a href="/relative.pdf">ordinary</a></p>'
    await root.query(`INSERT INTO \`${name}\`.content_stories (title, event_precision, event_dates, markdown) VALUES ('Target', 'day', JSON_ARRAY('2026-10-30'), ?)`, [initial_source])
    await root.query(`INSERT INTO \`${name}\`.content_story_drafts (id, story_id, markdown, namespace_revision, title_revision, published_main_revision, unpublished_changes)
      SELECT REPEAT('a', 32), s.id, s.markdown, s.namespace_revision, t.revision, s.revision, 0
      FROM \`${name}\`.content_stories s CROSS JOIN \`${name}\`.content_title_namespace t WHERE s.id = 1 AND t.id = 1`)
    await run_migrations({ database_config: config, maintenance: true })
    const runtime = runtime_config()
    runtime.db = config
    runtime.app.auth.jwt.secret = randomBytes(32).toString('hex')
    runtime.app.identity.secret = randomBytes(32).toString('hex')
    runtime.app.identity.previousSecret = ''
    runtime.integrations.mqtt.topicPrefix = `stupig/sync/qa-${randomBytes(8).toString('hex')}`
    const { db } = await import('@server/lib/db')
    pool = db
    const [[selected]] = await db.query<RowDataPacket[]>('SELECT DATABASE() AS name')
    assert.equal(selected!.name, name, 'QA must use the migrated isolated database')
    const { get_draft, create_draft, acquire_draft, command_draft, list_drafts } = await import('@server/services/content/kinds/story/draft.service')
    const { verify_draft_concurrency, waiting_on } = await import('./cloud-draft-concurrency')
    const { ensure_workspace_root } = await import('@server/services/content/attachments/workspace.repository')
    const { with_namespace_change } = await import('@server/services/content/references/reference-history.service')
    const { draft_sync_credentials, authenticate_draft_sync } = await import('@server/services/content/drafts/draft-sync.service')
    async function actor(index: number): Promise<AuthUser> {
      const [user] = await db.execute<mysql.ResultSetHeader>('INSERT INTO users (username, phone, password_hash, is_admin) VALUES (?, ?, ?, 1)', [`qa${index}`, `1990000000${index}`, 'not-used-for-login'])
      return draft_actor(db, user.insertId)
    }
    const a = await actor(1)
    const b = await actor(2)
    const initial = (await get_draft(a, { story_id: 1 })).snapshot!
    assert.equal(initial.source, initial_source)
    assert.equal(initial.unpublished_changes, false)
    check('published draft loads with its current main and reference revisions')
    const request = randomBytes(16).toString('hex')
    const draft = (await create_draft(a, request)).snapshot!
    assert.equal((await create_draft(a, request)).snapshot!.id, draft.id)
    const other_draft = (await create_draft(a, randomBytes(16).toString('hex'))).snapshot!
    assert.notEqual(other_draft.id, draft.id)
    const { items } = await list_drafts(a)
    assert.equal(items.length, 2)
    assert.deepEqual(new Set(items.map(item => item.id)), new Set([draft.id, other_draft.id]))
    for (const item of items) {
      assert.equal(item.title, '新建档案')
      assert.equal(item.story_id, null)
      assert(! ('source' in item))
      assert(! ('markdown' in item))
    }
    check('new drafts have separate identity and creation retry is idempotent')
    const token_a = randomBytes(32).toString('hex')
    const token_b = randomBytes(32).toString('hex')
    const page_a = randomBytes(16).toString('hex')
    const page_b = randomBytes(16).toString('hex')
    const race = await Promise.all([
      acquire_draft(a, { id: initial.id, expected_epoch: 0, page_id: page_a, token: token_a }),
      acquire_draft(b, { id: initial.id, expected_epoch: 0, page_id: page_b, token: token_b }),
    ])
    assert.equal(race.filter(result => result.snapshot!.owned).length, 1)
    const owner = race[0]!.snapshot!.owned ? a : b
    let lease: DraftLease = race[0]!.snapshot!.owned ? { epoch: 1, page_id: page_a, token: token_a } : { epoch: 1, page_id: page_b, token: token_b }
    let seq = 0
    async function send(kind: DraftCommand['kind'], rest: Partial<DraftCommand> = {}) {
      const input: DraftCommand = { id: initial.id, lease, kind, seq: seq + 1, ... rest }
      const result = await command_draft(owner, input)
      if (result.receipt && ! ['lease_lost', 'command_order'].includes(result.receipt.error ?? ''))
        seq = result.receipt.seq
      return { input, result }
    }
    check('two different sessions racing on one row have exactly one writer')
    const saved = await send('sync', { source: '<good>unfinished <a href="/relative.pdf">file</a>' })
    assert(saved.result.receipt!.ok)
    const modified = (await list_drafts(a)).items.find(item => item.id === initial.id)
    assert.equal(modified?.story_id, 1)
    assert.equal(modified.title, '—')
    const [outbox_before] = await db.execute<RowDataPacket[]>('SELECT COUNT(*) AS n FROM content_sync_outbox')
    const [lease_before] = await db.execute<RowDataPacket[]>('SELECT lease_until FROM content_story_drafts WHERE id = ?', [initial.id])
    await delay(5)
    const repeated = await command_draft(owner, saved.input)
    assert.deepEqual(repeated.receipt, saved.result.receipt)
    assert.equal(repeated.snapshot!.draft_revision, saved.result.snapshot!.draft_revision)
    const [outbox_after] = await db.execute<RowDataPacket[]>('SELECT COUNT(*) AS n FROM content_sync_outbox')
    const [lease_after] = await db.execute<RowDataPacket[]>('SELECT lease_until FROM content_story_drafts WHERE id = ?', [initial.id])
    assert.equal(outbox_before[0]!.n, outbox_after[0]!.n)
    assert.deepEqual(lease_before, lease_after)
    assert.equal((await command_draft(owner, { ... saved.input, source: 'different payload' })).receipt!.error, 'command_order')
    check('unfinished text saves verbatim; duplicate command neither writes nor renews or enqueues')
    const stale_publish = await send('publish', { expected_revision: saved.result.snapshot!.draft_revision + 1 })
    assert.equal(stale_publish.result.receipt!.error, 'snapshot_changed')
    const invalid = await send('publish', { expected_revision: saved.result.snapshot!.draft_revision })
    assert.equal(invalid.result.receipt!.error, 'validation_failed')
    assert.deepEqual((await command_draft(owner, invalid.input)).receipt, invalid.result.receipt)
    check('replaying a failed publish preserves the original rejection')
    const [mains] = await db.execute<RowDataPacket[]>('SELECT title_lookup AS title, version AS revision FROM content_versions WHERE entry_id = 1 AND version IS NOT NULL')
    assert.equal(mains[0]!.revision, 1)
    check('invalid STML can autosave but cannot publish or change main')
    const connection = await db.getConnection()
    let root_id: number
    try {
      await connection.beginTransaction()
      root_id = await ensure_workspace_root(connection, 1)
      await connection.commit()
    }
    finally { connection.release() }
    const folder_id = await with_namespace_change(1, async (connection) => {
      const [folder] = await connection.execute<mysql.ResultSetHeader>(`INSERT INTO content_attachments (entry_id, parent_id, name, name_key, file_name, is_folder, version, storage_provider)
        VALUES (1, ?, 'old', 'old', 'old', 1, '', 'aliyun')`, [root_id])
      return folder.insertId
    })
    const valid = `---\ntitle: RenamedTarget\ntime: 2026/10/30\n---\n<file-card src="att-id://${folder_id}" />`
    const fixed = await send('sync', { source: valid })
    const published = await send('publish', { expected_revision: fixed.result.snapshot!.draft_revision })
    assert(published.result.receipt!.ok)
    assert.equal(published.result.snapshot!.unpublished_changes, false)
    assert.equal(published.result.receipt!.main_revision, 2)
    assert(! (await list_drafts(a)).items.some(item => item.id === initial.id))
    check('publish changes main and draft atomically and realigns their revisions')
    const [heads] = await db.execute<RowDataPacket[]>('SELECT title_revision FROM content_story_drafts WHERE id=?', [draft.id])
    assert.equal(Number(heads[0]!.title_revision), draft.title_revision)
    check('title changes do not rewrite unrelated persisted drafts')
    const pending_source = `${published.result.snapshot!.source}\n<p>more</p>`
    await with_namespace_change(1, async (connection) => {
      await connection.execute('UPDATE content_attachments SET file_name = \'new\', name = \'new\', name_key = \'new\' WHERE entry_id = 1 AND file_name = \'old\'')
    })
    const remapped = (await get_draft(owner, { id: initial.id, lease })).snapshot!
    assert.equal(remapped.source, valid)
    assert.equal(remapped.namespace_revision, 2)
    assert.equal(remapped.unpublished_changes, false)
    const stale = await send('sync', { source: pending_source })
    assert(stale.result.receipt!.ok)
    assert.equal(stale.result.snapshot!.source, pending_source)
    assert.equal(stale.result.snapshot!.namespace_revision, remapped.namespace_revision)
    assert.equal(stale.result.snapshot!.draft_revision, remapped.draft_revision + 1)
    check('namespace rename changes display revision and stale input retains the original stable ID')
    const before_failure = stale.result.snapshot!
    const persisted = async (id: string) => (await db.execute<RowDataPacket[]>(`SELECT v.source,v.source_revision,v.source_hash,v.revision,v.base_version_id,
      v.ast,v.ast_public,d.lease_epoch,d.lease_actor_id,d.lease_session_id,d.lease_page_id,d.lease_token_hash,d.lease_until,
      d.last_command_seq,d.last_command_hash,d.last_command_result,d.unpublished_changes,
      (SELECT COUNT(*) FROM content_sync_outbox) AS events,
      (SELECT JSON_ARRAYAGG(JSON_ARRAY(r.source_from,r.source_to,r.destination,r.target_entry_id,r.attachment_id))
        FROM content_references r WHERE r.version_id=v.id) AS refs
      FROM content_versions v JOIN content_story_drafts d ON d.entry_id=v.entry_id WHERE d.id=? AND v.draft_slot=1`, [id]))[0][0]!
    const committed = await persisted(initial.id)
    await db.query('CREATE TRIGGER qa_reject_outbox BEFORE INSERT ON content_sync_outbox FOR EACH ROW SIGNAL SQLSTATE \'45000\' SET MESSAGE_TEXT = \'qa injected outbox failure\'')
    try {
      await assert.rejects(send('sync', { source: 'must roll back' }), /qa injected outbox failure/u)
      assert.deepEqual(await persisted(initial.id), committed)
    }
    finally {
      await db.query('DROP TRIGGER qa_reject_outbox')
    }
    const after_failure = (await get_draft(owner, { id: initial.id, lease })).snapshot!
    assert.equal(after_failure.source, before_failure.source)
    assert.equal(after_failure.draft_revision, before_failure.draft_revision)
    check('outbox failure rolls back text, revision, lease and receipt')
    const pending_name = valid.replace(`att-id://${folder_id}`, 'att://old')
    const name_saved = await send('sync', { source: pending_name })
    assert(name_saved.result.receipt!.ok)
    assert.equal(name_saved.result.snapshot!.source, pending_name)
    assert.equal((await persisted(initial.id)).refs, null)
    assert.equal((await send('publish', { expected_revision: name_saved.result.snapshot!.draft_revision })).result.receipt!.error, 'validation_failed')
    check('a late name-format write saves verbatim without indexing or publishing')
    const credential = await draft_sync_credentials(owner)
    assert.equal((await authenticate_draft_sync(credential)).result, 'allow')
    assert.equal((await authenticate_draft_sync({ ... credential, password: `${credential.password}x` })).result, 'deny')
    check('MQTT credentials are signed, scoped and verified against the current session')
    // Reproduce an authenticated request queued on a content row while login
    // reuses the same session id and revokes its old token generations.
    const blocker = await db.getConnection()
    try {
      await blocker.beginTransaction()
      await blocker.execute('SELECT id FROM content_story_drafts WHERE id = ? FOR UPDATE', [initial.id])
      const old_request = command_draft(owner, { id: initial.id, lease, kind: 'sync', seq: seq + 1 })
      const rejected = assert.rejects(old_request, (error: unknown) => (error as { statusCode?: number }).statusCode === 401)
      await waiting_on(blocker.threadId)
      await db.execute('DELETE FROM user_login_session_tokens WHERE session_id = ?', [owner.session_id])
      const [next_token] = await db.execute<mysql.ResultSetHeader>('INSERT INTO user_login_session_tokens (session_id, token_hash, expires_at) VALUES (?, ?, TIMESTAMPADD(DAY, 1, CURRENT_TIMESTAMP))', [owner.session_id, randomBytes(32).toString('hex')])
      await blocker.commit()
      await rejected
      assert.equal((await authenticate_draft_sync(credential)).result, 'deny')
      owner.token_generation_id = next_token.insertId
    }
    finally {
      await blocker.rollback()
      blocker.release()
    }
    check('queued old-generation request and old MQTT ticket stay revoked after session-id reuse')
    await db.execute('INSERT INTO user_login_session_tokens (session_id, token_hash, expires_at) VALUES (?, ?, TIMESTAMPADD(DAY, 1, CURRENT_TIMESTAMP))', [owner.session_id, randomBytes(32).toString('hex')])
    assert((await send('sync')).result.receipt!.ok)
    check('normal token rotation keeps a still-valid presented generation usable')
    const expiry_blocker = await db.getConnection()
    try {
      await expiry_blocker.beginTransaction()
      await expiry_blocker.execute('SELECT id FROM content_story_drafts WHERE id = ? FOR UPDATE', [initial.id])
      const waiting = command_draft(owner, { id: initial.id, lease, seq: seq + 1, kind: 'sync' })
      await waiting_on(expiry_blocker.threadId)
      await expiry_blocker.execute('UPDATE content_story_drafts SET lease_until = TIMESTAMPADD(SECOND, -1, CURRENT_TIMESTAMP(3)) WHERE id = ?', [initial.id])
      await expiry_blocker.commit()
      assert.equal((await waiting).receipt!.error, 'lease_lost')
    }
    finally {
      await expiry_blocker.rollback()
      expiry_blocker.release()
    }
    const new_page = randomBytes(16).toString('hex')
    const new_token = randomBytes(32).toString('hex')
    const acquired = await acquire_draft(owner, { id: initial.id, expected_epoch: lease.epoch, page_id: new_page, token: new_token })
    assert(acquired.snapshot!.owned)
    const old_release = await command_draft(owner, { id: initial.id, lease, seq: seq + 1, kind: 'release' })
    assert.equal(old_release.receipt!.error, 'lease_lost')
    lease = { epoch: acquired.snapshot!.lease_epoch, page_id: new_page, token: new_token }
    seq = 0
    const release = await send('release', { source: 'last snapshot' })
    assert(release.result.receipt!.ok)
    assert.equal(release.result.snapshot!.owned, false)
    assert.equal(release.result.snapshot!.source, 'last snapshot')
    check('expiry is evaluated after lock wait; stale release cannot affect the new epoch; final save/release is atomic')
    const draft_page = randomBytes(16).toString('hex')
    const draft_token = randomBytes(32).toString('hex')
    const new_head = (await get_draft(a, { id: draft.id })).snapshot!
    const new_lease_result = await acquire_draft(a, { id: draft.id, expected_epoch: new_head.lease_epoch, page_id: draft_page, token: draft_token })
    assert(new_lease_result.snapshot!.owned)
    const new_lease = { epoch: new_lease_result.snapshot!.lease_epoch, page_id: draft_page, token: draft_token }
    const new_text: DraftCommand = { id: draft.id, lease: new_lease, kind: 'sync', seq: 1, source: '---\ntitle: FirstPublication\ntime: 2026/10/30\n---\n<content-card src="story-id://1" />' }
    const new_saved = await command_draft(a, new_text)
    const first_publish: DraftCommand = { id: draft.id, lease: new_lease, kind: 'publish', seq: 2, expected_revision: new_saved.snapshot!.draft_revision }
    const first_result = await command_draft(a, first_publish)
    assert(first_result.receipt!.ok)
    assert.equal(first_result.snapshot!.id, draft.id)
    assert(first_result.snapshot!.story_id)
    assert.equal((await command_draft(a, first_publish)).receipt!.story_id, first_result.receipt!.story_id)
    const [first_count] = await db.execute<RowDataPacket[]>('SELECT COUNT(*) AS n FROM content_versions WHERE title_lookup = \'FirstPublication\' AND version IS NOT NULL')
    assert.equal(Number(first_count[0]!.n), 1)
    check('first publication retains draft identity and a repeated publish creates exactly one main')
    const again = await acquire_draft(owner, { id: initial.id, expected_epoch: lease.epoch, page_id: new_page, token: new_token })
    assert(again.snapshot!.owned)
    lease = { epoch: again.snapshot!.lease_epoch, page_id: new_page, token: new_token }
    seq = 0
    const renamed_text = valid.replace('RenamedTarget', 'OtherName')
    const renamed_saved = await send('sync', { source: renamed_text })
    assert((await send('publish', { expected_revision: renamed_saved.result.snapshot!.draft_revision })).result.receipt!.ok)
    assert((await get_draft(a, { id: draft.id })).snapshot!.source.includes('src="story-id://1"'))
    assert((await send('delete')).result.receipt!.ok)
    await assert.rejects(get_draft(owner, { id: initial.id }), (error: unknown) => (error as { statusCode?: number }).statusCode === 404)
    assert((await get_draft(a, { id: draft.id })).snapshot!.source.includes('src="story-id://1"'))
    check('rename and delete preserve the referencing draft identity; deleting a story cascades only its own draft')

    const { create_story } = await import('@server/services/content/kinds/story/story.service')
    const { execute_workspace_command } = await import('@server/services/content/attachments/workspace-command.service')
    const { workspace_rows, node_version } = await import('@server/services/content/attachments/workspace.repository')
    const published_story = Number(first_result.snapshot!.story_id)
    let reset_seq = 2
    const head = async () => (await get_draft(a, { id: draft.id, lease: new_lease })).snapshot!
    async function reset_command(kind: DraftCommand['kind'], source?: string) {
      const before = await head()
      return { id: draft.id, lease: new_lease, kind, seq: reset_seq + 1, source,
        expected_revision: before.draft_revision }
    }
    async function edit_published(kind: DraftCommand['kind'], source?: string) {
      const result = await command_draft(a, await reset_command(kind, source))
      assert.notEqual(result.receipt!.error, 'lease_lost')
      reset_seq = result.receipt!.seq
      return result
    }
    async function verify_reset(source: string, missing: boolean) {
      const modified = source.replace(/^<[^\n]+$/mu, '<p>草稿修改</p>')
      assert.notEqual(modified, source)
      assert((await edit_published('sync', modified)).receipt!.ok)
      const before = await head()
      const state = () => persisted(draft.id)
      const input = await reset_command('reset')
      const result = await command_draft(a, input)
      assert(result.receipt!.ok, result.receipt!.message ?? 'Published snapshot reset failed')
      reset_seq = result.receipt!.seq
      assert.equal(result.snapshot!.source, source)
      assert.equal(result.snapshot!.draft_revision, before.draft_revision + 1)
      assert.equal(result.snapshot!.unpublished_changes, false)
      const restored = await state()
      assert.equal(restored.ast.revision, String(restored.source_revision))
      assert.equal(restored.ast_public.revision, String(restored.source_revision))
      const [[main]] = await db.execute<RowDataPacket[]>(`SELECT source_hash,
        (SELECT JSON_ARRAYAGG(JSON_ARRAY(r.source_from,r.source_to,r.destination,r.target_entry_id,r.attachment_id))
          FROM content_references r WHERE r.version_id=content_versions.id) AS refs FROM content_versions WHERE id=?`, [restored.base_version_id])
      assert.deepEqual(restored.source_hash, main!.source_hash)
      assert(main!.refs?.length, 'The publication must retain its reference evidence')
      assert.deepEqual(restored.refs, missing ? null : main!.refs)
      assert.deepEqual((await command_draft(a, input)).receipt, result.receipt)
      assert.deepEqual(await state(), restored)
      if (missing) {
        await db.query('CREATE TRIGGER qa_reject_reset BEFORE INSERT ON content_sync_outbox FOR EACH ROW SIGNAL SQLSTATE \'45000\' SET MESSAGE_TEXT = \'qa injected reset failure\'')
        try {
          await assert.rejects(command_draft(a, await reset_command('reset')), /qa injected reset failure/u)
          assert.deepEqual(await state(), restored)
        }
        finally {
          await db.query('DROP TRIGGER qa_reject_reset')
        }
        const changed = `${source}\n<p>无关修改</p>`
        const saved = await edit_published('sync', changed)
        assert(saved.receipt!.ok)
        assert.equal(saved.snapshot!.source, changed)
        assert.equal((await state()).refs, null)
        assert.equal((await edit_published('publish')).receipt!.error, 'validation_failed')
        const corruption = '#qa-corrupt'
        await db.execute('UPDATE content_references SET destination=CONCAT(destination,?) WHERE version_id=?', [corruption, restored.base_version_id])
        try {
          const rejected = await edit_published('reset')
          assert.equal(rejected.receipt!.error, 'validation_failed')
          assert.match(rejected.receipt!.message!, /正式版引用记录与正文不一致/u)
          assert.equal(rejected.snapshot!.source, changed)
          assert.equal(rejected.snapshot!.draft_revision, saved.snapshot!.draft_revision)
        }
        finally {
          await db.execute('UPDATE content_references SET destination=LEFT(destination,CHAR_LENGTH(destination)-?) WHERE version_id=?', [corruption.length, restored.base_version_id])
        }
      }
    }
    const story_replacement = await create_story(a.id, renamed_text.replace(/^<[^\n]+$/mu, '<p>同名重建</p>'))
    assert.notEqual(story_replacement, 1)
    await verify_reset(new_text.source!, true)
    const fixed_story = new_text.source!.replace('story-id://1', `story-id://${story_replacement}`)
    const invalid_version = new_text.source!.replace('story-id://1', `story-id://${story_replacement}/latest`)
    const versioned = await edit_published('sync', invalid_version)
    assert(versioned.receipt!.ok)
    assert.equal(versioned.snapshot!.source, invalid_version)
    assert.equal((await persisted(draft.id)).refs, null)
    assert.equal((await edit_published('publish')).receipt!.error, 'validation_failed')
    assert((await edit_published('sync', fixed_story)).receipt!.ok)
    assert((await edit_published('publish')).receipt!.ok)
    await verify_reset(fixed_story, false)
    const attachment_connection = await db.getConnection()
    const attachment_root = await ensure_workspace_root(attachment_connection, published_story).finally(() => attachment_connection.release())
    async function create_attachment() {
      const [file] = await db.execute<mysql.ResultSetHeader>(`INSERT INTO content_attachments
        (entry_id,parent_id,name,name_key,file_name,object_key,version,mime_type,file_size)
        VALUES(?,?,'note.txt','note.txt','note.txt',?,'v1','text/plain',4)`, [published_story, attachment_root, `content/test/${randomBytes(8).toString('hex')}`])
      return file.insertId
    }
    const attached = await create_attachment()
    const attached_source = fixed_story.replace(/^<[^\n]+$/mu, `<file-card src="att-id://${attached}" />`)
    assert((await edit_published('sync', attached_source)).receipt!.ok)
    assert((await edit_published('publish')).receipt!.ok)
    const workspace_connection = await db.getConnection()
    const rows = await workspace_rows(workspace_connection, published_story).finally(() => workspace_connection.release())
    const attachment = rows.find(row => Number(row.id) === attached)!
    await execute_workspace_command(a.id, workspace_command_schema.parse({ operation: 'delete', scope_id: published_story, request_id: crypto.randomUUID(),
      targets: [{ id: attached, version: node_version(rows, attachment) }] }))
    const attachment_replacement = await create_attachment()
    assert.notEqual(attachment_replacement, attached)
    await verify_reset(attached_source, true)
    const repaired_attachment = attached_source.replace(`att-id://${attached}`, `att-id://${attachment_replacement}`)
    assert((await edit_published('sync', repaired_attachment)).receipt!.ok)
    assert((await edit_published('publish')).receipt!.ok)
    check('reset copies published evidence after story or attachment deletion and name reuse; replay and rollback preserve the draft')

    const empty_head = (await get_draft(a, { id: other_draft.id })).snapshot!
    const empty_page = randomBytes(16).toString('hex')
    const empty_token = randomBytes(32).toString('hex')
    const empty_owned = (await acquire_draft(a, { id: other_draft.id, expected_epoch: empty_head.lease_epoch, page_id: empty_page, token: empty_token })).snapshot!
    const empty_reset = await command_draft(a, { id: other_draft.id, lease: { epoch: empty_owned.lease_epoch, page_id: empty_page, token: empty_token },
      seq: 1, kind: 'reset', expected_revision: empty_owned.draft_revision })
    assert(empty_reset.receipt!.ok)
    assert.equal(empty_reset.snapshot, null)
    await assert.rejects(get_draft(a, { id: other_draft.id }), { statusCode: 404 })
    const [[logs]] = await db.query<RowDataPacket[]>(`SELECT COUNT(*) n FROM action_logs WHERE action LIKE 'story.%'`)
    assert.equal(logs!.n, 0)
    check('draft creation, publish, replay, discard and deletion do not write action logs')
    check('reset deletes the unpublished empty entity')
    await db.execute('UPDATE users SET is_admin = 0, permissions = JSON_ARRAY() WHERE id = ?', [owner.id])
    await assert.rejects(get_draft(owner, { id: draft.id }), (error: unknown) => (error as { statusCode?: number }).statusCode === 403)
    await db.execute('UPDATE users SET permissions = CAST(? AS JSON) WHERE id = ?', [JSON.stringify([{ field: 'story_access', level: 'private_read' }]), owner.id])
    await assert.rejects(get_draft(owner, { id: draft.id }), (error: unknown) => (error as { statusCode?: number }).statusCode === 403)
    await db.execute('UPDATE users SET permissions = CAST(? AS JSON) WHERE id = ?', [JSON.stringify([{ field: 'story_access', level: 'full' }]), owner.id])
    assert((await get_draft(owner, { id: draft.id })).snapshot)
    await db.execute('UPDATE users SET is_admin = 1 WHERE id = ?', [owner.id])
    check('current database permissions override stale incoming admin claims')
    const token_lock = await db.getConnection()
    const witness = await db.getConnection()
    try {
      await token_lock.beginTransaction()
      await token_lock.execute('UPDATE user_login_session_tokens SET expires_at = TIMESTAMPADD(SECOND, 2, CURRENT_TIMESTAMP) WHERE id = ?', [owner.token_generation_id!])
      const blocked_read = get_draft(owner, { id: draft.id })
      const rejected = assert.rejects(blocked_read, (error: unknown) => (error as { statusCode?: number }).statusCode === 401)
      const stale_clock = witness.execute<RowDataPacket[]>('SELECT expires_at > CURRENT_TIMESTAMP(3) AS valid FROM user_login_session_tokens WHERE id = ? FOR SHARE', [owner.token_generation_id!])
      await waiting_on(token_lock.threadId, 2)
      // Release only after the locked token has actually expired on the database clock.
      const [[expiry]] = await token_lock.execute<RowDataPacket[]>('SELECT TIMESTAMPDIFF(MICROSECOND, CURRENT_TIMESTAMP(3), expires_at) AS remaining FROM user_login_session_tokens WHERE id=?', [owner.token_generation_id!])
      await delay(Math.max(0, Math.ceil(Number(expiry!.remaining) / 1000)) + 10)
      await token_lock.commit()
      await rejected
      const [[old_decision]] = await stale_clock
      assert.equal(Number(old_decision!.valid), 1, 'The old statement-start clock would have accepted the expired token')
    }
    finally {
      await token_lock.rollback()
      token_lock.release()
      witness.release()
      await db.execute('UPDATE user_login_session_tokens SET expires_at = TIMESTAMPADD(DAY, 1, CURRENT_TIMESTAMP) WHERE id = ?', [owner.token_generation_id!])
    }
    check('draft reads reject a token that expires while its authorization row lock is queued')
    const [events] = await db.execute<RowDataPacket[]>('SELECT resource, payload FROM content_sync_outbox WHERE resource LIKE \'content_draft%\'')
    assert(events.length > 0)
    for (const event of events) {
      const payload = typeof event.payload === 'string' ? JSON.parse(event.payload) : event.payload
      assert.equal(payload.resource, event.resource)
      assert.deepEqual(Object.keys(payload).sort(), ['id', 'resource', 'timestamp', 'type'])
      assert.equal(payload.type, 'refresh')
      const wire = JSON.stringify(event)
      for (const hidden of [initial.id, draft.id, other_draft.id, token_a, token_b, new_token, draft_token, empty_token,
        'unfinished', 'FirstPublication', 'RenamedTarget', 'att-id://', 'story-id://', 'last snapshot', '<p>'])
        assert(! wire.includes(hidden), 'A draft notification included private content or credentials')
    }
    check('outbox topic and payload use the same opaque resource and contain no draft id/body/token')
    await verify_draft_concurrency(owner)
    if (process.argv.includes('--mqtt')) {
      const { verify_draft_mqtt } = await import('./cloud-draft-mqtt')
      await verify_draft_mqtt(owner)
    }
    if (process.argv.includes('--capacity')) {
      const { verify_draft_capacity } = await import('./cloud-draft-capacity')
      await verify_draft_capacity(owner)
    }
    console.log(`cloud-draft QA passed: ${checks} contracts in a disposable database`)
  }
  finally {
    await pool?.end()
    if (created) {
      assert.match(name, /^stupig_cloud_draft_qa_[a-f0-9]{32}$/)
      await root.query(`DROP DATABASE \`${name}\``)
    }
    await root.end()
  }
}

await verify()
