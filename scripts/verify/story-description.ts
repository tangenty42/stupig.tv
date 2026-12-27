import type { RowDataPacket } from 'mysql2/promise'
import type { MigrationCheckpoint, MigrationContext } from '../migration/contract'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { runtime_config } from '@config/loader'
import { stml_source_hash } from '@server/services/content/stml-version'
import mysql from 'mysql2/promise'
import { initialize_cli_environment } from '../../config/lib/environment.mjs'
import { load_script, read_migrations } from '../migration/catalog'
import { prepare_migration_scripts, run_migrations } from '../migration/local'

initialize_cli_environment()
const config = runtime_config()
assert.equal(process.env.NODE_ENV, 'development')
assert.equal(config.db.host, '127.0.0.1')
assert(process.env.MYSQL_DEV_ROOT_PASSWORD)
const name = `stupig_description_qa_${randomUUID().replaceAll('-', '')}`
const admin = { host: config.db.host, port: config.db.port, user: 'root', password: process.env.MYSQL_DEV_ROOT_PASSWORD }
const connection = await mysql.createConnection({ ... admin, timezone: 'Z' })
let created = false
try {
  await connection.query('CREATE DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci', [name])
  created = true
  await connection.changeUser({ database: name })
  const options = { maintenance: true, database_config: { ... config.db, ... admin, name }, manifest: await prepare_migration_scripts() }
  const filename = '20261217000000_story_description.ts'
  const migration = await load_script(read_migrations('migrations', options.manifest).find(file => file.filename === filename)!)
  await run_migrations({ ... options, through: '20261214180000_stml_id_references.ts' })
  const source = ['---', 'title: 测试', '# desc: 注释', '"desc": |-', '  desc: 正文', '---', '<p>desc: 原文</p>', '<link-card src="story-id://10" />'].join('\r\n')
  const expected = source.replace('"desc"', '"description"')
  for (let id = 100; id < 118; id ++) {
    const published = id === 100
    const metadata = published ? { title: '测试', desc: 'desc: 正文', archive: { title: '测试', desc: 'desc: 正文' } } : { desc: 'desc: 正文' }
    await connection.execute('INSERT INTO content_entries (id,kind) VALUES (?,\'story\')', [id])
    await connection.execute(`INSERT INTO content_versions (id,entry_id,version,revision,source,source_revision,source_hash,metadata,parser_version,published_at,effective_at)
      VALUES (?,?,?,1,?,1,?,?,1,IF(?,NOW(),NULL),IF(?,NOW(),NULL))`,
    [id, id, published ? 1 : null, source, stml_source_hash(source), JSON.stringify(metadata), published, published])
    const from = source.indexOf('story-id://10')
    await connection.execute(`INSERT INTO content_references (version_id,source_from,source_to,scheme,destination,context,confidential)
      VALUES (?,?,?,'story','story-id://10','link',0)`, [id, from, from + 13])
  }
  let checkpoint: MigrationCheckpoint = null
  const context: MigrationContext = {
    filename, db: connection, signal: new AbortController().signal,
    checkpoint: {
      get value() { return checkpoint },
      save: async (value) => { checkpoint = value },
    },
    assert_active: async () => {
      if (checkpoint !== null)
        throw new Error('interrupted')
    },
    transaction: async (work) => {
      await connection.beginTransaction()
      try {
        const result = await work(connection)
        await connection.commit()
        return result
      }
      catch (error) {
        await connection.rollback()
        throw error
      }
    },
    oss: async () => { throw new Error('SQL only') },
  }
  // Test blocking diagnostics against the same frozen artifact as the interrupted run.
  await connection.beginTransaction()
  try {
    const duplicate = source.replace('title:', 'description:')
    await connection.execute('UPDATE content_versions SET source=?,source_hash=? WHERE id=101', [duplicate, stml_source_hash(duplicate)])
    await connection.execute('UPDATE content_versions SET metadata=? WHERE id=102', [JSON.stringify({ desc: '旧', description: '新' })])
    const plan = await migration.plan(context)
    assert(plan.blocked)
    assert.deepEqual(plan.issues?.map(issue => issue.code), ['duplicate_description version=101', 'metadata_conflict version=102'])
  }
  finally {
    await connection.rollback()
  }
  assert.equal((await migration.plan(context)).counts?.sources, 18)
  await assert.rejects(migration.apply(context), /interrupted/)
  assert.equal((await migration.plan(context)).counts?.sources, 2)
  await migration.apply({ ... context, assert_active: async () => {} })
  assert(await migration.verify(context))
  await run_migrations(options)
  const [rows] = await connection.query<RowDataPacket[]>(`SELECT v.*,r.source_from,r.source_to FROM content_versions v
    JOIN content_references r ON r.version_id=v.id WHERE v.id BETWEEN 100 AND 117`)
  assert.equal(rows.length, 18)
  for (const row of rows) {
    assert.equal(row.source, expected)
    assert.equal(row.source.slice(row.source_from, row.source_to), 'story-id://10')
    assert(stml_source_hash(expected).equals(row.source_hash))
    assert.equal(row.metadata.description, 'desc: 正文')
    if (row.version)
      assert.equal(row.metadata.archive.description, 'desc: 正文')
    for (const cache of [row.ast, row.ast_public]) {
      assert.equal(cache.revision, '2')
      assert.equal(cache.bodyFrom, expected.indexOf('<p>'))
    }
  }
  console.log('Story description migration verified')
}
finally {
  if (created)
    await connection.query('DROP DATABASE ??', [name])
  await connection.end()
}
