import type { RowDataPacket } from 'mysql2/promise'
import type { MigrationReadContext } from '../scripts/migration/contract'
import { isDeepStrictEqual } from 'node:util'
import { parse_policy_stml, policy_stml_source, policy_text, render_policy } from '@shared/policies'
import { define_migration } from '../scripts/migration/contract'
import { policy_body_hash } from '../server/services/content/policy-body-evidence'

const required = {
  migration_runs: 'filename status finished_at',
  policies: 'id entry_id entry_kind kind sort_order',
  content_entries: 'id kind key created_at',
  content_versions: 'id entry_id version base_version_id restored_from revision source source_revision source_hash metadata analysis created_by updated_by published_by published_at effective_at cancelled_by cancelled_at',
  policy_version_settings: 'version_id entry_id policy_id version confirmation_epoch content_hash hash_version legacy_signing_material published_by publish_id publish_hash notified_at',
  account_policy_decisions: 'id user_id policy_id policy_version_id decision submission_id',
  account_policy_receipts: 'user_id submission_id payload_hash decision_id',
}
const legacy = 'id policy_id version confirmation_epoch base_version_id restored_from draft_revision draft_slot title summary source scope format_version body_tree content_hash updated_by published_by published_at effective_at cancelled_by cancelled_at notified_at publish_id publish_hash'.split(' ')
const prerequisites = [
  '20261214130000_content_engine_backfill.ts',
  '20261214140000_content_engine_constraints.ts',
  '20261214150000_content_engine_cutover.ts',
  '20261214170000_policy_body_evidence.ts',
]

// These helpers are bundled with the same frozen STML implementation as the
// backfill. Button labels were retired, so the original digest cannot be rebuilt.
function matches_source(row: RowDataPacket) {
  try {
    const text = policy_text.parse({
      title: row.title, summary: row.summary, scope: row.scope, source: row.old_source,
      change_summary: row.version === null ? row.metadata.change_summary : row.signing.change_summary,
    })
    if (policy_stml_source(text) !== row.source)
      return false
    if (row.version === null)
      return row.metadata.title === text.title && row.metadata.summary === text.summary && isDeepStrictEqual(row.metadata.scope, text.scope)
    if (! isDeepStrictEqual(row.signing, { format: 1, key: row.policy_key, kind: row.kind, ... text }))
      return false
    const parsed = parse_policy_stml(row.source, row.kind)
    return isDeepStrictEqual(JSON.parse(JSON.stringify(parsed.metadata)), row.metadata)
      && policy_body_hash(parsed.document) === row.evidence
      && isDeepStrictEqual(render_policy(text.source), row.body_tree)
  }
  catch {
    return false
  }
}

