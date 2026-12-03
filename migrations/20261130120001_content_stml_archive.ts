import type { ResultSetHeader } from 'mysql2/promise'
import type { ArchiveSnapshot } from '../prototypes/story-html/migration/archive-snapshot'
import type { MigrationCheckpoint, MigrationReport } from '../scripts/migration/contract'
import type { ContentMarkdownConfig } from '../server/shared/content-markdown'
import { createHash } from 'node:crypto'
import { readArchiveRows } from '../prototypes/story-html/migration/archive-snapshot'
import { assessStmlSnapshot } from '../prototypes/story-html/migration/stml-snapshot'
import { define_migration } from '../scripts/migration/contract'
import { parse_story_html, serialize_story_labels } from '../server/shared/content-story-html'

// The preceding version remains available for environments that started it.
const cutover_limits = {
  title_max_length: 60,
  label_max_bytes: 255,
  desc_max_bytes: 500,
  cover_max_bytes: 255,
  markdown_max_bytes: 1048576,
} satisfies ContentMarkdownConfig

function digest(snapshot: ArchiveSnapshot) {
  const hash = createHash('sha256')
  for (const row of snapshot.published) {
    hash.update(JSON.stringify(['published', row.id, row.title, row.cover, row.cover_label, row.label, row.revision, row.markdown]))
  }
  for (const row of snapshot.drafts) {
    hash.update(JSON.stringify(['draft', row.id, row.story_id, row.draft_revision, row.published_main_revision, row.unpublished_changes, row.lease_epoch, row.lease_active, row.markdown]))
  }
  for (const row of snapshot.attachments) {
    hash.update(JSON.stringify(['attachment', row.id, row.story_id, row.file_name, row.parent_id, row.is_folder, row.is_private]))
  }
  return hash.digest('hex')
}

function savedDigest(checkpoint: MigrationCheckpoint) {
  if (checkpoint && typeof checkpoint === 'object' && ! Array.isArray(checkpoint)
    && typeof checkpoint.destination === 'string' && /^[a-f\d]{64}$/u.test(checkpoint.destination)) {
    return checkpoint.destination
  }
  return null
}

function planCutover(snapshot: ArchiveSnapshot) {
  const candidates = new Map<string, string>()
  const audit = assessStmlSnapshot(snapshot, candidates, true)
  const counts: Record<string, number> = { published: snapshot.published.length, drafts: snapshot.drafts.length }
  let blocked = false
  function finding(code: string, blocking: boolean, count = 1) {
    if (! count)
      return
    counts[code] = (counts[code] ?? 0) + count
    blocked ||= blocking
  }
  for (const [code, findings] of Object.entries(audit.naming))
    finding(code, true, findings.length)
  for (const row of audit.documents) {
    for (const issue of row.findings)
      finding(issue.code, issue.severity === 'blocked', issue.count)
  }
  finding('legacy_image_caption_lists_repaired', false, audit.changes.imageCaptionLists)
  finding('archive_summary_cards_created', false, audit.changes.storyCards)
  finding('legacy_player_urls_rewritten', false, audit.changes.playerUrls)

  const currentRevisions = new Map(snapshot.published.map(row => [row.id, row.revision]))
  const published = snapshot.published.map((row) => {
    const source = candidates.get(`published:${row.id}`)
    if (source === undefined) {
      finding('published_candidate_missing', true)
      return row
    }
    const { meta } = parse_story_html(source, cutover_limits)
    if (! meta || JSON.stringify(meta.labels) !== JSON.stringify(row.label.split(/\s+/u).filter(Boolean))) {
      finding('published_metadata_mismatch', true)
      return row
    }
    return { ... row, markdown: source, label: serialize_story_labels(meta.labels), cover_label: '', revision: row.revision + 1 }
  })
  const drafts = snapshot.drafts.map((row) => {
    const source = candidates.get(`draft:${row.id}`)
    if (source === undefined) {
      finding('draft_candidate_missing', true)
      return row
    }
    if (Buffer.byteLength(source) > cutover_limits.markdown_max_bytes)
      finding('draft_html_too_large', true)
    const current = row.story_id === null ? undefined : currentRevisions.get(row.story_id)
    const published_main_revision = current !== undefined && current === row.published_main_revision ? current + 1 : row.published_main_revision
    return { ... row, markdown: source, draft_revision: String(BigInt(row.draft_revision) + 1n), published_main_revision,
      lease_epoch: String(BigInt(row.lease_epoch) + 1n), lease_active: 0 }
  })
  const report: MigrationReport = {
    summary: blocked ? 'STML 档案转换有阻断项' : 'STML 档案正文与草稿转换预检通过',
    blocked,
    counts,
  }
  return { report, destination: { ... snapshot, published, drafts } }
}

export default define_migration({
  async plan(ctx) {
    const snapshot = await readArchiveRows(ctx.db, '')
    if (ctx.checkpoint.value !== null) {
      const verified = digest(snapshot) === savedDigest(ctx.checkpoint.value)
      return { summary: verified ? '已提交的转换等待完成验证' : '已提交的转换与目标摘要不一致', blocked: ! verified }
    }
    return planCutover(snapshot).report
  },
  async apply(ctx) {
    // Commit sources, revisions, lease invalidation and the checkpoint together.
    await ctx.transaction(async (db) => {
      const snapshot = await readArchiveRows(db, '', true)
      if (ctx.checkpoint.value !== null) {
        if (digest(snapshot) !== savedDigest(ctx.checkpoint.value))
          throw Object.assign(new Error('Committed STML snapshot differs from checkpoint'), { code: 'html_checkpoint_mismatch' })
        return
      }
      const { report, destination } = planCutover(snapshot)
      if (report.blocked)
        throw Object.assign(new Error('Archive source changed after preflight'), { code: 'html_stale_preflight' })
      for (const row of destination.published) {
        const [result] = await db.execute<ResultSetHeader>(`UPDATE content_stories
          SET markdown = ?, label = ?, cover_label = '', revision = ?, updated_at = updated_at WHERE id = ?`, [row.markdown, row.label, row.revision, row.id])
        if (result.affectedRows !== 1)
          throw Object.assign(new Error('Published archive update did not affect one row'), { code: 'html_published_update_count' })
      }
      for (const row of destination.drafts) {
        const [result] = await db.execute<ResultSetHeader>(`UPDATE content_story_drafts
          SET markdown = ?, draft_revision = ?, published_main_revision = ?, lease_epoch = ?, lease_actor_id = NULL, lease_session_id = NULL,
            lease_page_id = NULL, lease_token_hash = NULL, lease_until = NULL, last_command_seq = 0, last_command_hash = NULL, last_command_result = NULL WHERE id = ?`,
        [row.markdown, row.draft_revision, row.published_main_revision, row.lease_epoch, row.id])
        if (result.affectedRows !== 1)
          throw Object.assign(new Error('Draft archive update did not affect one row'), { code: 'html_draft_update_count' })
      }
      const expected = digest(destination)
      if (digest(await readArchiveRows(db, '', true)) !== expected)
        throw Object.assign(new Error('Archive write readback did not match'), { code: 'html_readback_mismatch' })
      await ctx.checkpoint.save({ destination: expected })
    })
  },
  async verify(ctx) {
    return digest(await readArchiveRows(ctx.db, '')) === savedDigest(ctx.checkpoint.value)
  },
})
