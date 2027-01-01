import type { AuthUser } from '@server/types/auth'
import type { DraftCommand } from '@shared/types/content-draft'
import type { Connection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { db } from '@server/lib/db'
import { ensure_workspace_root } from '@server/services/content/attachments/workspace.repository'
import { acquire_draft, command_draft, create_draft, get_draft } from '@server/services/content/kinds/story/draft.service'
import { begin_namespace_change, finish_namespace_change, lock_title_namespace, with_namespace_change } from '@server/services/content/references/reference-history.service'

/** Observe real InnoDB waits instead of assuming a sleep establishes ordering. */
export async function waiting_on(blocker_id: number, count = 1) {
  const deadline = performance.now() + 5000
  while (performance.now() < deadline) {
    const [rows] = await db.execute<RowDataPacket[]>(`SELECT DISTINCT requester.PROCESSLIST_ID AS id
      FROM performance_schema.data_lock_waits w
      JOIN performance_schema.threads blocker ON blocker.THREAD_ID = w.BLOCKING_THREAD_ID
      JOIN performance_schema.threads requester ON requester.THREAD_ID = w.REQUESTING_THREAD_ID
      WHERE blocker.PROCESSLIST_ID = ?`, [blocker_id])
    if (rows.length >= count)
      return Number(rows[0]!.id)
    await delay(10)
  }
  throw new Error('Expected the concurrent operation to wait on its database lock')
}

/** Called only after cloud-drafts.ts switches the pool to its disposable QA DB. */
export async function verify_draft_concurrency(actor: AuthUser) {
  const draft = (await create_draft(actor, randomBytes(16).toString('hex'))).snapshot!
  const page_id = randomBytes(16).toString('hex')
  const token = randomBytes(32).toString('hex')
  const owned = (await acquire_draft(actor, { id: draft.id, expected_epoch: draft.lease_epoch, page_id, token })).snapshot!
  const lease = { page_id, token, epoch: owned.lease_epoch }
  let seq = 0
  const command = (rest: Partial<DraftCommand> = {}): DraftCommand => ({ id: draft.id, lease, kind: 'sync', seq: seq + 1, ... rest })
  const send = async (input: DraftCommand) => {
    const result = await command_draft(actor, input)
    assert(result.receipt?.ok, result.receipt?.message ?? 'Draft command failed')
    seq = input.seq
    return result.snapshot!
  }
  const initialText = `---\ntitle: Concurrency-${draft.id}\ntime: 2026/10/30\n---\n<p>initial publication</p>`
  const saved = await send(command({ source: initialText }))

  // Publication queues first, then the reader locates the still-unbound draft.
  // Once publication commits, the reader must retry with the new story binding.
  const title_blocker = await db.getConnection()
  const publishing = command({ kind: 'publish', expected_revision: saved.draft_revision })
  const pending: Promise<unknown>[] = []
  let story_id: number
  try {
    await title_blocker.beginTransaction()
    await lock_title_namespace(title_blocker, true)
    const publication = send(publishing)
    pending.push(publication)
    void publication.catch(() => {})
    await waiting_on(title_blocker.threadId)
    const read = get_draft(actor, { id: draft.id, lease })
    pending.push(read)
    void read.catch(() => {})
    await waiting_on(title_blocker.threadId, 2)
    await title_blocker.commit()
    const published = await publication
    story_id = published.story_id!
    assert(story_id)
    assert.equal((await read).snapshot!.story_id, story_id)
  }
  finally {
    await title_blocker.rollback()
    title_blocker.release()
    await Promise.allSettled(pending)
  }

  const folderId = await with_namespace_change(story_id, async (connection) => {
    const root_id = await ensure_workspace_root(connection, story_id)
    const [folder] = await connection.execute<ResultSetHeader>(`INSERT INTO content_attachments (entry_id, parent_id, name, name_key, file_name, is_folder, version, storage_provider)
      VALUES (?, ?, 'old', 'old', 'old', 1, '', 'aliyun')`, [story_id, root_id])
    return folder.insertId
  })
  const text = initialText.replace('<p>initial publication</p>', `<file-card src="att-id://${folderId}" />`)
  const rename = (connection: Connection, from: string, to: string) => connection.execute('UPDATE content_attachments SET file_name = ?, name = ?, name_key = ? WHERE entry_id = ? AND file_name = ?', [to, to, to, story_id, from])

  // A queued save must keep the attachment ID and observe the committed rename.
  const rename_blocker = await db.getConnection()
  const input = command({ source: `${text}\ninput before rename` })
  let saving: Promise<unknown> | undefined
  try {
    await rename_blocker.beginTransaction()
    const before = await begin_namespace_change(rename_blocker, story_id)
    await rename(rename_blocker, 'old', 'new')
    const result = send(input)
    saving = result
    void result.catch(() => {})
    await waiting_on(rename_blocker.threadId)
    await finish_namespace_change(rename_blocker, before)
    await rename_blocker.commit()
    const after = await result
    assert.equal(after.source, `${text}\ninput before rename`)
    assert.equal(after.namespace_revision, before.revision + 1)
  }
  finally {
    await rename_blocker.rollback()
    rename_blocker.release()
    await Promise.allSettled(saving ? [saving] : [])
  }

  // A queued rename must preserve both the published source and the draft just saved.
  const token_blocker = await db.getConnection()
  const next_input = command({ source: `${text}\ninput before second rename` })
  const overlapping: Promise<unknown>[] = []
  try {
    await token_blocker.beginTransaction()
    await token_blocker.execute('SELECT id FROM user_login_session_tokens WHERE id = ? FOR UPDATE', [actor.token_generation_id!])
    const result = send(next_input)
    overlapping.push(result)
    void result.catch(() => {})
    const saving_id = await waiting_on(token_blocker.threadId)
    const renamed = with_namespace_change(story_id, connection => rename(connection, 'new', 'latest'))
    overlapping.push(renamed)
    void renamed.catch(() => {})
    await waiting_on(saving_id)
    await token_blocker.commit()
    await result
    await renamed
    const current = (await get_draft(actor, { id: draft.id, lease })).snapshot!
    assert.equal(current.source, `${text}\ninput before second rename`)
    const [mains] = await db.execute<RowDataPacket[]>(`SELECT v.source, s.namespace_revision FROM content_stories s
      JOIN content_versions v ON v.entry_id=s.id AND v.version IS NOT NULL WHERE s.id = ?`, [story_id])
    assert.equal(mains[0]!.source, initialText)
    assert.equal(current.namespace_revision, Number(mains[0]!.namespace_revision))
  }
  finally {
    await token_blocker.rollback()
    token_blocker.release()
    await Promise.allSettled(overlapping)
  }

  const previous = (await get_draft(actor, { id: draft.id, lease })).snapshot!
  await with_namespace_change(story_id, async (connection) => {
    await connection.execute('DELETE FROM content_attachments WHERE id=?', [folderId])
  })
  const invalid = command({ source: `${text}\n<p>target removed</p>` })
  const saved_after_delete = await send(invalid)
  assert.equal(saved_after_delete.source, invalid.source)
  assert.equal(saved_after_delete.draft_revision, previous.draft_revision + 1)
  const [[indexed]] = await db.execute<RowDataPacket[]>('SELECT COUNT(*) AS n FROM content_references r JOIN content_versions v ON v.id=r.version_id WHERE v.entry_id=? AND v.draft_slot=1', [story_id])
  assert.equal(Number(indexed!.n), 0)
  const failure = await command_draft(actor, command({ kind: 'publish', expected_revision: saved_after_delete.draft_revision }))
  assert.equal(failure.receipt?.error, 'validation_failed')
  assert.equal(failure.snapshot?.source, invalid.source)
  seq = failure.receipt!.seq
  await send(command({ kind: 'delete' }))
  console.log('cloud-draft concurrency QA: publication binding retry, both rename/save orders and save after deletion with strict publication passed')
}
