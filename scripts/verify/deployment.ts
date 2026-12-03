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
import { baseline_migration, retired_migrations } from '../migration/baseline'
import { build_maintenance } from '../migration/build'
import { revised_stml_cutover } from '../migration/catalog'
import { run_migrations } from '../migration/local'

const before_stml = '20261123111552_clear_bcrypt_passwords.sql'

/** Exercise production upgrade admission against a uniquely owned loopback database. */
async function verify() {
  initialize_cli_environment()
  assert.equal(process.env.NODE_ENV, 'development')
  const config = load_database_config()
  assert.equal(config.host, '127.0.0.1')
  const password = process.env.MYSQL_DEV_ROOT_PASSWORD
  assert(password)
  const name = `stupig_deployment_qa_${randomUUID().replaceAll('-', '')}`
  assert.match(name, /^stupig_deployment_qa_[a-f\d]{32}$/)
  const connection = await mysql.createConnection({ host: config.host, port: config.port, user: 'root', password, timezone: 'Z' })
  let plan_directory: string | undefined
  try {
    await connection.query(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`)
    await connection.changeUser({ database: name })
    const options = { database_config: { ... config, name, user: 'root', password } }
    // Build a predecessor schema in the isolated database. Its old scripts already ran,
    // so the upgrade should preserve both their receipts and the data they produced.
    await run_migrations({ ... options, through: baseline_migration })
    await connection.execute('DELETE FROM migration_runs WHERE filename = ?', [baseline_migration])
    await assert.rejects(run_migrations({ ... options, preflight: true }), { code: 'baseline_prerequisites' })
    for (const [filename, checksum] of retired_migrations) {
      await connection.execute(`INSERT INTO migration_runs (filename, checksum, status, phase, attempts, finished_at)
        VALUES (?, ?, 'completed', 'verify', 1, CURRENT_TIMESTAMP)`, [filename, checksum])
    }
    await connection.query(`INSERT INTO users (id, username, phone, password_hash, permissions)
      VALUES (1, 'fixture', '19900000001', '$2a$fixture', JSON_ARRAY(JSON_OBJECT('field', 'content_private', 'level', 'read'))),
             (2, 'editor', '19900000002', '$2b$fixture', JSON_ARRAY(JSON_OBJECT('field', 'admin_access', 'level', 'full'),
               JSON_OBJECT('field', 'content_manage', 'level', 'full'), JSON_OBJECT('field', 'content_private', 'level', 'read'))),
             (3, 'unknown', '19900000003', '$2y$fixture', JSON_ARRAY(JSON_OBJECT('field', 'retired', 'level', 'read'))),
             (4, 'converted', '19900000004', '$argon2id$fixture', JSON_ARRAY(JSON_OBJECT('field', 'content_access', 'level', 'full')))`)
    await connection.execute(`INSERT INTO content_stories (id,title,event_precision,event_dates,markdown,namespace_revision)
      VALUES (1,'fixture','day',JSON_ARRAY('2026-10-31'),?,0)`, ['---\r\ntitle: fixture\r\n---\r\n# 原文字节\r\n[附件](att://example?a=1#part)\n'])
    await connection.query(`INSERT INTO content_story_drafts (id, story_id, markdown, published_main_revision, unpublished_changes)
      SELECT REPEAT('a', 32), id, markdown, revision, 0 FROM content_stories WHERE id = 1`)
    const [before_rows] = await connection.query('SELECT id,SHA2(markdown,256) AS digest,revision,namespace_revision FROM content_stories ORDER BY id')
    const before = (await run_migrations({ ... options, preflight: true })).preflight!
    assert.deepEqual(before.pending.filter(({ filename }) => filename <= before_stml).map(({ filename, execution, action }) => [filename, execution, action]), [
      [baseline_migration, 'maintenance', 'record'],
      ['20261112160000_account_permission_levels.sql', 'maintenance', undefined],
      ['20261116000000_drop_legacy_attachment_storage.sql', 'maintenance', undefined],
      ['20261117220000_redaction_files.sql', 'maintenance', undefined],
      [before_stml, 'maintenance', undefined],
    ])
    const cutover = before.pending.find(({ filename }) => filename > before_stml)
    assert.equal(cutover?.filename, revised_stml_cutover)
    assert.equal(cutover.execution, 'maintenance')
    const [ledger] = await connection.query('SELECT filename,checksum,status,attempts,finished_at FROM migration_runs ORDER BY filename')
    await assert.rejects(run_migrations(options), /维护窗口/)
    const [ledger_after] = await connection.query('SELECT filename,checksum,status,attempts,finished_at FROM migration_runs ORDER BY filename')
    assert.deepEqual(ledger_after, ledger, 'Ordinary startup must not record the baseline')
    const hash = 'a'.repeat(64)
    const identity = { commit: 'a'.repeat(40), app: `registry.example/app@sha256:${hash}`, mqtt: `registry.example/app@sha256:${hash}`, environment_sha256: hash, compose_sha256: hash, previous_protocol: 'cloud-v1' as const, previous_release_sha256: hash }
    const plan = release_plan(before, identity)
    // Use the delivered production bundle, not a mocked release controller.
    await build_maintenance()
    const directory = await mkdtemp(resolve(tmpdir(), 'stupig-deployment-plan-'))
    plan_directory = directory
    const bundle = resolve(process.cwd(), '.output/server/maintenance/release.mjs')
    const execute = promisify(execFile)
    const bundle_env = {
      ... process.env, NODE_ENV: 'production', MYSQL_HOST: config.host, MYSQL_PORT: String(config.port), MYSQL_DATABASE: name,
      MYSQL_USER: 'root', MYSQL_PASSWORD: password, RELEASE_SHA: identity.commit,
      APP_IMAGE: identity.app, MQTT_IMAGE: identity.mqtt,
    }
    await writeFile(resolve(directory, '.env.prod'), 'isolated-plan-fixture=1\n')
    await writeFile(resolve(directory, 'docker-compose.yml'), 'services: {}\n')
    // The optional directory argument is used only by this isolated verifier.
    const command = async (... args: string[]) => execute(process.execPath, [bundle, ... args, '--directory', directory], { env: bundle_env, cwd: process.cwd() })
    await command('plan', 'new', 'cloud-v1', hash)
    const packaged_plan = JSON.parse(await readFile(resolve(directory, 'plan.json'), 'utf8'))
    assert.deepEqual(packaged_plan.migrations, before)
    await command('plan', packaged_plan.id, 'cloud-v1', hash)
    await writeFile(resolve(directory, 'decision.env'), 'DB_NAME=edited\n')
    await command('plan', packaged_plan.id, 'cloud-v1', hash)
    assert((await readFile(resolve(directory, 'decision.env'), 'utf8')).includes(`DB_NAME=${name}\n`))
    await writeFile(resolve(directory, '.env.prod'), 'changed=1\n')
    await assert.rejects(command('plan', packaged_plan.id, 'cloud-v1', hash))
    await writeFile(resolve(directory, '.env.prod'), 'isolated-plan-fixture=1\n')
    // The predecessor upgrades preserve the original bytes. The STML cutover
    // deliberately rewrites both copies of the document after that boundary.
    await run_migrations({ ... options, maintenance: true, through: before_stml })
    const [users] = await connection.query<mysql.RowDataPacket[]>('SELECT permissions, password_hash FROM users WHERE id BETWEEN 1 AND 4 ORDER BY id')
    assert.deepEqual(users.map(user => user.permissions), [
      [{ field: 'content_access', level: 'private_read' }],
      [{ field: 'admin_access', level: 'readonly' }, { field: 'content_access', level: 'full' }],
      null,
      [{ field: 'content_access', level: 'full' }],
    ])
    assert.deepEqual(users.map(user => user.password_hash), [null, null, null, '$argon2id$fixture'])
    const [pre_cutover_rows] = await connection.query('SELECT id,SHA2(markdown,256) AS digest,revision,namespace_revision FROM content_stories ORDER BY id')
    assert.deepEqual(pre_cutover_rows, before_rows)
    const aligned_draft_sql = `SELECT COUNT(*) AS n FROM content_story_drafts d JOIN content_stories s ON d.story_id=s.id
      WHERE BINARY d.markdown=BINARY s.markdown AND d.published_main_revision=s.revision AND d.unpublished_changes=0`
    const [[pre_cutover_draft]] = await connection.query<mysql.RowDataPacket[]>(aligned_draft_sql)
    assert.equal(Number(pre_cutover_draft!.n), 1)

    await run_migrations({ ... options, maintenance: true })
    const after = (await run_migrations({ ... options, preflight: true })).preflight!
    assert.equal(after.pending.length, 0)
    assert(after.ledger.every(row => row.status === 'completed' && row.finished))
    assert.equal(after.ledger.find(row => row.filename === baseline_migration)?.attempts, 0)
    assert.equal(after.ledger.find(row => row.filename.endsWith('_account_permission_levels.sql'))?.attempts, 1)
    assert.equal(after.ledger.find(row => row.filename === revised_stml_cutover)?.attempts, 1)
    const [[story]] = await connection.query<mysql.RowDataPacket[]>('SELECT markdown, revision, namespace_revision FROM content_stories WHERE id = 1')
    assert.match(story!.markdown, /<h1>原文字节<\/h1>/u)
    assert.match(story!.markdown, /<link-card src="att:\/\/example\?a=1#part">附件<\/link-card>/u)
    assert.equal(Number(story!.revision), 2)
    assert.equal(Number(story!.namespace_revision), 0)
    const [[draft]] = await connection.query<mysql.RowDataPacket[]>(aligned_draft_sql)
    assert.equal(Number(draft!.n), 1)
    assert.equal(safe_rollback(before, after), false, 'A shared protocol marker does not make schema rollback safe')
    assert.notEqual(release_plan(after, identity).id, plan.id, 'Old approval must expire when the ledger changes')
    await assert.rejects(command('plan', packaged_plan.id, 'cloud-v1', hash))
    await assert.rejects(command('rollback'))
    await command('verify', 'before-start')
    await command('receipt', 'maintenance', 'integration-1')
    const receipt = JSON.parse(await readFile(resolve(directory, 'result.json'), 'utf8'))
    assert.equal(receipt.plan_id, packaged_plan.id)
    assert.equal(receipt.execution_id, 'integration-1')
    console.log('Deployment admission, zero-write rejection, maintenance upgrade, byte preservation before STML, draft conversion and rollback fencing passed')
  }
  finally {
    await connection.query(`DROP DATABASE IF EXISTS \`${name}\``)
    await connection.end()
    if (plan_directory) {
      assert.equal(dirname(resolve(plan_directory)), resolve(tmpdir()))
      assert(basename(plan_directory).startsWith('stupig-deployment-plan-'))
      await rm(plan_directory, { recursive: true, force: true })
    }
  }
}

verify().catch(() => {
  console.error('Isolated deployment verification failed; production targets are not supported')
  process.exitCode = 1
})
