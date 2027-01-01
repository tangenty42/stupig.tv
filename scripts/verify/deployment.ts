import type { Connection, RowDataPacket } from 'mysql2/promise'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, resolve } from 'node:path'
import { promisify } from 'node:util'
import { load_database_config } from '@config/loader'
import mysql from 'mysql2/promise'
import { initialize_cli_environment } from '../../config/lib/environment.mjs'
import { release_plan, safe_rollback } from '../deploy/release'
import { baseline_migration, baseline_sql_checksums, frozen_archive_cutover, https_player_migration, retired_migrations, revised_stml_cutover } from '../migration/baseline'
import { build_maintenance } from '../migration/build'
import { runtime_migration } from '../migration/catalog'
import { run_migrations } from '../migration/local'

const previous_baseline = '20261112150000_baseline.sql'
const retire_redaction = '20261204152700_retire_legacy_redaction.ts'
const retire_webp = '20261205054400_retire_webp_migration_details.ts'
const drop_cover_label = '20261211055749_drop_cover_label.ts'
const actions = '20261214040000_action_logs.sql'
const policies = '20261214100000_policies.sql'
const engine_migrations = [
  '20261214110000_story_reference_scheme.ts', '20261214120000_content_engine.sql', '20261214130000_content_engine_backfill.ts',
  '20261214140000_content_engine_constraints.ts', '20261214150000_content_engine_cutover.ts', '20261214160000_content_reference_index.ts',
  '20261214170000_policy_body_evidence.ts',
  '20261214180000_stml_id_references.ts',
  '20261217000000_story_description.ts',
  '20261217010000_policy_publication_note.sql',
  '20261217020000_policy_legacy_notes.sql',
  '20261217030000_remove_legacy_privacy_counts.sql',
  '20261218000000_story_access.sql',
  '20261219000000_notice_deferred.sql',
  '20261219010000_action_resources.sql',
  '20261219020000_action_resource_audit.sql',
  '20261219030000_action_resource_relation.sql',
  '20261219040000_action_resource_read_result.sql',
  '20261219050000_story_action_resources.sql',
  '20261220000000_legal_action_codes.sql',
  '20261220010000_action_users.sql',
  '20261220030000_action_targets.sql',
  '20261220144500_session_access_audit.sql',
  '20261220154300_action_audit_timeline.sql',
  '20261220163300_retire_action_detail_audit.sql',
  '20261220175300_action_search_audit.sql',
  '20261220180900_retire_decision_query.sql',
  '20261221003000_content_card.ts',
  '20261221092500_retire_policy_options.sql',
  '20261221092900_retire_legacy_policy_options.sql',
  '20261221100000_retire_attachment_receipts.sql',
  '20261221100100_retire_attachment_bytes.sql',
  '20261221100200_retire_transfer_bytes.sql',
  '20261221100300_retire_migration_bytes.sql',
  '20261226000000_retire_story_markdown.ts',
  '20261227000000_retire_story_snapshots.ts',
  '20261227000100_retire_transfer_reserved_path.sql',
  '20261227000200_retire_story_legacy_fields.ts',
  '20261227000300_retire_attachment_legacy_fields.ts',
  '20261227000400_retire_policy_snapshots.ts',
  '20261227000500_retire_policy_deferred.ts',
  '20261229070000_phone_access_audit.sql',
]
const search_audit = '20261214060000_action_search_audit.sql'
const retire_limits = '20261214050000_retire_action_limits.sql'
const auth_limits = '20261214030000_auth_device_limits.sql'
const social_privacy = '20261214020000_social_privacy.sql'
const device_consents = '20261214010000_device_observation_consents.sql'
const create_story_visits = '20261211102900_create_content_story_visits.sql'
const webp_migration = '20261101133000_content_webp.ts'
const story = '---\ntitle: Fixture\n---\n\n<p>公开正文</p>\n\n<good><p>机密正文</p></good>\n'
const draft = `${story}\n<p>未发布段落</p>\n`

