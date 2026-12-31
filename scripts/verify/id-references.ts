import type { RowDataPacket } from 'mysql2/promise'
import type { MigrationCheckpoint } from '../migration/contract'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { runtime_config } from '@config/loader'
import { content_image_formats } from '@shared/content/attachments/image-format'
import { parse_stored_policy, policy_stml_source } from '@shared/policies'
import { parseArchive } from '@stupig/stml'
import mysql from 'mysql2/promise'
import { initialize_cli_environment } from '../../config/lib/environment.mjs'
import { load_script, read_migrations } from '../migration/catalog'
import { prepare_migration_scripts, run_migrations } from '../migration/local'
import { acquire_policy_lease, draft_actor, save_policy_draft } from './draft-actor'

initialize_cli_environment()
const config = runtime_config()
assert.equal(process.env.NODE_ENV, 'development')
assert.equal(config.db.host, '127.0.0.1')
assert(process.env.MYSQL_DEV_ROOT_PASSWORD)
const name = `stupig_idrefs_qa_${randomUUID().replaceAll('-', '')}`
const admin = { host: config.db.host, port: config.db.port, user: 'root', password: process.env.MYSQL_DEV_ROOT_PASSWORD }
const connection = await mysql.createConnection({ ... admin, timezone: 'Z' })
let pool: mysql.Pool | undefined
let stop: (() => void | Promise<unknown>) | undefined
let created = false
const storyDocument = (title: string, body = '<p>档案正文</p>') => `---\ntitle: ${title}\n---\n\n${body}\n`
function policyDocument(source: string) {
  return policy_stml_source({ title: '引用身份专项', source, summary: '测试', change_summary: '测试',
    scope: { audience: '测试对象', fields: '测试数据', purpose: '测试', retention: '测试期间' } })
}

