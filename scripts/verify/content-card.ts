import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { load_database_config } from '@config/loader'
import mysql from 'mysql2/promise'
import { initialize_cli_environment } from '../../config/lib/environment.mjs'
import { stml_source_hash } from '../../server/services/content/stml-version'
import { run_migrations } from '../migration/local'

initialize_cli_environment()
assert.equal(process.env.NODE_ENV, 'development')
const config = load_database_config()
assert.equal(config.host, '127.0.0.1')
assert(process.env.MYSQL_DEV_ROOT_PASSWORD)
const name = `stupig_card_qa_${randomUUID().replaceAll('-', '')}`
const admin = { host: config.host, port: config.port, user: 'root', password: process.env.MYSQL_DEV_ROOT_PASSWORD }
const db = await mysql.createConnection({ ... admin, timezone: 'Z' })
let created = false
try {
  await db.query('CREATE DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci', [name])
  created = true
  await db.changeUser({ database: name })
  const options = { maintenance: true, database_config: { ... config, ... admin, name } }
  await run_migrations({ ... options, through: '20261220180900_retire_decision_query.sql' })
  const [entry] = await db.execute<ResultSetHeader>('INSERT INTO content_entries(kind) VALUES (?)', ['story'])
  const [target] = await db.execute<ResultSetHeader>('INSERT INTO content_entries(kind) VALUES (?)', ['story'])
  const url = `story-id://${target.insertId}`
  const header = '---\r\ntitle: 示例 # <story-card>\r\n---\r\n\r\n<!-- <story-card /> -->\r\n'
  const body = (tag: string) => `<p>🐷<${tag} src="${url}" title="story-card">说明</${tag}><${tag} src="${url}" /><link-card src="${url}">链接</link-card></p>\r\n`
  const source = header + body('story-card')
  const expected = header + body('content-card')
  // Cross the 16-row checkpoint boundary and keep both draft and published rows.
  for (let i = 0; i <= 16; i ++) {
    const [row] = await db.execute<ResultSetHeader>(`INSERT INTO content_versions
      (entry_id,version,revision,source,source_revision,source_hash,parser_version,published_at,effective_at)
      VALUES (?,?,1,?,1,?,1,IF(?,NOW(),NULL),IF(?,NOW(),NULL))`,
    [entry.insertId, i || null, source, stml_source_hash(source), i, i])
    for (const { index } of source.matchAll(/story-id:\/\/\d+/gu)) {
      await db.execute(`INSERT INTO content_references(version_id,source_from,source_to,scheme,destination,target_entry_id,context,confidential)
        VALUES (?,?,?,'story',?,?,'link',0)`, [row.insertId, index, index + url.length, url, target.insertId])
    }
  }
  await run_migrations(options)
  await run_migrations(options)
  const [rows] = await db.execute<RowDataPacket[]>(`SELECT v.source,v.source_hash,v.source_revision,v.ast,v.ast_public,r.* FROM content_versions v
    JOIN content_references r ON v.id=r.version_id WHERE v.entry_id=? ORDER BY v.id,r.source_from`, [entry.insertId])
  assert.equal(rows.length, 51)
  for (const row of rows) {
    assert.equal(row.source, expected)
    assert(stml_source_hash(expected).equals(row.source_hash))
    assert.equal(Number(row.source_revision), 2)
    assert.equal(Number(row.target_entry_id), target.insertId)
    assert.equal(expected.slice(row.source_from, row.source_to), url)
    for (const ast of [row.ast, row.ast_public]) {
      assert.equal(ast.revision, '2')
      assert(JSON.stringify(ast.nodes).includes('"tag":"content-card"'))
    }
  }
  console.log('Verified 17 versions and 51 reference positions')
}
finally {
  if (created)
    await db.query('DROP DATABASE ??', [name])
  await db.end()
}