async function schema(connection: Connection) {
  const [tables] = await connection.query<RowDataPacket[]>('SHOW TABLES')
  const definitions = []
  for (const row of tables) {
    const table = String(Object.values(row)[0])
    assert.match(table, /^\w+$/)
    const [[definition]] = await connection.query<RowDataPacket[]>(`SHOW CREATE TABLE \`${table}\``)
    definitions.push(String(definition!['Create Table']).replace(/ AUTO_INCREMENT=\d+/u, ''))
  }
  const [triggers] = await connection.query(`SELECT trigger_name,event_object_table,event_manipulation,action_timing,action_statement
    FROM information_schema.triggers WHERE trigger_schema=DATABASE() ORDER BY trigger_name`)
  return { definitions, triggers }
}

async function snapshot(connection: Connection, legacy = false, engine = false) {
  const [stories] = await connection.query<RowDataPacket[]>(engine
    ? `SELECT s.*,e.created_by,e.created_at,v.updated_at,v.source,v.version AS revision,v.source_revision AS body_revision,
        v.title_lookup AS title,v.metadata->>'$.label' AS label,v.metadata->>'$.description' AS description,
        v.metadata->>'$.cover' AS cover,NULLIF(v.metadata->>'$.cover_version','null') AS cover_version,
        v.metadata->>'$.event_precision' AS event_precision,v.metadata->'$.event_dates' AS event_dates
      FROM content_stories s JOIN content_entries e ON e.id=s.id AND e.kind='story'
      LEFT JOIN content_versions v ON v.entry_id=s.id AND v.version IS NOT NULL ORDER BY s.id`
    : 'SELECT * FROM content_stories ORDER BY id')
  const [drafts] = await connection.query<RowDataPacket[]>(engine
    ? `SELECT d.*,v.source,v.revision AS draft_revision,v.updated_by,v.created_at,v.updated_at
      FROM content_story_drafts d LEFT JOIN content_versions v ON v.entry_id=d.entry_id AND v.draft_slot=1 ORDER BY d.id`
    : 'SELECT * FROM content_story_drafts ORDER BY id')
  const [attachments] = await connection.query<RowDataPacket[]>(`SELECT * FROM ${engine ? 'content_attachments' : 'content_story_attachments'} ORDER BY id`)
  const [transfers] = await connection.query<RowDataPacket[]>('SELECT * FROM content_transfer_sessions ORDER BY id')
  if (engine) {
    for (const row of stories)
      delete row.entry_kind
    for (const row of drafts)
      delete row.entry_id
    for (const row of attachments) {
      assert.equal(row.frozen_at_version, null)
      row.story_id = row.entry_id
      delete row.entry_id
      delete row.frozen_at_version
    }
  }
  if (legacy) {
    // Keep comparing the original bytes against the corresponding publication or draft.
    for (const row of [... stories, ... drafts]) {
      row.source = row.markdown
      delete row.markdown
    }
    for (const row of stories) {
      assert.equal(row.cover_label, '')
      assert.equal(row.public_html_body, 'public cache fixture')
      delete row.cover_label
      delete row.public_html_body
      delete row.namespace_floor
    }
    for (const row of transfers) {
      assert.equal(row.reserved_path, null)
      assert.equal(row.error_code, null)
      delete row.reserved_path
      delete row.error_code
      delete row.replacement_attachment_id
    }
    for (const row of attachments) {
      row.link_version_seed = row.redacted_revision
      for (const key of ['redacted_revision', 'redacted_display_key', 'redacted_fallback_key', 'redacted_metadata', 'redacted_lqip', 'source_display_key', 'is_edited'])
        delete row[key]
    }
  }
  const [image_jobs] = await connection.query('SELECT * FROM content_image_jobs ORDER BY id')
  return { stories, drafts, attachments, transfers, image_jobs }
}