async function check_snapshots({ db, signal }: MigrationReadContext) {
  const counts = { publications: 0, drafts: 0, advanced_drafts: 0, invalid_publications: 0, invalid_drafts: 0 }
  let after = '0'
  for (;;) {
    signal.throwIfAborted()
    // A published row keeps its original ID forever. A draft can be edited or
    // deleted after the verified backfill, including deletion during publication.
    const [rows] = await db.execute<RowDataPacket[]>(`SELECT CAST(o.id AS CHAR) AS row_id,
      o.version,o.title,o.summary,o.scope,o.source AS old_source,o.body_tree,
      p.kind,p.legacy_policy_key AS policy_key,v.source,v.metadata,
      s.legacy_signing_material AS signing,v.analysis->>'$.policy_body_v1' AS evidence,
      (v.id IS NULL OR v.revision>o.draft_revision OR v.source_revision>1) AS advanced,
      (p.legacy_policy_key IS NOT NULL AND
        (v.id IS NULL OR (v.entry_id=p.entry_id AND v.source_hash=UNHEX(SHA2(CAST(v.source AS BINARY),256)))) AND
        IF(o.version IS NULL,
          o.published_at IS NULL AND o.published_by IS NULL AND o.effective_at IS NULL AND o.cancelled_at IS NULL AND o.cancelled_by IS NULL
          AND o.publish_id IS NULL AND o.publish_hash IS NULL AND o.content_hash IS NULL AND o.notified_at IS NULL
          AND (v.id IS NULL OR (v.version IS NULL AND v.revision>=o.draft_revision AND v.source_revision>=1
            AND (v.revision>o.draft_revision OR (v.base_version_id<=>o.base_version_id AND v.restored_from<=>o.restored_from AND v.updated_by=o.updated_by)))),
          v.version=o.version AND v.revision=o.draft_revision AND v.source_revision=1
          AND v.base_version_id<=>o.base_version_id AND v.restored_from<=>o.restored_from
          AND v.created_by=o.updated_by AND v.updated_by=o.updated_by AND v.published_by=o.published_by
          AND v.published_at=o.published_at AND v.effective_at=o.effective_at
          AND s.policy_id=o.policy_id AND s.entry_id=p.entry_id AND s.version=o.version
          AND s.confirmation_epoch<=>o.confirmation_epoch AND s.hash_version=o.format_version AND s.hash_version=1
          AND s.content_hash=o.content_hash AND s.published_by=o.published_by
          AND s.publish_id<=>o.publish_id AND s.publish_hash<=>o.publish_hash
          AND ((v.cancelled_at<=>o.cancelled_at AND v.cancelled_by<=>o.cancelled_by)
            OR (o.cancelled_at IS NULL AND o.cancelled_by IS NULL AND v.cancelled_by IS NOT NULL
              AND v.cancelled_at>=v.published_at AND v.cancelled_at<v.effective_at AND v.cancelled_at<=UTC_TIMESTAMP(6)))
          AND (s.notified_at<=>o.notified_at OR (o.notified_at IS NULL AND v.cancelled_at IS NULL
            AND s.notified_at>=v.effective_at AND s.notified_at<=UTC_TIMESTAMP(6)))
        )) AS matched
      FROM policy_versions o LEFT JOIN policies p ON p.id=o.policy_id
      LEFT JOIN content_versions v ON v.id=o.id LEFT JOIN policy_version_settings s ON s.version_id=v.id
      WHERE o.id>CAST(? AS UNSIGNED) ORDER BY o.id LIMIT 16`, [after])
    if (! rows.length)
      return counts
    for (const row of rows) {
      const draft = row.version === null
      const advanced = draft && Number(row.advanced) === 1
      counts[draft ? 'drafts' : 'publications'] ++
      if (advanced)
        counts.advanced_drafts ++
      if (Number(row.matched) !== 1 || (! advanced && ! matches_source(row)))
        counts[draft ? 'invalid_drafts' : 'invalid_publications'] ++
    }
    after = rows.at(- 1)!.row_id
  }
}

