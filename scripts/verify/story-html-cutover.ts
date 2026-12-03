import type { Connection, RowDataPacket } from 'mysql2/promise'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { load_database_config } from '@config/loader'
import mysql from 'mysql2/promise'
import { initialize_cli_environment } from '../../config/lib/environment.mjs'
import { readArchiveRows } from '../../prototypes/story-html/migration/archive-snapshot'
import { parseArchive, publicArchive } from '../../prototypes/story-html/src/core'
import { prepare_migration_scripts, run_migrations } from '../migration/local'

const beforeCutover = '20261123111552_clear_bcrypt_passwords.sql'
const cutover = '20261130120000_content_html_archive.ts'
const published = '---\ntitle: 迁移演练\nlabel: 记录 #置顶\n---\n\n公开 **正文**\n\n<good>隐藏文字</good>\n'
const protectedDraft = `${published}\n<!-- THIS IS A GOOD DOCUMENT -->`

async function copyDevelopment(config: ReturnType<typeof load_database_config>, target: Connection) {
  assert.equal(config.name, 'stupig_tv')
  const source = await mysql.createConnection({
    host: config.host, port: config.port, database: config.name, user: config.user, password: config.password,
  })
  try {
    await source.query('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ')
    await source.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY')
    const snapshot = await readArchiveRows(source, '')
    await source.rollback()
    for (const row of snapshot.published) {
      await target.execute(`INSERT INTO content_stories (id, title, cover, cover_label, label, event_precision, event_dates, markdown, revision)
        VALUES (?, ?, ?, ?, ?, 'day', JSON_ARRAY(), ?, ?)`, [row.id, row.title, row.cover, row.cover_label, row.label, row.markdown, row.revision])
    }
    for (const row of snapshot.drafts) {
      await target.execute(`INSERT INTO content_story_drafts (id, story_id, markdown, draft_revision, published_main_revision,
        unpublished_changes, lease_epoch, lease_page_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [row.id, row.story_id, row.markdown, row.draft_revision, row.published_main_revision, row.unpublished_changes, row.lease_epoch, row.lease_active ? 'c'.repeat(32) : null])
    }
    for (const row of snapshot.attachments) {
      await target.execute(`INSERT INTO content_story_attachments (id, story_id, file_name, parent_id, is_folder, is_private, version)
        VALUES (?, ?, ?, ?, ?, ?, 'fixture')`, [row.id, row.story_id, row.file_name, row.parent_id, row.is_folder, row.is_private])
    }
    return { published: snapshot.published.length, drafts: snapshot.drafts.length, attachments: snapshot.attachments.length }
  }
  finally { await source.end() }
}

async function verify() {
  const { args } = initialize_cli_environment()
  assert(args.length === 0 || args.join(' ') === '--copy-development')
  const config = load_database_config()
  assert(process.env.NODE_ENV === 'development' && ['127.0.0.1', 'localhost'].includes(config.host))
  const password = process.env.MYSQL_DEV_ROOT_PASSWORD
  assert(password, 'MYSQL_DEV_ROOT_PASSWORD is required')
  const name = `stupig_story_html_qa_${randomUUID().replaceAll('-', '')}`
  assert(/^stupig_story_html_qa_[a-f\d]{32}$/u.test(name))
  const connection = { host: config.host, port: config.port, user: 'root', password }
  const root = await mysql.createConnection(connection)
  let probe: Connection | undefined
  let created = false
  try {
    await root.query(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`)
    created = true
    const manifest = await prepare_migration_scripts()
    const run = (options: Parameters<typeof run_migrations>[0] = {}) => run_migrations({
      ... options,
      manifest,
      database_config: { ... config, name, user: 'root', password },
    })
    await run({ through: beforeCutover, maintenance: true })
    probe = await mysql.createConnection({ ... connection, database: name })
    if (args.length) {
      const inventory = await copyDevelopment(config, probe)
      await run({ dry_run: true, through: cutover })
      await run({ maintenance: true, through: cutover })
      const migrated = await readArchiveRows(probe, '')
      assert.equal(migrated.published.length, inventory.published)
      assert.equal(migrated.drafts.length, inventory.drafts)
      assert.equal(migrated.attachments.length, inventory.attachments)
      assert(migrated.published.every(row => publicArchive(parseArchive(row.markdown))))
      assert(migrated.drafts.every(row => ! row.lease_active))
      console.log(`story_html_development_copy_verified: ${JSON.stringify(inventory)}`)
      return
    }
    const firstDraft = 'a'.repeat(32)
    const blankDraft = 'b'.repeat(32)
    await probe.execute(`INSERT INTO content_stories (id, title, label, event_precision, event_dates, markdown, revision)
      VALUES (7, '迁移演练', '记录 #置顶', 'day', JSON_ARRAY(), ?, 9)`, [published])
    await probe.execute(`INSERT INTO content_story_drafts (id, story_id, markdown, draft_revision, published_main_revision,
      unpublished_changes, lease_epoch, lease_page_id, last_command_seq)
      VALUES (?, 7, ?, 4, 9, 1, 10, ?, 3), (?, NULL, ?, 1, NULL, 1, 0, NULL, 0)`,
    [firstDraft, protectedDraft, 'c'.repeat(32), blankDraft, '---\ntitle: \n---\n'])

    async function story() {
      const [[row]] = await probe!.execute<RowDataPacket[]>('SELECT title, label, markdown, revision FROM content_stories WHERE id = 7')
      return row!
    }
    await run({ dry_run: true, through: cutover })
    await assert.rejects(run({ maintenance: true, through: cutover }), { code: 'plan_blocked' })
    assert.equal((await story()).markdown, published)
    await probe.execute('UPDATE content_story_drafts SET markdown = ? WHERE id = ?', [published, firstDraft])
    await run({ dry_run: true, through: cutover })
    assert.equal((await story()).markdown, published)
    await run({ maintenance: true, through: cutover })

    const converted = await story()
    assert.equal(converted.label, '记录\t#置顶')
    assert.equal(converted.revision, 10)
    assert.match(converted.markdown, /<strong>正文<\/strong>/u)
    const publicView = publicArchive(parseArchive(converted.markdown))
    assert(publicView)
    assert.match(JSON.stringify(publicView), /"type":"redacted"/u)
    assert.doesNotMatch(JSON.stringify(publicView), /隐藏文字/u)
    const [[draft]] = await probe.execute<RowDataPacket[]>(`SELECT markdown, draft_revision, published_main_revision, unpublished_changes,
      lease_epoch, lease_page_id, last_command_seq FROM content_story_drafts WHERE id = ?`, [firstDraft])
    assert.equal(Number(draft!.draft_revision), 5)
    assert.equal(Number(draft!.published_main_revision), 10)
    assert.equal(Number(draft!.lease_epoch), 11)
    assert.equal(Number(draft!.last_command_seq), 0)
    assert.equal(draft!.lease_page_id, null)
    assert.equal(draft!.unpublished_changes, 1)
    assert.equal(draft!.markdown, converted.markdown)
    const [[empty]] = await probe.execute<RowDataPacket[]>('SELECT markdown FROM content_story_drafts WHERE id = ?', [blankDraft])
    assert.equal(empty!.markdown, '---\ntitle: ""\n---\n')
    const [[receipt]] = await probe.execute<RowDataPacket[]>('SELECT status, phase, checkpoint FROM migration_runs WHERE filename = ?', [cutover])
    assert.equal(receipt!.status, 'completed')
    assert.equal(receipt!.phase, 'verify')
    const checkpoint = typeof receipt!.checkpoint === 'string' ? JSON.parse(receipt!.checkpoint) : receipt!.checkpoint
    assert.match(checkpoint.destination, /^[a-f\d]{64}$/u)
    await run({ maintenance: true, through: cutover })
    assert.equal((await story()).revision, 10)
    console.log('story_html_cutover_verified: baseline, read-only plan, blocked protected content, maintenance commit, draft fencing, redaction, repeat')
  }
  finally {
    try {
      await probe?.end()
    }
    finally {
      try {
        if (created)
          await root.query(`DROP DATABASE \`${name}\``)
      }
      finally { await root.end() }
    }
  }
}

void verify().catch((error: NodeJS.ErrnoException) => {
  // SQL driver errors can include statements and fixtures. Only emit the code.
  console.error(`story_html_cutover_failed: ${error.code ?? 'verification_failed'}`)
  process.exitCode = 1
})