async function seed_legacy_redaction_history(connection: Connection) {
  await connection.query(`INSERT INTO content_story_attachments (id,story_id,parent_id,file_name,object_key,is_private,version,redacted_revision)
    VALUES (2,1,1,'photo.png.good','private-key',1,'private-etag',5), (3,1,1,'photo.png','public-key',0,'public-etag',0)`)
  await connection.query(`UPDATE content_story_attachments SET source_display_key='prior-display',is_edited=1 WHERE id=2`)
  await connection.query(`INSERT INTO content_transfer_sessions
    (id,actor_id,request_id,fingerprint,scope_id,operation,intent,target_path,target_location,expected_size,status,expires_at,result)
    VALUES (REPEAT('c',32),1,'00000000-0000-4000-8000-000000000001',REPEAT('a',64),1,'upload',
      '{"purpose":"redact","image":{"mode":"redacted"}}','photo.png','aliyun',1,'completed',CURRENT_TIMESTAMP,'{"attachment_id":2}')`)
  await connection.query(`INSERT INTO content_image_jobs (id,scope_id,actor_id,request_id,fingerprint,intent,status,attachment_id)
    VALUES (REPEAT('d',32),1,1,'00000000-0000-4000-8000-000000000002',REPEAT('b',64),
      '{"mode":"overwrite","redacted_policy":"keep"}','completed',2)`)
}

// Recreate the predecessor schema with frozen SQL; post-cutover rows and
// receipts model the two published histories without shipping their TS code.
async function prepare_predecessor(connection: Connection, cutover: string) {
  const sql_history = Object.entries(baseline_sql_checksums)
  const files = [runtime_migration, ... sql_history.map(([filename]) => filename).filter(filename => filename >= previous_baseline).sort()]
  for (const filename of files)
    await connection.query(await readFile(resolve('migrations', filename), 'utf8'))
  for (const [filename, checksum] of [... sql_history, ... [cutover, https_player_migration, webp_migration].map(filename => [filename, retired_migrations.get(filename)!])]) {
    await connection.execute(`INSERT INTO migration_runs (filename,checksum,status,phase,attempts,finished_at)
      VALUES (?,?,'completed','verify',1,CURRENT_TIMESTAMP)`, [filename, checksum])
  }
  await connection.execute(`INSERT INTO content_stories (id,title,event_precision,event_dates,markdown,public_html_body)
    VALUES (1,'Fixture','day',JSON_ARRAY(),?,'public cache fixture')`, [story])
  await connection.execute(`INSERT INTO content_story_drafts (id,story_id,markdown,published_main_revision,unpublished_changes)
    VALUES (REPEAT('a',32),1,?,1,1), (REPEAT('b',32),NULL,?,NULL,1)`, [draft, draft])
  await connection.query(`INSERT INTO content_story_attachments (id,story_id,file_name,is_folder,version)
    VALUES (1,1,'Fixture folder',1,'fixture')`)
  await connection.query(`INSERT INTO content_webp_migration_objects (attachment_id,source_snapshot,target_prefix,result,adopted)
    VALUES (2,JSON_OBJECT(),'fixture',JSON_OBJECT(),1)`)
}