async function inspect(context: MigrationReadContext) {
  const { db } = context
  const tables = [... Object.keys(required), 'policy_versions']
  const [rows] = await db.execute<RowDataPacket[]>(`SELECT table_name AS tbl,column_name AS col
    FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name IN (${tables.map(() => '?').join(',')})`, tables)
  const fields = new Set(rows.map(row => `${row.tbl}.${row.col}`))
  const old_table = rows.filter(row => row.tbl === 'policy_versions').length
  const old_columns = ['legacy_policy_key', 'created_at'].filter(name => fields.has(`policies.${name}`)).length
  const counts = {
    old_table: Number(old_table > 0), old_columns,
    missing_dependencies: Object.entries(required).filter(([table, names]) => names.split(' ').some(name => ! fields.has(`${table}.${name}`))).length,
    unexpected_schema: Number(old_columns === 1 || (old_table > 0 && (old_columns !== 2 || old_table !== legacy.length
      || legacy.some(name => ! fields.has(`policy_versions.${name}`))))),
    missing_migrations: 0, invalid_entries: 0, invalid_decisions: 0, invalid_receipts: 0,
    publications: 0, drafts: 0, advanced_drafts: 0, invalid_publications: 0, invalid_drafts: 0,
  }
  if (! counts.missing_dependencies && ! counts.unexpected_schema) {
    // mysql2 passed legacy DATETIME(6) through a millisecond-resolution JS Date.
    // Entries created after cutover have no legacy key and independent insert times.
    const snapshot = old_columns
      ? `AND (p.legacy_policy_key IS NULL OR (
        CAST(p.legacy_policy_key AS BINARY)=CAST(e.\`key\` AS BINARY)
        AND (p.created_at=e.created_at OR e.created_at=TIMESTAMPADD(MICROSECOND,-MOD(MICROSECOND(p.created_at),1000),p.created_at))))`
      : ''
    const [[row]] = await db.execute<RowDataPacket[]>(`SELECT
      (SELECT COUNT(*) FROM migration_runs WHERE filename IN (?,?,?,?) AND status='completed' AND finished_at IS NOT NULL) AS completed,
      (SELECT COUNT(*) FROM information_schema.key_column_usage WHERE referenced_table_schema=DATABASE()
        AND referenced_table_name='policy_versions' AND NOT (table_schema=DATABASE() AND table_name='policy_versions')) AS external_links,
      (SELECT COUNT(DISTINCT table_name,referenced_table_name) FROM information_schema.key_column_usage
        WHERE table_schema=DATABASE() AND referenced_table_schema=DATABASE() AND (table_name,referenced_table_name) IN (
          ('policies','content_entries'),('policy_version_settings','policies'),('policy_version_settings','content_versions'),
          ('account_policy_decisions','policy_version_settings'),('account_policy_receipts','account_policy_decisions'))) AS current_links,
      (SELECT COUNT(*) FROM policies p WHERE NOT EXISTS (SELECT 1 FROM content_entries e
        WHERE e.id=p.entry_id AND e.kind='legal' AND p.entry_kind='legal' AND e.\`key\` IS NOT NULL ${snapshot})) AS invalid_entries,
      (SELECT COUNT(*) FROM account_policy_decisions d WHERE NOT EXISTS (
        SELECT 1 FROM policy_version_settings s JOIN content_versions v ON v.id=s.version_id AND v.version=s.version AND v.entry_id=s.entry_id
        JOIN policies p ON p.id=s.policy_id AND p.entry_id=s.entry_id
        WHERE s.version_id=d.policy_version_id AND s.policy_id=d.policy_id)) AS invalid_decisions,
      (SELECT COUNT(*) FROM account_policy_receipts r LEFT JOIN account_policy_decisions d ON d.id=r.decision_id AND d.user_id=r.user_id
        LEFT JOIN account_policy_decisions original ON original.user_id=r.user_id AND original.submission_id=r.submission_id
        WHERE d.id IS NULL OR (original.id IS NOT NULL AND original.id<>d.id)) AS invalid_receipts`, prerequisites)
    counts.missing_migrations = prerequisites.length - Number(row!.completed)
    counts.missing_dependencies += 5 - Number(row!.current_links)
    counts.unexpected_schema = Number(row!.external_links)
    counts.invalid_entries = Number(row!.invalid_entries)
    counts.invalid_decisions = Number(row!.invalid_decisions)
    counts.invalid_receipts = Number(row!.invalid_receipts)
    if (old_table && ! counts.missing_migrations)
      Object.assign(counts, await check_snapshots(context))
  }
  const blocked = counts.missing_dependencies !== 0 || counts.unexpected_schema !== 0 || counts.missing_migrations !== 0
    || counts.invalid_entries !== 0 || counts.invalid_decisions !== 0 || counts.invalid_receipts !== 0
    || counts.invalid_publications !== 0 || counts.invalid_drafts !== 0
  return { summary: '核对协议事项、历史版本、决定与回执并移除旧快照', counts, blocked }
}

export default define_migration({
  plan: inspect,
  async apply(context) {
    const { counts, blocked } = await inspect(context)
    if (blocked)
      throw new Error('协议历史、归属或回执核对未通过，已停止移除旧快照')
    if (counts.old_table) {
      await context.assert_active()
      await context.db.query('DROP TABLE policy_versions')
    }
    if (counts.old_columns) {
      await context.assert_active()
      await context.db.query('ALTER TABLE policies DROP COLUMN legacy_policy_key, DROP COLUMN created_at')
    }
  },
  async verify(context) {
    const { counts, blocked } = await inspect(context)
    return ! blocked && ! counts.old_table && ! counts.old_columns
  },
})
