import type { RowDataPacket } from 'mysql2/promise'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { runtime_config } from '@config/loader'
import { workspace_command_schema } from '@shared/content-workspace'
import { policy_stml_source, render_policy } from '@shared/policies'
import mysql from 'mysql2/promise'
import { initialize_cli_environment } from '../../config/lib/environment.mjs'
import { scan_legacy_story_caches } from '../content/cache-preflight'
import { run_migrations } from '../migration/local'
import { acquire_policy_lease, draft_actor, save_policy_draft } from './draft-actor'

initialize_cli_environment()
const config = runtime_config()
assert.equal(process.env.NODE_ENV, 'development')
assert.equal(config.db.host, '127.0.0.1')
assert(process.env.MYSQL_DEV_ROOT_PASSWORD)
const name = `stupig_engine_qa_${randomUUID().replaceAll('-', '')}`
const admin = { host: config.db.host, port: config.db.port, user: 'root', password: process.env.MYSQL_DEV_ROOT_PASSWORD }
const connection = await mysql.createConnection({ ... admin, timezone: 'Z' })
let pool: mysql.Pool | undefined
let stop: (() => void | Promise<unknown>) | undefined
let created = false

try {
  await connection.query('CREATE DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci', [name])
  created = true
  await connection.changeUser({ database: name })
  const options = { maintenance: true, database_config: { ... config.db, ... admin, name } }
  await run_migrations({ ... options, through: '20261214100000_policies.sql' })
  const target_source = '---\ntitle: Target\n---\n\n<p>Target body</p>'
  const original = '---\ntitle: Source\ndesc: 摘要\n---\n\n<p>content://Target</p>\n\n<p><story-card src="content://Target" /></p>\n\n<p><link-card src="CONTENT&#58;//Target#top">Target</link-card></p>\n\n<good><p>my hidden body</p></good>'
  const migrated = original.replace('desc:', 'description:').replace('CONTENT&#58;//Target', 'story-id://10')
    .replace('story-card src="content://Target"', 'content-card src="story-id://10"')
  const large = `---\ntitle: Large\n---\n\n${'<p>x</p>\n'.repeat(18_000)}<good><p>oversized hidden body</p></good>\n\n<link-card src="story://Target">Target</link-card>`
  await connection.execute(`INSERT INTO content_stories(id,title,description,event_precision,event_dates,body_revision,markdown) VALUES
    (10,'Target','','day',JSON_ARRAY(),1,?),(20,'Source','摘要','day',JSON_ARRAY(),9,?),(30,'Large','','day',JSON_ARRAY(),1,?)`,
  [target_source, original, large])
  assert.deepEqual(await scan_legacy_story_caches(connection), { total: 3, cacheable: 2, oversized: 1, invalid: 0 })
  await connection.execute(`INSERT INTO content_story_drafts(id,story_id,markdown,published_main_revision,unpublished_changes) VALUES
    ('10000000000000000000000000000001',20,?,1,1),('10000000000000000000000000000002',NULL,?,NULL,1)`, [`${original}\n<p>draft change</p>`, original])
  await connection.query(`INSERT INTO users(id,username,phone,password_hash,is_admin) VALUES(1,'engine','13800000001','unused',1)`)
  const old = { title: '旧版本夹具', summary: '仅隔离测试', source: '<p>签署原文</p>', change_summary: '首版', scope: { audience: '参与者', fields: '测试', purpose: '验证', retention: '本轮' } }
  const options_v1 = ['同意本版', '不同意']
  const hash = createHash('sha256').update(JSON.stringify({ format: 1, key: 'terms', kind: 'agreement', ... old, options: options_v1 })).digest('hex')
  await connection.execute(`INSERT INTO policy_versions(id,policy_id,version,confirmation_epoch,draft_revision,title,summary,source,change_summary,scope,
    answer_options,body_tree,content_hash,updated_by,published_by,published_at,effective_at)
    SELECT 123,id,1,1,1,?,?,?,?,?,?,?,?,1,1,UTC_TIMESTAMP(3)-INTERVAL 1 DAY,UTC_TIMESTAMP(3)-INTERVAL 1 DAY
    FROM policies WHERE policy_key='terms'`, [old.title, old.summary, old.source, old.change_summary, JSON.stringify(old.scope), JSON.stringify(options_v1),
    JSON.stringify(render_policy(old.source)), hash])
  await connection.query(`INSERT INTO account_policy_decisions(id,user_id,policy_id,policy_version_id,decision,source,submission_id)
    SELECT 5,1,id,123,'accepted','registration',UUID_TO_BIN('10000000-0000-4000-8000-000000000005') FROM policies WHERE policy_key='terms'`)
  await connection.query(`INSERT INTO account_policy_receipts(user_id,submission_id,payload_hash,decision_id)
    VALUES(1,UUID_TO_BIN('10000000-0000-4000-8000-000000000005'),UNHEX(REPEAT('11',32)),5)`)

  await run_migrations({ ... options, through: '20261214160000_content_reference_index.ts' })
  const [backfill] = await connection.query<RowDataPacket[]>(`SELECT CAST(entry_id AS CHAR) entry_id, CAST(source_revision AS CHAR) revision,
    ast IS NOT NULL AND ast_public IS NOT NULL AS cached FROM content_versions
    WHERE entry_id IN (10,20,30) AND version=1 ORDER BY entry_id`)
  assert.deepEqual(backfill.map(row => [row.entry_id, row.revision, row.cached]), [['10', '1', 1], ['20', '10', 1], ['30', '1', 0]])
  await connection.execute(`UPDATE content_versions SET ast_public=JSON_SET(ast_public,'$.nodes[0].children[0].text','不同正文') WHERE id=123`)
  await assert.rejects(run_migrations(options), { code: 'plan_blocked' })
  await connection.execute(`UPDATE content_versions SET ast_public=JSON_SET(ast_public,'$.nodes[0].children[0].text','签署原文') WHERE id=123`)
  await run_migrations({ ... options, through: '20261221100300_retire_migration_bytes.sql' })

  const retirement_file = '20261226000000_retire_story_markdown.ts'
  const legacy_columns = async () => (await connection.query<RowDataPacket[]>(`SELECT table_name AS name FROM information_schema.columns
    WHERE table_schema=DATABASE() AND table_name IN ('content_stories','content_story_drafts') AND column_name='markdown' ORDER BY table_name`))[0].map(row => row.name)
  const expect_blocked = async () => {
    await assert.rejects(run_migrations({ ... options, through: retirement_file }), { code: 'plan_blocked', message: `迁移预检未通过：${retirement_file}` })
    assert.deepEqual(await legacy_columns(), ['content_stories', 'content_story_drafts'])
  }
  // The publication column uses a case-insensitive collation. Only its bytes changed.
  await connection.execute('UPDATE content_stories SET markdown=?,updated_at=updated_at WHERE id=10', [target_source.replace('Target body', 'target body')])
  await expect_blocked()
  await connection.execute('UPDATE content_stories SET markdown=?,updated_at=updated_at WHERE id=10', [target_source])

  // Conversion to ID references legitimately advanced the draft beyond its retained snapshot.
  const [[advanced]] = await connection.query<RowDataPacket[]>(`SELECT d.draft_revision,d.markdown,v.source,v.source_revision,v.source_hash
    FROM content_story_drafts d JOIN content_versions v ON v.entry_id=d.entry_id AND v.draft_slot=1 WHERE d.story_id=20`)
  assert(advanced && advanced.source_revision > advanced.draft_revision)
  assert.notEqual(advanced.source, advanced.markdown)
  await connection.query('UPDATE content_versions SET source_hash=UNHEX(REPEAT(\'00\',32)) WHERE entry_id=20 AND draft_slot=1')
  await expect_blocked()
  await connection.execute('UPDATE content_versions SET source_hash=? WHERE entry_id=20 AND draft_slot=1', [advanced.source_hash])
  await connection.execute('UPDATE content_story_drafts SET draft_revision=? WHERE story_id=20', [Number(advanced.source_revision) + 1])
  await expect_blocked()
  await connection.execute('UPDATE content_story_drafts SET draft_revision=? WHERE story_id=20', [advanced.draft_revision])

  // A lease for a legal entry shares the draft table but never owned a story snapshot.
  // An empty string still counts as source, and must not escape the ownership check.
  const lease_id = 'f'.repeat(32)
  await connection.execute(`INSERT INTO content_story_drafts(id,entry_id,markdown)
    SELECT ?,entry_id,'' FROM content_versions WHERE id=123`, [lease_id])
  await expect_blocked()
  await connection.execute('UPDATE content_story_drafts SET markdown=NULL WHERE id=?', [lease_id])

  const [retirement_plan] = (await run_migrations({ ... options, through: retirement_file, dry_run: true })).pending
  assert.equal(retirement_plan?.filename, retirement_file)
  assert.deepEqual(retirement_plan?.report?.counts, {
    story_column: 1, story_snapshots: 3, story_advanced: 2, story_invalid: 0,
    draft_column: 1, draft_snapshots: 2, draft_advanced: 2, draft_invalid: 0,
  })
  await run_migrations({ ... options, through: retirement_file })
  assert.deepEqual(await legacy_columns(), [])
  const snapshot_file = '20261227000000_retire_story_snapshots.ts'
  const expect_snapshot_blocked = async () => {
    await assert.rejects(run_migrations({ ... options, through: snapshot_file }), { code: 'plan_blocked', message: `迁移预检未通过：${snapshot_file}` })
    await connection.query('SELECT title,revision,body_revision FROM content_stories LIMIT 0')
    await connection.query('SELECT draft_revision FROM content_story_drafts LIMIT 0')
  }
  await connection.execute('UPDATE content_stories SET title=?,updated_at=updated_at WHERE id=10', ['target'])
  await expect_snapshot_blocked()
  await connection.execute('UPDATE content_stories SET title=?,updated_at=updated_at WHERE id=10', ['Target'])
  await connection.execute('UPDATE content_story_drafts SET draft_revision=? WHERE story_id=20', [Number(advanced.source_revision) + 1])
  await expect_snapshot_blocked()
  await connection.execute('UPDATE content_story_drafts SET draft_revision=? WHERE story_id=20', [advanced.draft_revision])
  await run_migrations({ ... options, through: '20261227000300_retire_attachment_legacy_fields.ts' })
  await assert.rejects(connection.query('SELECT title FROM content_stories LIMIT 0'), { code: 'ER_BAD_FIELD_ERROR' })
  await assert.rejects(connection.query('SELECT draft_revision FROM content_story_drafts LIMIT 0'), { code: 'ER_BAD_FIELD_ERROR' })
  const [leases] = await connection.execute<RowDataPacket[]>('SELECT id FROM content_story_drafts WHERE id=?', [lease_id])
  assert.equal(leases[0]?.id, lease_id)
  await connection.execute('DELETE FROM content_story_drafts WHERE id=?', [lease_id])

  const policy_file = '20261227000400_retire_policy_snapshots.ts'
  const policy_options = { ... options, through: policy_file }
  const policy_evidence = async () => {
    const [version] = await connection.query('SELECT source,source_hash,metadata,analysis FROM content_versions WHERE id=123')
    const [settings] = await connection.query('SELECT * FROM policy_version_settings WHERE version_id=123')
    const [decisions] = await connection.query('SELECT * FROM account_policy_decisions ORDER BY id')
    const [receipts] = await connection.query('SELECT * FROM account_policy_receipts ORDER BY user_id,submission_id')
    return { version, settings, decisions, receipts }
  }
  const signed = await policy_evidence()
  assert.deepEqual((await connection.query('SHOW COLUMNS FROM policy_versions LIKE \'answer_options\''))[0], [])
  const expect_policy_blocked = async (reason: 'invalid_publications' | 'invalid_entries' | 'invalid_receipts') => {
    const [plan] = (await run_migrations({ ... policy_options, dry_run: true })).pending
    assert.equal(plan?.filename, policy_file)
    assert.equal(plan?.report?.counts?.[reason], 1)
    await assert.rejects(run_migrations(policy_options), { code: 'plan_blocked', message: `迁移预检未通过：${policy_file}` })
    await connection.query('SELECT source FROM policy_versions LIMIT 0')
    await connection.query('SELECT legacy_policy_key,created_at FROM policies LIMIT 0')
  }
  await connection.execute('UPDATE policy_versions SET source=? WHERE id=123', ['<p>签署原文已被修改</p>'])
  await expect_policy_blocked('invalid_publications')
  await connection.execute('UPDATE policy_versions SET source=? WHERE id=123', [old.source])
  await connection.execute('UPDATE policies SET legacy_policy_key=? WHERE legacy_policy_key=?', ['Privacy', 'privacy'])
  await expect_policy_blocked('invalid_entries')
  await connection.execute('UPDATE policies SET legacy_policy_key=? WHERE legacy_policy_key=?', ['privacy', 'Privacy'])
  await connection.query('UPDATE account_policy_receipts SET user_id=2 WHERE decision_id=5')
  await expect_policy_blocked('invalid_receipts')
  await connection.query('UPDATE account_policy_receipts SET user_id=1 WHERE decision_id=5')
  await run_migrations(policy_options)
  await assert.rejects(connection.query('SELECT 1 FROM policy_versions LIMIT 0'), { code: 'ER_NO_SUCH_TABLE' })
  assert.deepEqual((await connection.query('SHOW COLUMNS FROM policies WHERE Field IN (?,?)', ['legacy_policy_key', 'created_at']))[0], [])
  assert.deepEqual(await policy_evidence(), signed)
  await run_migrations(options)
  const [rows] = await connection.execute<RowDataPacket[]>('SELECT source,version FROM content_versions WHERE entry_id=20 ORDER BY version DESC')
  assert.equal(rows[0]?.source, migrated)
  assert.equal(rows[1]?.source, `${migrated}\n<p>draft change</p>`)
  const [[indexed]] = await connection.execute<RowDataPacket[]>(`SELECT CAST(r.target_entry_id AS CHAR) AS target FROM content_references r
    JOIN content_versions v ON v.id=r.version_id WHERE v.entry_id=20 AND v.version=1 AND r.scheme='story'`)
  assert.equal(indexed?.target, '10')

  Object.assign(config.db, admin, { name })
  config.mqtt.host = '127.0.0.1'
  config.mqtt.port = 1
  config.integrations.mqtt.topicPrefix = `stupig/qa/${name}`
  pool = (await import('@server/lib/db')).db
  stop = (await import('@server/lib/mqtt')).stop_mqtt_client
  const store = await import('@server/services/policy-store')
  const policy = await import('@server/services/content/kinds/legal/policy-admin.service')
  const actor = await draft_actor(connection, 1)
  const story = await import('@server/services/content/kinds/story/story.service')
  const { with_namespace_change } = await import('@server/services/content/references/reference-history.service')
  const { require_delivery_scope } = await import('@server/services/content/attachments/attachment-access.service')
  const { execute_workspace_command } = await import('@server/services/content/attachments/workspace-command.service')
  const { ensure_workspace_folders, node_version, workspace_rows } = await import('@server/services/content/attachments/workspace.repository')
  const { story_publication, story_summary } = await import('@server/services/content/kinds/story/story-version.repository')
  const { create_object_retirement } = await import('@server/services/content/object-retirement.service')
  await connection.execute('UPDATE content_versions SET parser_version=0,ast=NULL,ast_public=NULL WHERE id=123')
  const publicTerms = await store.get_public('terms', 1)
  assert.equal(publicTerms.id, '123')
  assert.equal(publicTerms.content_hash, hash)
  assert(! ('options' in publicTerms))
  const [removed] = await connection.query('SHOW COLUMNS FROM policy_version_settings LIKE \'answer_options\'')
  assert.deepEqual(removed, [])
  const [[legacy_policy]] = await connection.query<RowDataPacket[]>('SELECT legacy_signing_material material FROM policy_version_settings WHERE version_id=123')
  assert.deepEqual(legacy_policy?.material, { format: 1, key: 'terms', kind: 'agreement', ... old })
  assert.deepEqual(publicTerms.nodes, render_policy(old.source))
  assert(! ('source' in publicTerms))
  const [[repaired_terms]] = await connection.execute<RowDataPacket[]>('SELECT parser_version,ast IS NOT NULL full_cached,ast_public IS NOT NULL public_cached FROM content_versions WHERE id=123')
  assert.deepEqual([repaired_terms?.parser_version, repaired_terms?.full_cached, repaired_terms?.public_cached], [1, 1, 1])
  const [[evidence]] = await connection.execute<RowDataPacket[]>(`SELECT analysis->>'$.policy_body_v1' hash FROM content_versions WHERE id=123`)
  await connection.execute(`UPDATE content_versions SET parser_version=0,analysis=JSON_SET(analysis,'$.policy_body_v1',REPEAT('0',64)) WHERE id=123`)
  await assert.rejects(store.get_public('terms', 1), { statusCode: 503 })
  const [[unchanged]] = await connection.execute<RowDataPacket[]>('SELECT parser_version,ast IS NOT NULL full_cached,ast_public IS NOT NULL public_cached FROM content_versions WHERE id=123')
  assert.deepEqual([unchanged?.parser_version, unchanged?.full_cached, unchanged?.public_cached], [0, 1, 1])
  await connection.execute(`UPDATE content_versions SET analysis=JSON_SET(analysis,'$.policy_body_v1',?) WHERE id=123`, [evidence!.hash])
  const [[receipt]] = await connection.execute<RowDataPacket[]>('SELECT CAST(decision_id AS CHAR) id FROM account_policy_receipts WHERE user_id=1')
  assert.equal(receipt?.id, '5')
  const cards = await story.list_stories()
  assert.deepEqual(cards.map(row => row.id).sort(), [10, 20, 30])
  const [[oversized]] = await connection.execute<RowDataPacket[]>('SELECT source,ast,ast_public FROM content_versions WHERE entry_id=30 AND version=1')
  const migrated_large = large.replace('story://Target', 'story-id://10')
  assert.equal(oversized?.source, migrated_large)
  assert.deepEqual([oversized?.ast, oversized?.ast_public], [null, null])
  const large_guest = await story.get_story_body(30, null)
  assert.equal(large_guest?.html?.nodes.filter(node => node.type === 'element' && node.tag === 'p').length, 18_000)
  assert(large_guest?.html?.nodes.some(node => node.type === 'redacted' && node.placement === 'block'))
  assert(! JSON.stringify(large_guest).includes('oversized hidden body'))
  const [[list_plan]] = await connection.query<RowDataPacket[]>(`EXPLAIN FORMAT=JSON SELECT ${story_summary} FROM ${story_publication} ORDER BY v.updated_at DESC`)
  assert.doesNotMatch(String(list_plan?.EXPLAIN), /"(?:source|ast|ast_public)"/)
  await connection.execute('UPDATE content_versions SET ast_public=ast WHERE entry_id=20 AND version=1')
  const guest = await story.get_story_body(20, null)
  assert(guest)
  assert.equal(guest.html?.nodes.some(node => node.type === 'redacted' && node.placement === 'block'), true)
  assert(! JSON.stringify(guest).includes('my hidden body'))
  assert(JSON.stringify(guest).includes('/story/10'))
  const [[body]] = await connection.execute<RowDataPacket[]>('SELECT ast_public->>\'$.visibility\' visibility FROM content_versions WHERE entry_id=20 AND version=1')
  assert.equal(body?.visibility, 'public')

  const item = await policy.get_policy_item('privacy')
  const workspace = Number(item.entry_id)
  const folder_id = await ensure_workspace_folders(connection, workspace, 'folder')

  const [file] = await connection.execute<mysql.ResultSetHeader>(`INSERT INTO content_attachments(entry_id,parent_id,name,name_key,file_name,object_key,file_size,version,oss_version_id,storage_provider,storage_bucket)
    VALUES (?,?,'fixture.txt','fixture.txt','folder/fixture.txt','content/att/qa/fixture.txt',7,'test','oss-test','aliyun','private')`, [workspace, folder_id])
  const root = await ensure_workspace_folders(connection, workspace, '')
  await connection.execute(`INSERT INTO content_attachments(entry_id,parent_id,name,name_key,file_name,object_key,file_size,version,oss_version_id,storage_provider,storage_bucket)
    VALUES (?,?,'unlisted.txt','unlisted.txt','unlisted.txt','content/att/qa/unlisted.txt',7,'test','oss-test','aliyun','private')`, [workspace, root])
  const termsEntry = (await policy.get_policy_item('terms')).entry_id
  const termsLink = `legal-id://${termsEntry}/1`
  const document = policy_stml_source({ ... old, source: `<p>隔离验证</p><link-card src="${termsLink}">协议</link-card><file-card src="att-id://${folder_id}" /><file-card src="att-id://${file.insertId}" />` })
  const mixed_source = document.replace(termsLink, 'story-id://10')
  const mixed_draft = await save_policy_draft(actor, { key: 'privacy', revision: 0, base_id: null, draft_id: null, source: mixed_source })
  const mixed_base = { key: 'privacy', revision: mixed_draft.revision, base_id: null, draft_id: mixed_draft.id }
  assert.equal(await policy.policy_source_for_editing({ key: 'privacy', id: mixed_draft.id }), mixed_source)
  const [indexed_files] = await connection.execute<RowDataPacket[]>('SELECT scheme FROM content_references WHERE version_id=?', [mixed_draft.id])
  assert.deepEqual(indexed_files.map(r => r.scheme), ['att', 'att'])
  await assert.rejects(policy.preview({ ... mixed_base, source: mixed_source, for_publication: true }), { statusCode: 400 })
  const draft = await save_policy_draft(actor, { ... mixed_base, source: document })
  const first_base = { key: 'privacy', lease: await acquire_policy_lease(actor, 'privacy'), revision: draft.revision, draft_id: draft.id, base_id: null }
  const preview = await policy.preview({ ... first_base, source: document, for_publication: true })
  assert.deepEqual(preview.directory.files.map(file => file.name), ['current/folder/fixture.txt'])
  await with_namespace_change(workspace, async (c) => {
    await c.execute(`UPDATE content_attachments SET oss_version_id='replaced' WHERE id=?`,
      [file.insertId])
  })
  await assert.rejects(policy.publish(actor, { ... first_base, publication_hash: preview.publication_hash!,
    mode: 'renew', reason: '过时的附件预览', effective_at: null, submission_id: randomUUID() }), { statusCode: 409 })
  assert.equal((await policy.versions('privacy')).filter(row => row.version).length, 0)
  assert((await workspace_rows(connection, workspace)).every(row => row.frozen_at_version == null))
  const latest = await policy.preview({ ... first_base, source: document, for_publication: true })
  const published = await policy.publish(actor, { ... first_base, publication_hash: latest.publication_hash!,
    mode: 'renew', reason: '隔离验证', effective_at: null, submission_id: randomUUID() })
  const policyBody = await store.get_public('privacy')
  assert.deepEqual(policyBody.directory.folders, ['v1/folder'])
  assert.deepEqual(policyBody.directory.files.map(file => file.name), ['v1/folder/fixture.txt'])
  assert(JSON.stringify(policyBody.nodes).includes('/legal/terms/1'))
  assert(JSON.stringify(policyBody.nodes).includes(`policy_version=${published.id}`))
  const legalAsset = { id: file.insertId, entry_id: workspace, version: 'test', file_name: 'folder/fixture.txt', object_key: 'content/att/qa/fixture.txt', oss_version_id: 'replaced', storage_provider: 'aliyun', file_size: 7,
    storage_bucket: 'private' as const, is_private: 0, owner_kind: 'legal' as const, frozen_at_version: 1 }
  await require_delivery_scope(legalAsset, null, 'auto', pool, published.id)
  await assert.rejects(require_delivery_scope(legalAsset, null, 'auto', pool), { statusCode: 404 })
  await assert.rejects(require_delivery_scope(legalAsset, null, 'original', pool, published.id), { statusCode: 404 })
  const nodes = await workspace_rows(connection, workspace)
  const folder = nodes.find(node => Number(node.id) === folder_id)!
  const target = { id: folder_id, version: node_version(nodes, folder) }
  await assert.rejects(execute_workspace_command(1, workspace_command_schema.parse({ request_id: randomUUID(), scope_id: workspace, current_id: - 3,
    operation: 'rename', target, name: 'new' })), { statusCode: 409, message: '附件目录已冻结或已变化，请刷新后重试' })
  await assert.rejects(execute_workspace_command(1, workspace_command_schema.parse({ request_id: randomUUID(), scope_id: workspace, current_id: - 3,
    operation: 'delete', targets: [target] })), { statusCode: 409, message: '附件目录已冻结或已变化，请刷新后重试' })
  assert.deepEqual((await workspace_rows(connection, workspace)).map(row => row.file_name), nodes.map(row => row.file_name))

  const mkdir = (parent_id: number, name: string, current_id = - 3) => execute_workspace_command(1, workspace_command_schema.parse({
    request_id: randomUUID(), scope_id: workspace, operation: 'create_folder', parent_id, current_id, name,
  }))
  await assert.rejects(mkdir(folder_id, 'late'), { statusCode: 409 })
  await assert.rejects(mkdir(root, 'late'), { statusCode: 409 })
  await assert.rejects(mkdir(- 1, 'late', - 1), { statusCode: 409 })
  await mkdir(- 3, 'folder')
  const nextFolder = (await workspace_rows(connection, workspace)).find(row => row.file_name === 'folder' && row.frozen_at_version == null)!
  assert.notEqual(Number(nextFolder.id), folder_id)
  await assert.rejects(execute_workspace_command(1, workspace_command_schema.parse({ request_id: randomUUID(), scope_id: workspace, current_id: - 3,
    operation: 'delete', targets: [target, { id: Number(nextFolder.id), version: node_version([nextFolder], nextFolder) }] })), { statusCode: 409 })
  const [queued_file] = await connection.execute<mysql.ResultSetHeader>(`INSERT INTO content_attachments(entry_id,parent_id,name,name_key,file_name,object_key,file_size,version,oss_version_id,storage_provider,storage_bucket)
    VALUES (?,?,'fixture.txt','fixture.txt','folder/fixture.txt','content/att/qa/queued.txt',7,'queued','oss-queued','aliyun','private')`, [workspace, nextFolder.id])
  const second_source = policy_stml_source({ ... old, source: `<p>排期夹具</p><file-card src="att-id://${queued_file.insertId}" />` })
  const second = await save_policy_draft(actor, { key: 'privacy', revision: 0, base_id: published.id, draft_id: null, source: second_source })
  const second_base = { key: 'privacy', revision: second.revision, draft_id: second.id, base_id: published.id }
  const schedule_preview = await policy.preview({ ... second_base, source: second_source, for_publication: true })
  const scheduled = await policy.publish(actor, { ... second_base, lease: await acquire_policy_lease(actor, 'privacy'), publication_hash: schedule_preview.publication_hash!,
    mode: 'keep', reason: '验证取消排期', effective_at: new Date(Date.now() + 60 * 60_000).toISOString(), submission_id: randomUUID() })
  const scheduled_asset = { ... legalAsset, id: queued_file.insertId, file_name: 'folder/fixture.txt', version: 'queued', frozen_at_version: 2 }
  await assert.rejects(require_delivery_scope(scheduled_asset, null, 'auto', pool, scheduled.id), { statusCode: 404 })
  await policy.cancel(actor, 'privacy', scheduled.id)
  await assert.rejects(require_delivery_scope(scheduled_asset, null, 'auto', pool, scheduled.id), { statusCode: 404 })
  const frozen = (await workspace_rows(connection, workspace)).find(row => Number(row.id) === queued_file.insertId)
  assert.equal(frozen?.frozen_at_version, 2)
  assert.deepEqual((await store.get_public('privacy', 1)).directory.files.map(file => file.name), ['v1/folder/fixture.txt'])

  const { inspect_folders } = await import('@server/services/content/attachments/version-folders')
  const history = await workspace_rows(connection, workspace)
  const legacy = history.map(row => ({ ... row, frozen_at_version: row.parent_id === 0 ? 1 : row.frozen_at_version }))
  assert.deepEqual(inspect_folders(workspace, legacy), [])
  assert.deepEqual(inspect_folders(workspace, legacy), [])
  const mixed = legacy.map(row => Number(row.id) === queued_file.insertId ? { ... row, parent_id: folder_id } : row)
  assert.throws(() => inspect_folders(workspace, mixed), /目录归属异常/)
  await assert.rejects(require_delivery_scope(scheduled_asset, null, 'auto', pool, published.id), { statusCode: 404 })
  const key = legalAsset.object_key
  await connection.execute(`INSERT INTO content_object_retirements(object_key,scope_id,reason,phase,next_attempt_at)
    VALUES (?,?,'qa-frozen','queued',UTC_TIMESTAMP(3))`, [key, workspace])
  let external_calls = 0
  const unexpected_external_call = async () => {
    external_calls ++
    throw new Error('冻结对象不应访问 OSS 或 ESA')
  }
  const retirement = create_object_retirement(pool, { head_object: unexpected_external_call, soft_delete_object: unexpected_external_call },
    { submit: unexpected_external_call, status: unexpected_external_call }, { bucket: 'qa', endpoint: 'https://origin.invalid', site: 'qa',
      base: 'https://edge.invalid' }, { ... config.app.contentRetirement, enabled: true })
  await retirement.sweep(workspace)
  const [[retirement_row]] = await connection.execute<RowDataPacket[]>('SELECT phase,last_error_code FROM content_object_retirements WHERE object_key=?', [key])
  assert.equal(external_calls, 0)
  assert.equal(retirement_row?.phase, 'queued')
  assert.equal(retirement_row?.last_error_code, 'frozen_attachment')

  const pending_source = policy_stml_source({ ... old, source: `<p>草稿夹具</p><link-card src="${termsLink}">协议</link-card>` })
  const pending_base = { key: 'privacy', base_id: published.id }
  const pending = await save_policy_draft(actor, { ... pending_base, revision: 0, draft_id: null, source: pending_source })
  const reference_versions = async () => (await connection.execute<RowDataPacket[]>(`SELECT id,source_revision,source_hash,
    SHA2(CAST(ast AS CHAR),256) full_hash,SHA2(CAST(ast_public AS CHAR),256) public_hash FROM content_versions
    WHERE entry_id IN (20,30) OR id IN (?,?) ORDER BY id`, [published.id, pending.id]))[0]
  const before_rename = await reference_versions()
  const renamed = '---\ntitle: Renamed\n---\n\n<p>Target body</p><link-card src="story-id://20">来源</link-card>'
  await assert.rejects(story.update_story(10, renamed.replace('story-id://20', termsLink), 1), { statusCode: 400 })
  await story.update_story(10, renamed, 1)
  assert.deepEqual(await reference_versions(), before_rename)
  const [[rewritten]] = await connection.execute<RowDataPacket[]>('SELECT source FROM content_versions WHERE entry_id=20 AND version=1')
  assert(String(rewritten?.source).includes('story-id://10#top'))
  const [[large_rewritten]] = await connection.execute<RowDataPacket[]>('SELECT source,ast_public FROM content_versions WHERE entry_id=30 AND version=1')
  assert(String(large_rewritten?.source).includes('story-id://10">Target</link-card>'))
  assert.equal(large_rewritten?.ast_public, null)
  assert((await story.get_story_body(30, null))?.html?.nodes.some(node => node.type === 'redacted'))
  await story.create_story(1, migrated_large.replace('title: Large', 'title: New large'))
  const [[new_large]] = await connection.execute<RowDataPacket[]>(`SELECT entry_id,ast_public FROM content_versions WHERE title_lookup='New large' AND version IS NOT NULL`)
  assert.equal(new_large?.ast_public, null)
  assert((await story.get_story_body(Number(new_large?.entry_id), null))?.html?.nodes.some(node => node.type === 'redacted'))
  const [[rewritten_policy]] = await connection.execute<RowDataPacket[]>(`SELECT v.source,v.revision,CAST(r.target_entry_id AS CHAR) target
    FROM content_versions v JOIN content_references r ON r.version_id=v.id WHERE v.id=? AND r.scheme='legal'`, [pending.id])
  assert.equal(rewritten_policy?.source, pending_source)
  assert.equal(Number(rewritten_policy?.revision), pending.revision)
  assert.equal(rewritten_policy?.target, String(termsEntry))
  assert.equal(policyBody.id, published.id)
  assert.equal((await store.get_public('privacy')).content_hash, policyBody.content_hash)
  assert(JSON.stringify((await store.get_public('privacy')).nodes).includes('/legal/terms/1'))
  assert(JSON.stringify(await story.get_story_body(10, null)).includes('/story/20'))
  const [versions] = await connection.execute<RowDataPacket[]>('SELECT version FROM content_versions WHERE entry_id=10 ORDER BY version')
  assert.deepEqual(versions.map(row => row.version), [2])
  await story.delete_story(10, 1)
  const replacement = '---\ntitle: Target\n---\n\n<p>新实体</p>'
  const competing = await Promise.allSettled([story.create_story(1, replacement), story.create_story(1, replacement)])
  assert.equal(competing.filter(result => result.status === 'fulfilled').length, 1)
  const [replacement_cards] = await connection.execute<RowDataPacket[]>(`SELECT entry_id FROM content_versions WHERE title_lookup='Target' AND version IS NOT NULL`)
  assert.equal(replacement_cards.length, 1)
  assert.notEqual(Number(replacement_cards[0]?.entry_id), 10)
  const after_delete = await story.get_story_body(20, null)
  assert(after_delete?.html)
  assert(! JSON.stringify(after_delete.html).includes('/story/'))
  assert(JSON.stringify((await store.get_public('privacy')).nodes).includes('/legal/terms/1'))
  await story.create_story(1, replacement.replace('title: Target', 'title: Renamed'))
  const edited_source = `${pending_source.replace(termsLink, 'story-id://10')}\n<p>修改无关段落</p>`
  const still_valid = await policy.preview({ ... pending_base, revision: pending.revision, draft_id: pending.id, source: pending_source, for_publication: true })
  assert(JSON.stringify(still_valid.nodes).includes('/legal/terms/1'))
  const edited = await save_policy_draft(actor, { ... pending_base, revision: pending.revision, draft_id: pending.id, source: edited_source })
  const edited_base = { ... pending_base, revision: edited.revision, draft_id: edited.id }
  assert.equal(await policy.policy_source_for_editing({ key: 'privacy', id: edited.id }), edited_source)
  assert.deepEqual((await connection.execute('SELECT scheme FROM content_references WHERE version_id=?', [edited.id]))[0], [])
  await assert.rejects(policy.preview({ ... edited_base, source: edited_source, for_publication: false }), { statusCode: 400 })
  const invalidLease = await acquire_policy_lease(actor, 'privacy')
  await assert.rejects(policy.publish(actor, { ... edited_base, lease: invalidLease, publication_hash: still_valid.publication_hash!, mode: 'keep',
    reason: '拒绝跨类型引用', effective_at: null, submission_id: randomUUID() }), { statusCode: 400 })
  await policy.edit_policy_lease(actor, { key: 'privacy', page_id: invalidLease.page_id, token: invalidLease.token, release: true })
  const reuse = policy_stml_source({ ... old, source: `<p>复用旧目录</p><file-card src="att-id://${folder_id}" />` })
  const third = await save_policy_draft(actor, { ... edited_base, source: reuse })
  const thirdBase = { ... pending_base, draft_id: third.id, revision: third.revision }
  const reusePreview = await policy.preview({ ... thirdBase, source: reuse, for_publication: true })
  assert(! ('freezing' in reusePreview))
  const submission = { ... thirdBase, lease: await acquire_policy_lease(actor, 'privacy'), publication_hash: reusePreview.publication_hash!, mode: 'keep' as const,
    reason: '只引用旧目录', effective_at: null, submission_id: randomUUID() }
  const [v3, replay] = await Promise.all([policy.publish(actor, submission), policy.publish(actor, submission)])
  assert.equal(v3.version, 3)
  assert.equal(replay.id, v3.id)
  await assert.rejects(require_delivery_scope(scheduled_asset, null, 'auto', pool, v3.id), { statusCode: 404 })
  assert.deepEqual((await store.get_public('privacy', 3)).directory.files.map(file => file.name), ['v1/folder/fixture.txt'])
  const fourth = await save_policy_draft(actor, { key: 'privacy', base_id: v3.id, revision: 0, draft_id: null, source: reuse })
  const fourthBase = { key: 'privacy', lease: await acquire_policy_lease(actor, 'privacy'), base_id: v3.id, draft_id: fourth.id, revision: fourth.revision }
  const beforeEmpty = await policy.preview({ ... fourthBase, source: reuse, for_publication: true })
  await mkdir(- 7, 'current', - 7)
  await assert.rejects(policy.publish(actor, { ... submission, ... fourthBase, submission_id: randomUUID(), publication_hash: beforeEmpty.publication_hash! }), { statusCode: 409 })
  const withEmpty = await policy.preview({ ... fourthBase, source: reuse, for_publication: true })
  assert(! ('freezing' in withEmpty))
  assert.notEqual(withEmpty.publication_hash, beforeEmpty.publication_hash)
  const v4 = await policy.publish(actor, { ... submission, ... fourthBase, submission_id: randomUUID(), publication_hash: withEmpty.publication_hash! })
  assert.equal(v4.version, 4)
  const finalRows = await workspace_rows(connection, workspace)
  assert(! finalRows.some(row => row.frozen_at_version === 3))
  assert.equal(finalRows.find(row => row.file_name === 'current')?.frozen_at_version, 4)
  assert.equal((await store.get_public('privacy', 1)).content_hash, policyBody.content_hash)
  // This fits the legal source limit, but its two serialized trees exceed the shared cache budget.
  const largePolicy = policy_stml_source({ ... old, source: `<p>${'x<br>'.repeat(22_222)}</p>` })
  const largeBase = { key: 'privacy', base_id: v4.id, lease: await acquire_policy_lease(actor, 'privacy') }
  const largeDraft = await policy.save_draft(actor, { ... largeBase, draft_id: null, revision: 0, source: largePolicy })
  const toPublish = { ... largeBase, draft_id: largeDraft.id, revision: largeDraft.revision }
  const check = await policy.preview({ ... toPublish, source: largePolicy, for_publication: true })
  const v5 = await policy.publish(actor, { ... submission, ... toPublish, submission_id: randomUUID(), publication_hash: check.publication_hash! })
  const [[uncached]] = await connection.execute<RowDataPacket[]>('SELECT source,ast,ast_public FROM content_versions WHERE id=?', [v5.id])
  assert.equal(uncached?.source, largePolicy)
  assert.deepEqual([uncached.ast, uncached.ast_public], [null, null])
  assert.deepEqual((await store.get_public('privacy')).nodes, check.nodes)
  await connection.execute('UPDATE content_versions SET source=CONCAT(source, CHAR(10)) WHERE id=?', [v5.id])
  await assert.rejects(store.get_public('privacy'), { statusCode: 503 })
  await connection.execute(`UPDATE content_versions SET source=?,analysis=JSON_SET(analysis,'$.policy_body_v1',REPEAT('0',64)) WHERE id=?`, [largePolicy, v5.id])
  await assert.rejects(store.get_public('privacy'), { statusCode: 503 })
  console.log('Unified content upgrade, signing evidence, dual caches, reference identity, frozen folder, schedule cancellation and retirement fencing passed')
}
finally {
  await stop?.()
  await pool?.end()
  if (created)
    await connection.query('DROP DATABASE ??', [name])
  await connection.end()
}
