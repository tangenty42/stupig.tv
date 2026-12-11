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
const create_story_visits = '20261211102900_create_content_story_visits.sql'
const count_story_visits = '20261211133000_count_signed_in_story_visits.sql'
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

async function snapshot(connection: Connection, legacy = false) {
  const [stories] = await connection.query<RowDataPacket[]>('SELECT * FROM content_stories ORDER BY id')
  const [drafts] = await connection.query('SELECT * FROM content_story_drafts ORDER BY id')
  const [attachments] = await connection.query<RowDataPacket[]>('SELECT * FROM content_story_attachments ORDER BY id')
  if (legacy) {
    for (const row of stories) {
      assert.equal(row.cover_label, '')
      delete row.cover_label
    }
    for (const row of attachments) {
      row.link_version_seed = row.redacted_revision
      for (const key of ['redacted_revision', 'redacted_display_key', 'redacted_fallback_key', 'redacted_metadata', 'redacted_lqip'])
        delete row[key]
    }
  }
  const [transfers] = await connection.query('SELECT * FROM content_transfer_sessions ORDER BY id')
  const [image_jobs] = await connection.query('SELECT * FROM content_image_jobs ORDER BY id')
  return { stories, drafts, attachments, transfers, image_jobs }
}

async function seed_legacy_redaction_history(connection: Connection) {
  await connection.query(`INSERT INTO content_story_attachments (id,story_id,parent_id,file_name,object_key,is_private,version,redacted_revision)
    VALUES (2,1,1,'photo.png.good','private-key',1,'private-etag',5), (3,1,1,'photo.png','public-key',0,'public-etag',0)`)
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
    return { database_config: { ... target, name } }
  }
  try {
    const empty = await create('empty')
    const preflight = (await run_migrations({ ... empty, preflight: true })).preflight!
    assert.deepEqual(preflight.pending.map(({ filename, action, execution }) => [filename, action, execution]),
      [[baseline_migration, 'initialize', 'maintenance'], [retire_redaction, undefined, 'maintenance'], [retire_webp, undefined, 'maintenance'], [drop_cover_label, undefined, 'maintenance'], [create_story_visits, undefined, 'automatic'], [count_story_visits, undefined, 'automatic']])
    await assert.rejects(run_migrations(empty), { code: 'maintenance_required' })
    await run_migrations({ ... empty, maintenance: true })
    const initialized = (await run_migrations({ ... empty, preflight: true })).preflight!
    assert.equal(initialized.pending.length, 0)
    assert.equal(initialized.ledger.length, Object.keys(baseline_sql_checksums).length + 6)
    assert(initialized.ledger.every(row => row.finished))
    const initialized_schema = await schema(connection)
    assert(initialized.ledger.some(row => row.filename === count_story_visits && row.finished))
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
    await run_migrations({ ... frozen, through: create_story_visits })
    await connection.execute('INSERT INTO users (id, username, phone, password_hash) VALUES (?, ?, ?, ?)', [501, 'Visit fixture', '10000000501', ''])
    await connection.query(`INSERT INTO content_story_visits (story_id, visitor_key, user_id, last_viewed_at)
      VALUES (1, UNHEX(REPEAT('01', 32)), 501, UTC_TIMESTAMP(6)), (1, UNHEX(REPEAT('02', 32)), NULL, UTC_TIMESTAMP(6))`)
    await run_migrations(frozen)
    const [migrated_visits] = await connection.query<RowDataPacket[]>('SELECT user_id, visit_count FROM content_story_visits ORDER BY user_id')
    assert.deepEqual(migrated_visits.map(row => [row.user_id, Number(row.visit_count)]), [[null, 1], [501, 1]])
    assert.deepEqual(await schema(connection), initialized_schema)
    assert.deepEqual(await snapshot(connection), cleared_frozen_rows)
    assert.equal(cleared_frozen_rows.attachments[1]!.link_version_seed, 5)
    const frozen_upgrade = (await run_migrations({ ... frozen, preflight: true })).preflight!
    assert.equal(frozen_upgrade.pending.length, 0)
    assert.equal(frozen_upgrade.ledger.find(row => row.filename === frozen_archive_cutover)?.checksum, retired_migrations.get(frozen_archive_cutover))
    assert(! frozen_upgrade.ledger.some(row => row.filename === revised_stml_cutover))

    const options = await create('revised')
    const name = options.database_config.name
    await prepare_predecessor(connection, revised_stml_cutover)
    await seed_legacy_redaction_history(connection)
    const original_rows = await snapshot(connection, true)
    const before = (await run_migrations({ ... options, preflight: true })).preflight!
    assert.deepEqual(before.pending.map(({ filename, execution, action }) => [filename, execution, action]),
      [[baseline_migration, 'maintenance', 'record'], [retire_redaction, 'maintenance', undefined], [retire_webp, 'maintenance', undefined], [drop_cover_label, 'maintenance', undefined], [create_story_visits, 'automatic', undefined], [count_story_visits, 'automatic', undefined]])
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
    assert.deepEqual(after.ledger.filter(row => ! [baseline_migration, retire_redaction, retire_webp, drop_cover_label, create_story_visits, count_story_visits].includes(row.filename)), before.ledger)
    assert.equal(after.ledger.find(row => row.filename === baseline_migration)?.attempts, 0)
    assert.deepEqual(await snapshot(connection), original_rows)
    assert.deepEqual(await schema(connection), initialized_schema)
    assert.equal(safe_rollback(before, after), false)
    assert.notEqual(release_plan(after, identity).id, plan.id)
    await assert.rejects(command('plan', packaged_plan.id, 'cloud-v1', hash))
    await assert.rejects(command('rollback'))
    await command('verify', 'before-start')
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