try {
  await connection.query('CREATE DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci', [name])
  created = true
  await connection.changeUser({ database: name })
  const options = { maintenance: true, database_config: { ... config.db, ... admin, name }, manifest: await prepare_migration_scripts() }
  await run_migrations({ ... options, through: '20261214170000_policy_body_evidence.ts' })
  Object.assign(config.db, admin, { name })
  config.mqtt.host = '127.0.0.1'
  config.mqtt.port = 1
  config.integrations.mqtt.topicPrefix = `stupig/qa/${name}`
  pool = (await import('@server/lib/db')).db
  stop = (await import('@server/lib/mqtt')).stop_mqtt_client
  const policy = await import('@server/services/content/kinds/legal/policy-admin.service')
  const policyReader = await import('@server/services/policy-store')
  const story = await import('@server/services/content/kinds/story/story.service')
  const { get_delete_impact } = await import('@server/services/content/references/delete-impact.service')
  const { editor_reference_targets } = await import('@server/services/content/references/reference-editor.service')
  const { index_content_version } = await import('@server/services/content/version.repository')
  const { build_stml_version } = await import('@server/services/content/stml-version')
  const { policy_body_hash } = await import('@server/services/content/policy-body-evidence')
  const { ensure_workspace_root } = await import('@server/services/content/attachments/workspace.repository')
  await connection.query('INSERT INTO users(id,username,phone,password_hash,is_admin) VALUES (1,\'idref\',\'13800000001\',\'unused\',1)')
  const actor = await draft_actor(connection, 1)
  await connection.query('ALTER TABLE content_entries AUTO_INCREMENT=10')
  const target = await story.create_story(1, storyDocument('同名目标'))
  assert.equal(target, 10)
  const sourceEntry = await story.create_story(1, storyDocument('有引用的档案'))
  const [[sourceRow]] = await connection.query<RowDataPacket[]>('SELECT CAST(id AS CHAR) id FROM content_versions WHERE entry_id=? AND version=1', [sourceEntry])
  const root = await ensure_workspace_root(connection, sourceEntry)
  const [coverFile] = await connection.execute<mysql.ResultSetHeader>(`INSERT INTO content_attachments
    (entry_id,parent_id,name,name_key,file_name,object_key,version,mime_type,file_size) VALUES(?,?,'cover.png','cover.png','cover.png','content/att/isolated-cover','v1','image/png',10)`, [sourceEntry, root])
  const oldStory = storyDocument('有引用的档案', '<p>🐷</p>\n\n<link-card src="story://同名目标?tab=1&amp;view=all#top">固定文案</link-card>')
    .replace('title: 有引用的档案', 'title: 有引用的档案\ncover: "att://cover.png"')
  const parsedStory = parseArchive(oldStory, { lintFormatting: false, historicalReferences: true })
  const storyCache = build_stml_version(oldStory, '1', parsedStory)
  await connection.execute(`UPDATE content_versions SET source=?,source_hash=?,ast=?,ast_public=?,metadata=JSON_SET(metadata,'$.cover','cover.png','$.archive',CAST(? AS JSON)) WHERE id=?`,
    [oldStory, storyCache.source_hash, storyCache.ast, storyCache.ast_public, JSON.stringify(parsedStory.meta), sourceRow!.id])
  await index_content_version(connection, sourceRow!.id, String(sourceEntry), oldStory, parsedStory, false)
  const [[item]] = await connection.query<RowDataPacket[]>(`SELECT CAST(p.id AS CHAR) id,CAST(p.entry_id AS CHAR) entry FROM policies p JOIN content_entries e ON e.id=p.entry_id WHERE e.\`key\`='terms'`)
  // Format 2 signed the release notes in the YAML header.
  const historicalChanges = 'changes: [隔离环境]\n'
  const historicalSource = policyDocument('<p>历史签署原文</p><link-card src="story://同名目标">历史链接</link-card>')
    .replace('---\n', `---\n${historicalChanges}`)
  const parsed = parse_stored_policy(historicalSource, 'agreement', 2)
  const cache = build_stml_version(historicalSource, '1', parsed.document)
  for (const version of [1, 2, 3]) {
    await connection.execute(`INSERT INTO content_versions(entry_id,version,revision,source,source_revision,source_hash,metadata,analysis,ast,ast_public,
      parser_version,published_by,published_at,effective_at,cancelled_at,cancelled_by) VALUES (?,?,?,?,1,?,?,?,?,?,1,1,UTC_TIMESTAMP(3)-INTERVAL 1 DAY,
      IF(?=1,UTC_TIMESTAMP(3)-INTERVAL 1 HOUR,UTC_TIMESTAMP(3)+INTERVAL 1 DAY),IF(?=3,UTC_TIMESTAMP(3),NULL),IF(?=3,1,NULL))`,
    [item!.entry, version, version, historicalSource, cache.source_hash, JSON.stringify({ ... parsed.metadata, change_summary: '隔离环境' }), JSON.stringify({ policy_body_v1: policy_body_hash(parsed.document) }), cache.ast, cache.ast_public, version, version, version])
    const [[row]] = await connection.query<RowDataPacket[]>('SELECT CAST(LAST_INSERT_ID() AS CHAR) id')
    await index_content_version(connection, row!.id, item!.entry, historicalSource, parsed.document, true)
    await connection.execute(`INSERT INTO policy_version_settings(version_id,version,policy_id,entry_id,confirmation_epoch,answer_options,content_hash,hash_version,
      published_by,publish_id,publish_hash) VALUES (?,?,?,?,1,JSON_ARRAY('同意本版','不同意'),REPEAT('8',64),2,1,UUID_TO_BIN(?),UNHEX(REPEAT('11',32)))`,
    [row!.id, version, item!.id, item!.entry, randomUUID()])
  }
  const [[original]] = await connection.query<RowDataPacket[]>('SELECT CAST(id AS CHAR) id FROM content_versions WHERE entry_id=? AND version=1', [item!.entry])
  for (let index = 1; index <= 4; index ++)
    await story.create_story(1, storyDocument(`断点批次夹具 ${index}`))
  const privacy = await policy.get_policy_item('privacy')
  const oldDraftSource = policyDocument('<p>旧协议草稿</p><link-card src="story://同名目标">仍在编辑</link-card>')
  const migratedDraftSource = oldDraftSource.replace('story://同名目标', 'story-id://10')
  const oldDraft = await save_policy_draft(actor, { key: 'privacy', base_id: null, draft_id: null, revision: 0, source: policyDocument('<p>旧协议草稿</p>') })
  const oldDraftDocument = parseArchive(oldDraftSource, { kind: 'legal', lintFormatting: false, historicalReferences: true })
  const oldDraftCache = build_stml_version(oldDraftSource, '1', oldDraftDocument)
  await connection.execute('UPDATE content_versions SET source=?,source_hash=?,ast=?,ast_public=? WHERE id=?',
    [oldDraftSource, oldDraftCache.source_hash, oldDraftCache.ast, oldDraftCache.ast_public, oldDraft.id])
  await index_content_version(connection, oldDraft.id, privacy.entry_id, oldDraftSource, oldDraftDocument, true)
  await connection.execute(`INSERT INTO account_policy_decisions(id,user_id,policy_id,policy_version_id,decision,source,submission_id) VALUES(1,1,?,?,'accepted','registration',UUID_TO_BIN('10000000-0000-4000-8000-000000000001'))`, [item!.id, original!.id])
  await connection.query(`INSERT INTO account_policy_receipts(user_id,submission_id,payload_hash,decision_id) VALUES(1,UUID_TO_BIN('10000000-0000-4000-8000-000000000001'),UNHEX(REPEAT('11',32)),1)`)
  // Later migrations retire answer_options and confirmation_reason.
  const evidence = () => connection.execute(`SELECT v.*,s.policy_id,s.confirmation_epoch,s.content_hash,s.hash_version,
    s.legacy_signing_material,s.published_by,s.publish_id,s.publish_hash,s.notified_at,r.*,d.*,receipt.* FROM content_versions v
    JOIN policy_version_settings s ON s.version_id=v.id JOIN content_references r ON r.version_id=v.id
    LEFT JOIN account_policy_decisions d ON d.policy_version_id=v.id LEFT JOIN account_policy_receipts receipt ON receipt.decision_id=d.id
    WHERE v.entry_id=? ORDER BY v.version,r.source_from`, [item!.entry])
  const before = (await evidence())[0]
  // Planning, interrupted execution and verification must use the same frozen parser.
  const filename = '20261214180000_stml_id_references.ts'
  const idReferencesMigration = await load_script(read_migrations('migrations', options.manifest).find(file => file.filename === filename)!)
  const scan = () => idReferencesMigration.plan({ filename, db: connection, signal: new AbortController().signal, checkpoint: { value: null } })
  await connection.query(`INSERT INTO content_reference_journals(scope_id,revision,entry_index,node_id,from_ref,to_ref,from_key,to_key,is_folder)
    VALUES (0,999,0,38,NULL,'story://同名目标',NULL,'story://同名目标',0)`)
  assert.match((await scan()).issues?.[0]?.code ?? '', /^legacy_name_reused /u)
  await assert.rejects(run_migrations(options), { code: 'plan_blocked' })
  const [[unchanged]] = await connection.query<RowDataPacket[]>('SELECT source FROM content_versions WHERE id=?', [sourceRow!.id])
  assert.equal(unchanged!.source, oldStory)
  await connection.query('DELETE FROM content_reference_journals WHERE scope_id=0 AND revision=999')
  const inventory = await scan()
  assert.equal(inventory.blocked, false, JSON.stringify(inventory.issues))
  assert.equal(inventory.counts?.policy_drafts, 1)
  assert.equal(inventory.counts?.converted, 2)
  let checkpoint: MigrationCheckpoint = null
  const interrupted = new Error('Stopped after first committed batch')
  const applyContext: Parameters<typeof idReferencesMigration.apply>[0] = {
    filename, db: connection, signal: new AbortController().signal,
    checkpoint: {
      get value() { return checkpoint },
      save: async (value) => { checkpoint = value },
    },
    assert_active: async () => {
      if (checkpoint !== null)
        throw interrupted
    },
    transaction: async (work) => {
      await connection.beginTransaction()
      try {
        const value = await work(connection)
        await connection.commit()
        return value
      }
      catch (error) {
        await connection.rollback()
        throw error
      }
    },
    oss: async () => { throw new Error('The STML data migration is SQL-only') },
  }
  await assert.rejects(idReferencesMigration.apply(applyContext), error => error === interrupted)
  assert(typeof checkpoint === 'string')
  const storedDraft = async () => (await connection.execute<RowDataPacket[]>('SELECT source,revision,source_revision FROM content_versions WHERE id=?', [oldDraft.id]))[0][0]!
  assert(BigInt(oldDraft.id) > BigInt(checkpoint))
  assert.equal((await storedDraft()).source, oldDraftSource)
  await idReferencesMigration.apply({ ... applyContext, assert_active: async () => {} })
  await run_migrations(options)
  await run_migrations(options)
  assert(await idReferencesMigration.verify(applyContext))
  assert.deepEqual((await evidence())[0], before)
  assert.deepEqual({ ... await storedDraft() }, { source: migratedDraftSource, revision: oldDraft.revision, source_revision: 2 })
  assert.equal(await policy.policy_source_for_editing({ key: 'privacy', id: oldDraft.id }), migratedDraftSource)
  const privacyBase = { key: 'privacy', base_id: null, draft_id: oldDraft.id, revision: oldDraft.revision }
  await assert.rejects(policy.preview({ ... privacyBase, source: migratedDraftSource, for_publication: true }), { statusCode: 400 })
  const continuedSource = migratedDraftSource.replace('旧协议草稿', '继续编辑')
  const continuedDraft = await save_policy_draft(actor, { ... privacyBase, source: continuedSource })
  assert.equal((await storedDraft()).source, continuedSource)
  assert.deepEqual((await connection.execute('SELECT scheme FROM content_references WHERE version_id=?', [continuedDraft.id]))[0], [])
  await assert.rejects(policy.preview({ ... privacyBase, revision: continuedDraft.revision, source: continuedSource, for_publication: true }), { statusCode: 400 })
  const editedDraftSource = migratedDraftSource.replace('story-id://10', `legal-id://${item!.entry}/1`)
  const corrected = await save_policy_draft(actor, { ... privacyBase, revision: continuedDraft.revision, source: editedDraftSource })
  assert.equal((await storedDraft()).source, editedDraftSource)
  const correctedBase = { ... privacyBase, revision: corrected.revision }
  const correctedPreview = await policy.preview({ ... correctedBase, source: editedDraftSource, for_publication: true })
  const published = await policy.publish(actor, { ... correctedBase, lease: await acquire_policy_lease(actor, correctedBase.key), publication_hash: correctedPreview.publication_hash!, mode: 'renew',
    reason: '修复旧引用', effective_at: null, submission_id: randomUUID() })
  assert.equal(published.version, 1)
  const [[converted]] = await connection.query<RowDataPacket[]>('SELECT source,source_revision,ast,ast_public FROM content_versions WHERE id=?', [sourceRow!.id])
  assert.equal(converted!.source, oldStory.replace('story://同名目标', 'story-id://10').replace('att://cover.png', `att-id://${coverFile.insertId}`))
  assert.equal((await story.get_story_body(sourceEntry, null))!.cover_url, null)
  await connection.execute(`UPDATE content_attachments SET original_key=object_key, display_key='content/att/cover-display',
    fallback_key='content/att/cover-fallback', object_key='content/att/cover-display', mime_type=?, version='v2',
    image_revision=1, image_metadata=JSON_OBJECT('width',120,'height',80) WHERE id=? AND entry_id=?`,
  [content_image_formats.display.mime, coverFile.insertId, sourceEntry])
  assert.match((await story.get_story_body(sourceEntry, null))!.cover_url!, new RegExp(`/attachments/${coverFile.insertId}\\?`))
  const impact = await get_delete_impact({ kind: 'story', id: target }, true, true)
  assert.equal(impact.sources[0]?.references[0]?.line, 8)
  assert.equal(impact.frozen_policy_versions, 3)
  const storyQueries = { ids: [{ scheme: 'story' as const, id: '10' }], names: [{ scheme: 'story' as const, name: '同名', search: true }] }
  const hidden = await editor_reference_targets(actor, { scope: item!.entry, kind: 'legal', ... storyQueries })
  assert.deepEqual(hidden, { ids: [null], names: [[]] })
  const lookup = await editor_reference_targets(actor, { scope: String(sourceEntry), kind: 'story', ... storyQueries })
  assert.equal(lookup.ids[0]?.id, '10')
  assert.equal(lookup.names[0]?.[0]?.id, '10')
  const first = await policy.policy_source_for_editing({ key: 'terms', id: original!.id })
  assert(first.includes('src="story-id://10"'))
  await story.update_story(target, storyDocument('改名期间目标'), 1)
  const [[afterRename]] = await connection.query<RowDataPacket[]>('SELECT source,source_revision,ast,ast_public FROM content_versions WHERE id=?', [sourceRow!.id])
  assert.deepEqual(afterRename, converted)
  assert.deepEqual((await evidence())[0], before)
  await story.delete_story(target, 1)
  await connection.query('ALTER TABLE content_entries AUTO_INCREMENT=38')
  const replacement = await story.create_story(1, storyDocument('同名目标'))
  assert.equal(replacement, 38)
  const base = { key: 'terms', base_id: original!.id, draft_id: null as string | null, revision: 0 }
  async function saveUnpublishable(source: string, restored_from?: string) {
    const saved = await save_policy_draft(actor, { ... base, source, restored_from })
    base.revision = saved.revision
    base.draft_id = saved.id
    assert.equal(await policy.policy_source_for_editing({ key: base.key, id: saved.id }), source)
    assert.deepEqual((await connection.execute('SELECT scheme FROM content_references WHERE version_id=?', [saved.id]))[0], [])
    await assert.rejects(policy.preview({ ... base, source, for_publication: true }), { statusCode: 400 })
  }
  const reopened = await policy.policy_source_for_editing({ key: 'terms', id: original!.id })
  assert.equal(reopened, first)
  await saveUnpublishable(`${reopened}\n<p>改了无关段落</p>`)
  await saveUnpublishable(reopened, original!.id)
  await saveUnpublishable(historicalSource)
  assert(! JSON.stringify((await policyReader.get_public('terms', 1)).nodes).includes('/story/38'))
  const rebound = reopened.replace(historicalChanges, '').replace('story-id://10', 'story-id://38')
  await saveUnpublishable(rebound, original!.id)
  const privacyLink = `legal-id://${privacy.entry_id}/1`
  const source = rebound.replace('story-id://38', privacyLink)
  const draft = await save_policy_draft(actor, { ... base, restored_from: original!.id, source })
  assert.equal(await policy.policy_source_for_editing({ key: 'terms', id: draft.id }), source)
  base.draft_id = draft.id
  base.revision = draft.revision
  await saveUnpublishable(source.replace(privacyLink, 'legal-id://0/1'))
  const continuing = await save_policy_draft(actor, { ... base, source: `${source}\n<p>再次编辑</p>` })
  assert(continuing.revision > base.revision)
  const continued = { ... base, revision: continuing.revision, draft_id: draft.id, source: `${source}\n<p>再次编辑</p>`, for_publication: true }
  const publicView = await policy.preview(continued)
  assert(JSON.stringify(publicView.nodes).includes('/legal/privacy/1'))
  await story.delete_story(replacement, 1)
  assert.equal((await policy.preview(continued)).publication_hash, publicView.publication_hash)
  base.revision = continuing.revision
  await saveUnpublishable(rebound)
  assert.deepEqual((await evidence())[0], before)
  console.log('STML stable identity: migration, ambiguity, publication evidence, deletion, reopening, historical restore, continued draft and explicit rebinding passed')
}
finally {
  await stop?.()
  await pool?.end()
  if (created)
    await connection.query('DROP DATABASE ??', [name])
  await connection.end()
}