async function verify() {
  initialize_cli_environment()
  assert.equal(process.env.NODE_ENV, 'development')
  const config = load_database_config()
  assert.equal(config.host, '127.0.0.1')
  const password = process.env.MYSQL_DEV_ROOT_PASSWORD
  assert(password)
  const target = { ... config, user: 'root', password }
  const prefix = `stupig_deployment_qa_${randomUUID().replaceAll('-', '')}`
  assert.match(prefix, /^stupig_deployment_qa_[a-f\d]{32}$/u)
  const connection = await mysql.createConnection({ host: config.host, port: config.port, user: 'root', password, timezone: 'Z', multipleStatements: true })
  const created = new Set<string>()
  let plan_directory: string | undefined
  async function create(from: 'empty' | 'frozen' | 'revised') {
    const name = `${prefix}_${from}`
    await connection.query(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`)
    created.add(name)
    await connection.changeUser({ database: name })
    await connection.query(`SET time_zone = '+00:00'`)
    return { database_config: { ... target, name } }
  }
  try {
    const empty = await create('empty')
    const preflight = (await run_migrations({ ... empty, preflight: true })).preflight!
    assert.deepEqual(preflight.pending.map(({ filename, action, execution }) => [filename, action, execution]),
      [[baseline_migration, 'initialize', 'maintenance'], [retire_redaction, undefined, 'maintenance'], [retire_webp, undefined, 'maintenance'], [drop_cover_label, undefined, 'maintenance'], [create_story_visits, undefined, 'automatic'], [device_consents, undefined, 'automatic'], [social_privacy, undefined, 'automatic'], [auth_limits, undefined, 'automatic'], [actions, undefined, 'maintenance'], [retire_limits, undefined, 'maintenance'], [search_audit, undefined, 'maintenance'], [policies, undefined, 'maintenance'], ... engine_migrations.map(file => [file, undefined, 'maintenance'])])
    await assert.rejects(run_migrations(empty), { code: 'maintenance_required' })
    await run_migrations({ ... empty, maintenance: true, through: policies })
    const initialized = (await run_migrations({ ... empty, preflight: true })).preflight!
    assert.equal(initialized.pending.length, engine_migrations.length)
    assert.equal(initialized.ledger.length, Object.keys(baseline_sql_checksums).length + 12)
    assert(initialized.ledger.some(row => row.filename === policies && row.finished))
    assert(initialized.ledger.some(row => row.filename === search_audit && row.finished))
    assert(initialized.ledger.every(row => row.finished))
    assert(initialized.ledger.some(row => row.filename === create_story_visits && row.finished))
    assert(initialized.ledger.some(row => row.filename === device_consents && row.finished))
    assert(initialized.ledger.some(row => row.filename === social_privacy && row.finished))
    assert(initialized.ledger.some(row => row.filename === auth_limits && row.finished))
    await connection.query('SELECT device_id FROM user_login_sessions LIMIT 0')
    for (const table of ['action_logs', 'action_log_subjects', 'auth_challenge_redemptions', 'action_access_audit'])
      await connection.query('SELECT * FROM ?? LIMIT 0', [table])
    for (const table of ['otp_send_logs', 'auth_device_windows', 'auth_device_uses'])
      await assert.rejects(connection.query('SELECT * FROM ?? LIMIT 0', [table]), { code: 'ER_NO_SUCH_TABLE' })
    const [[consents]] = await connection.query<RowDataPacket[]>('SELECT COUNT(*) AS total FROM device_observation_consents')
    assert.equal(Number(consents?.total), 0)
    const [[visits]] = await connection.query<RowDataPacket[]>('SELECT COUNT(*) AS total FROM content_story_visits')
    assert.equal(Number(visits?.total), 0)
    const [cover_columns] = await connection.query<RowDataPacket[]>('SHOW COLUMNS FROM content_stories WHERE Field = \'cover_label\'')
    assert.equal(cover_columns.length, 0)
    const [[seed]] = await connection.query<RowDataPacket[]>('SELECT id,revision,revision_floor FROM content_title_namespace')
    assert.deepEqual([Number(seed!.id), Number(seed!.revision), Number(seed!.revision_floor)], [1, 0, 0])
    await connection.query(`INSERT INTO content_stories (id,title,event_precision,event_dates,markdown)
      VALUES (1,'Trigger test','day',JSON_ARRAY(),'<p>Case</p>')`)
    await connection.query('UPDATE content_stories SET markdown=\'<p>case</p>\' WHERE id=1')
    await connection.query('UPDATE content_stories SET markdown=\'<p>case</p>\' WHERE id=1')
    const [[body]] = await connection.query<RowDataPacket[]>('SELECT body_revision FROM content_stories WHERE id=1')
    assert.equal(Number(body!.body_revision), 2)
    // A single short page can still repeat its two-digit IDs if its last cursor is "4".
    await connection.query('UPDATE policies SET id=10 WHERE policy_key=\'presence\'')
    await run_migrations({ ... empty, maintenance: true, through: '20261227000100_retire_transfer_reserved_path.sql' })
    const [policy_ids] = await connection.query<RowDataPacket[]>(`SELECT p.id FROM policies p
      JOIN content_entries e ON e.id=p.entry_id AND e.kind='legal' ORDER BY p.id`)
    assert.deepEqual(policy_ids.map(row => Number(row.id)), [1, 2, 3, 4, 10])
    await connection.query(`INSERT INTO content_story_visits(story_id,visitor_key,last_viewed_at)
      VALUES(1,UNHEX(REPEAT('12',32)),UTC_TIMESTAMP(6))`)
    await connection.query(`INSERT INTO users(id,username,phone,password_hash) VALUES(1,'reader','13800000001','unused')`)
    await connection.query('INSERT INTO account_social_privacy(user_id,visits,visits_changed_at,visits_epoch) VALUES(1,1,UTC_TIMESTAMP(6),2)')
    await connection.query('INSERT INTO content_story_views(story_id,total) VALUES(1,17)')
    await connection.query('INSERT INTO content_story_readers(story_id,user_id,last_viewed_at,visits_epoch) VALUES(1,1,UTC_TIMESTAMP(6),2)')
    await connection.query('UPDATE content_title_namespace SET revision=9,revision_floor=5 WHERE id=1')
    await connection.query('UPDATE content_stories SET namespace_revision=7,namespace_floor=4 WHERE id=1')
    await connection.query(`INSERT INTO content_reference_journals(scope_id,revision,node_id,from_ref,to_ref)
      VALUES(0,9,1,'story://before','story://after'),(1,7,2,'att://old.png','att://new.png')`)
    const retained = async () => {
      const [journals] = await connection.query('SELECT * FROM content_reference_journals ORDER BY scope_id,revision,entry_index')
      const [revisions] = await connection.query('SELECT s.namespace_revision,t.revision FROM content_stories s CROSS JOIN content_title_namespace t')
      const [views] = await connection.query('SELECT * FROM content_story_views')
      const [readers] = await connection.query('SELECT * FROM content_story_readers')
      return { journals, revisions, views, readers }
    }
    const previous = await retained()
    await run_migrations({ ... empty, maintenance: true, through: '20261227000200_retire_story_legacy_fields.ts' })
    assert.deepEqual(await retained(), previous)
    await assert.rejects(connection.query('SELECT 1 FROM content_story_visits LIMIT 0'), { code: 'ER_NO_SUCH_TABLE' })
    await connection.query(`INSERT INTO content_transfer_sessions
      (id,actor_id,request_id,fingerprint,scope_id,operation,intent,target_path,target_location,expected_size,status,expires_at,source_attachment_id,replacement_attachment_id,revision,execution_epoch,result)
      VALUES (REPEAT('a',32),1,UUID(),REPEAT('b',64),1,'upload',JSON_OBJECT('purpose','redact'),'a.png','aliyun',42,'running',UTC_TIMESTAMP(3),5,7,9,2,JSON_OBJECT('attachment_id',7))`)
    await assert.rejects(run_migrations({ ... empty, maintenance: true }), { code: 'plan_blocked' })
    await connection.query(`UPDATE content_transfer_sessions SET status='completed' WHERE id=REPEAT('a',32)`)
    await connection.query(`INSERT INTO content_transfer_attempts
      (id,session_id,execution_epoch,target_key,part_size,status,object_etag,oss_version_id)
      VALUES(REPEAT('c',32),REPEAT('a',32),2,'attempt-key',42,'adopted','etag','version')`)
    await connection.query(`INSERT INTO content_transfer_parts(attempt_id,part_number,range_start,byte_length,etag)
      VALUES(REPEAT('c',32),1,0,42,'part-etag')`)
    await connection.query(`INSERT INTO content_image_jobs(id,scope_id,actor_id,request_id,fingerprint,intent,status,execution_epoch,active_attempt_id)
      VALUES(REPEAT('d',32),1,1,UUID(),REPEAT('f',64),JSON_OBJECT('mode','redacted'),'completed',3,REPEAT('e',32))`)
    await connection.query(`INSERT INTO content_image_attempts(id,job_id,execution_epoch,display_key,fallback_key,cleanup_required,adopted)
      VALUES(REPEAT('e',32),REPEAT('d',32),3,'image.webp','image.jpg',0,1)`)
    const receipts = async () => {
      const [sessions] = await connection.query('SELECT id,source_attachment_id,intent,status,result,revision,execution_epoch FROM content_transfer_sessions')
      const [attempts] = await connection.query('SELECT id,session_id,target_key,status,execution_epoch,cleanup_required FROM content_transfer_attempts')
      const [parts] = await connection.query('SELECT attempt_id,part_number,byte_length,etag FROM content_transfer_parts')
      const [images] = await connection.query(`SELECT j.intent,j.execution_epoch,j.status,a.job_id,a.display_key,a.fallback_key,a.adopted,a.cleanup_required
        FROM content_image_jobs j JOIN content_image_attempts a ON a.id=j.active_attempt_id`)
      return { sessions, attempts, parts, images }
    }
    const prior_receipts = await receipts()
    await run_migrations({ ... empty, maintenance: true })
    assert.deepEqual(await receipts(), prior_receipts)
    await assert.rejects(connection.query('SELECT 1 FROM policy_versions LIMIT 0'), { code: 'ER_NO_SUCH_TABLE' })
    for (const [table, retired] of Object.entries({
      policies: ['legacy_policy_key', 'created_at'],
      content_stories: ['markdown', 'title', 'label', 'description', 'cover', 'cover_version', 'event_precision', 'event_dates', 'public_html_body', 'revision', 'body_revision', 'created_by', 'created_at', 'updated_at', 'namespace_floor'],
      content_story_drafts: ['markdown', 'draft_revision', 'updated_by', 'created_at', 'updated_at'],
      content_title_namespace: ['revision_floor'],
      content_attachments: ['source_display_key', 'is_edited'],
      content_transfer_sessions: ['reserved_path', 'replacement_attachment_id', 'error_code'],
      content_transfer_attempts: ['revision', 'object_etag', 'oss_version_id'],
      content_transfer_parts: ['range_start'],
      content_image_attempts: ['execution_epoch'],
    })) {
      const [fields] = await connection.query<RowDataPacket[]>('SHOW COLUMNS FROM ??', [table])
      assert.deepEqual(fields.filter(row => retired.includes(row.Field)), [])
    }
    const [creation] = await connection.query<RowDataPacket[]>(`SELECT column_name AS field_name FROM information_schema.statistics
      WHERE table_schema=DATABASE() AND table_name='content_story_drafts' AND non_unique=0
        AND index_name='uq_content_draft_creation' ORDER BY seq_in_index`)
    assert.deepEqual(creation.map(row => row.field_name), ['created_by', 'create_request_id'])
    const [reservations] = await connection.query<RowDataPacket[]>(`SELECT index_name AS name, GROUP_CONCAT(column_name ORDER BY seq_in_index) AS fields
      FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name='content_transfer_sessions' AND non_unique=0
        AND index_name IN ('uq_transfer_node_reservation','uq_transfer_source_reservation') GROUP BY index_name ORDER BY index_name`)
    assert.deepEqual(reservations.map(row => row.fields), ['scope_id,reserved_parent_id,reserved_name_key', 'reserved_source_id'])
    await connection.query('SELECT query_audit_id,uuid_hint,expires_at FROM action_search_subjects LIMIT 0')
    const initialized_schema = await schema(connection)
    const [[engine_story]] = await connection.query<RowDataPacket[]>('SELECT source,source_revision FROM content_versions WHERE entry_id=1 AND version=1')
    assert.deepEqual([engine_story?.source, Number(engine_story?.source_revision)], ['<p>case</p>', 2])

    const frozen = await create('frozen')
    await prepare_predecessor(connection, frozen_archive_cutover)
    await seed_legacy_redaction_history(connection)
    for (const [set_legacy, restore] of [
      [`UPDATE content_story_attachments SET redacted_display_key='in-use' WHERE id=2`, 'UPDATE content_story_attachments SET redacted_display_key=NULL WHERE id=2'],
      [`UPDATE content_transfer_sessions SET status='failed'`, `UPDATE content_transfer_sessions SET status='completed'`],
      [`UPDATE content_image_jobs SET status='ready'`, `UPDATE content_image_jobs SET status='completed'`],
    ] as const) {
      await connection.query(set_legacy)
      await assert.rejects(run_migrations({ ... frozen, maintenance: true }), { code: 'plan_blocked' })
      await connection.query(restore)
    }
    const cleared_frozen_rows = await snapshot(connection, true)
    await connection.query('UPDATE content_webp_migration_objects SET adopted=0')
    await assert.rejects(run_migrations({ ... frozen, maintenance: true }), { code: 'plan_blocked' })
    await connection.query('UPDATE content_webp_migration_objects SET adopted=1')
    await connection.query('UPDATE content_stories SET cover_label=?, updated_at=updated_at WHERE id=1', ['Historical alt text'])
    // DDL can commit before the runner saves its receipt.
    await connection.execute('DELETE FROM migration_runs WHERE filename=?', [retire_redaction])
    await assert.rejects(run_migrations({ ... frozen, maintenance: true }), { code: 'plan_blocked', message: `迁移预检未通过：${drop_cover_label}` })
    const [[cover]] = await connection.query<RowDataPacket[]>('SELECT cover_label FROM content_stories WHERE id=1')
    assert.equal(cover?.cover_label, 'Historical alt text')
    await connection.execute('DELETE FROM migration_runs WHERE filename=?', [retire_webp])
    await assert.rejects(run_migrations({ ... frozen, maintenance: true }), { code: 'plan_blocked', message: `迁移预检未通过：${drop_cover_label}` })
    await connection.query('UPDATE content_stories SET cover_label=?, updated_at=updated_at WHERE id=1', [''])
    await run_migrations({ ... frozen, maintenance: true, through: drop_cover_label })
    await connection.execute('DELETE FROM migration_runs WHERE filename=?', [drop_cover_label])
    await run_migrations({ ... frozen, maintenance: true, through: drop_cover_label })
    await run_migrations({ ... frozen, through: auth_limits })
    await assert.rejects(run_migrations(frozen), { code: 'maintenance_required' })
    await run_migrations({ ... frozen, maintenance: true })
    assert.deepEqual(await schema(connection), initialized_schema)
    assert.deepEqual(await snapshot(connection, false, true), cleared_frozen_rows)
    assert.equal(cleared_frozen_rows.attachments[1]!.link_version_seed, 5)
    const frozen_upgrade = (await run_migrations({ ... frozen, preflight: true })).preflight!
    assert.equal(frozen_upgrade.pending.length, 0)
    assert.equal(frozen_upgrade.ledger.find(row => row.filename === frozen_archive_cutover)?.checksum, retired_migrations.get(frozen_archive_cutover))
    assert(! frozen_upgrade.ledger.some(row => row.filename === revised_stml_cutover))

    const options = await create('revised')
    const name = options.database_config.name
    await prepare_predecessor(connection, revised_stml_cutover)
    // Exercise the packaged backfill across both a digit boundary and its 20-row page boundary.
    const extra_stories = Array.from({ length: 20 }, (_, index) => {
      const id = index + 2
      const title = `Fixture ${id}`
      return [id, title, 'day', '[]', story.replace('Fixture', title), 'public cache fixture']
    })
    await connection.query('INSERT INTO content_stories (id,title,event_precision,event_dates,markdown,public_html_body) VALUES ?', [extra_stories])
    await seed_legacy_redaction_history(connection)
    const original_rows = await snapshot(connection, true)
    const before = (await run_migrations({ ... options, preflight: true })).preflight!
    assert.deepEqual(before.pending.map(({ filename, execution, action }) => [filename, execution, action]),
      [[baseline_migration, 'maintenance', 'record'], [retire_redaction, 'maintenance', undefined], [retire_webp, 'maintenance', undefined], [drop_cover_label, 'maintenance', undefined], [create_story_visits, 'automatic', undefined], [device_consents, 'automatic', undefined], [social_privacy, 'automatic', undefined], [auth_limits, 'automatic', undefined], [actions, 'maintenance', undefined], [retire_limits, 'maintenance', undefined], [search_audit, 'maintenance', undefined], [policies, 'maintenance', undefined], ... engine_migrations.map(file => [file, 'maintenance', undefined])])
    await assert.rejects(run_migrations(options), { code: 'maintenance_required' })
    assert.deepEqual((await run_migrations({ ... options, preflight: true })).preflight!.ledger, before.ledger)

    const hash = 'a'.repeat(64)
    const identity = { commit: 'a'.repeat(40), app: `registry.example/app@sha256:${hash}`, mqtt: `registry.example/app@sha256:${hash}`, environment_sha256: hash, compose_sha256: hash, previous_protocol: 'cloud-v1' as const, previous_release_sha256: hash }
    const plan = release_plan(before, identity)
    await build_maintenance()
    const directory = await mkdtemp(resolve(tmpdir(), 'stupig-deployment-plan-'))
    plan_directory = directory
    const bundle = resolve(process.cwd(), '.output/server/maintenance/release.mjs')
    const execute = promisify(execFile)
    const bundle_env = {
      ... process.env, NODE_ENV: 'production', MYSQL_HOST: config.host, MYSQL_PORT: String(config.port), MYSQL_DATABASE: name,
      MYSQL_USER: 'root', MYSQL_PASSWORD: password, RELEASE_SHA: identity.commit, APP_IMAGE: identity.app, MQTT_IMAGE: identity.mqtt,
    }
    await writeFile(resolve(directory, '.env.prod'), 'isolated-plan-fixture=1\n')
    await writeFile(resolve(directory, 'docker-compose.yml'), 'services: {}\n')
    const command = (... args: string[]) => execute(process.execPath, [bundle, ... args, '--directory', directory], { env: bundle_env, cwd: process.cwd() })
    await command('plan', 'new', 'cloud-v1', hash)
    const packaged_plan = JSON.parse(await readFile(resolve(directory, 'plan.json'), 'utf8'))
    assert.deepEqual(packaged_plan.migrations, before)
    await assert.rejects(command('verify'))
    await writeFile(resolve(directory, 'decision.env'), 'DB_NAME=edited\n')
    await command('plan', packaged_plan.id, 'cloud-v1', hash)
    assert((await readFile(resolve(directory, 'decision.env'), 'utf8')).includes(`DB_NAME=${name}\n`))
    await writeFile(resolve(directory, '.env.prod'), 'changed=1\n')
    await assert.rejects(command('plan', packaged_plan.id, 'cloud-v1', hash))
    await writeFile(resolve(directory, '.env.prod'), 'isolated-plan-fixture=1\n')

    const migrate = resolve(dirname(bundle), 'migrate.mjs')
    await execute(process.execPath, [migrate, '--maintenance'], { env: bundle_env })
    await execute(process.execPath, [migrate], { env: bundle_env })
    const after = (await run_migrations({ ... options, preflight: true })).preflight!
    assert.equal(after.pending.length, 0)
    assert.deepEqual(after.ledger.filter(row => ! [baseline_migration, retire_redaction, retire_webp, drop_cover_label, create_story_visits, device_consents, social_privacy, auth_limits, actions, retire_limits, search_audit, policies, ... engine_migrations].includes(row.filename)), before.ledger)
    assert.equal(after.ledger.find(row => row.filename === baseline_migration)?.attempts, 0)
    assert.deepEqual(await snapshot(connection, false, true), original_rows)
    assert.deepEqual(await schema(connection), initialized_schema)
    assert.equal(safe_rollback(before, after), false)
    assert.notEqual(release_plan(after, identity).id, plan.id)
    await assert.rejects(command('plan', packaged_plan.id, 'cloud-v1', hash))
    await assert.rejects(command('rollback'))
    await command('verify')
    await command('receipt', 'maintenance', 'integration-1')
    const receipt = JSON.parse(await readFile(resolve(directory, 'result.json'), 'utf8'))
    assert.equal(receipt.plan_id, packaged_plan.id)
    assert.equal(receipt.execution_id, 'integration-1')
    console.log('Deployment verified: fresh schema, both predecessor histories, redaction, WebP and cover label guards, recovery, unchanged receipts, admission and rollback fencing')
  }
  finally {
    try {
      for (const name of created)
        await connection.query(`DROP DATABASE \`${name}\``)
    }
    finally { await connection.end() }
    if (plan_directory) {
      assert.equal(dirname(resolve(plan_directory)), resolve(tmpdir()))
      assert(basename(plan_directory).startsWith('stupig-deployment-plan-'))
      await rm(plan_directory, { recursive: true, force: true })
    }
  }
}

verify().catch((error: unknown) => {
  const diagnostic = error instanceof assert.AssertionError ? ` at ${error.stack?.split('\n').find(line => line.includes('deployment.ts:'))?.trim() ?? 'assertion'}` : ''
  console.error(`Isolated deployment verification failed${diagnostic}; production targets are not supported`)
  process.exitCode = 1
})
