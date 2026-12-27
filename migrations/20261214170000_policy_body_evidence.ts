import type { RowDataPacket } from 'mysql2/promise'
import type { MigrationReadContext } from '../scripts/migration/contract'
import { parse_policy_stml } from '@shared/policies'
import { define_migration } from '../scripts/migration/contract'
import { policy_body_hash } from '../server/services/content/policy-body-evidence'
import { read_stml_version, stml_source_hash } from '../server/services/content/stml-version'

async function* batches(context: MigrationReadContext, after = '0') {
  while (! context.signal.aborted) {
    const [rows] = await context.db.execute<RowDataPacket[]>(`SELECT CAST(v.id AS CHAR) id,p.kind,v.source,v.source_hash,v.ast,v.ast_public,v.metadata,
      v.parser_version,CAST(v.source_revision AS CHAR) revision FROM content_versions v
      JOIN policy_version_settings s ON s.version_id=v.id JOIN policies p ON p.id=s.policy_id
      WHERE v.id>? AND v.analysis->>'$.policy_body_v1' IS NULL ORDER BY v.id LIMIT 20`, [after])
    if (! rows.length)
      return
    yield rows
    after = rows.at(- 1)!.id
  }
  context.signal.throwIfAborted()
}

function verify_body(row: RowDataPacket) {
  try {
    if (! row.metadata || ! stml_source_hash(row.source).equals(row.source_hash))
      return null
    const parsed = parse_policy_stml(row.source, row.kind)
    const hash = policy_body_hash(parsed.document)
    const complete = read_stml_version(row.ast, 'full', row.revision, row.parser_version, row.metadata)
    const public_body = read_stml_version(row.ast_public, 'public', row.revision, row.parser_version, row.metadata)
    if ((! complete && ! public_body) || [complete, public_body].some(body => body && policy_body_hash(body.document) !== hash))
      return null
    return hash
  }
  catch {
    return null
  }
}

export default define_migration({
  async plan(context) {
    let verified = 0
    let incompatible = 0
    for await (const rows of batches(context)) {
      for (const row of rows) {
        if (verify_body(row))
          verified ++
        else
          incompatible ++
      }
    }
    return { summary: '对照现有协议正文树，保存独立于缓存的正文证据', counts: { verified, incompatible }, blocked: incompatible > 0 }
  },
  async apply(context) {
    const after = typeof context.checkpoint.value === 'string' ? context.checkpoint.value : '0'
    for await (const rows of batches(context, after)) {
      await context.assert_active()
      await context.transaction(async (db) => {
        for (const row of rows) {
          const hash = verify_body(row)
          if (! hash)
            throw new Error('Published policy body is not equivalent')
          await db.execute(`UPDATE content_versions SET analysis=JSON_SET(COALESCE(analysis,JSON_OBJECT()),'$.policy_body_v1',?) WHERE id=?`,
            [hash, row.id])
        }
        await context.checkpoint.save(rows.at(- 1)!.id)
      })
    }
  },
  async verify({ db }) {
    const [[row]] = await db.execute<RowDataPacket[]>(`SELECT COUNT(*) AS missing FROM content_versions v
      JOIN policy_version_settings s ON s.version_id=v.id WHERE COALESCE(v.analysis->>'$.policy_body_v1','') NOT REGEXP '^[0-9a-f]{64}$'`)
    return Number(row?.missing) === 0
  },
})
