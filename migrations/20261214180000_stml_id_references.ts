import { lock_reference_version, next_reference_versions, plan_reference_version, scan_reference_cutover } from '../scripts/content/id-reference-cutover'
import { define_migration } from '../scripts/migration/contract'
import { replace_id_reference_index } from '../server/services/content/id-reference.repository'

export default define_migration({
  async plan(context) {
    const report = await scan_reference_cutover(context)
    return { summary: '将身份可核对的可编辑 STML 引用转换为纯 ID', counts: report.counts, blocked: report.counts.blocked > 0,
      issues: report.issues.slice(0, 100).map(issue => ({ scope: Number.isSafeInteger(Number(issue.entry)) ? Number(issue.entry) : 0,
        code: `${issue.code} entry=${issue.entry} version=${issue.version}${issue.offset === undefined ? '' : ` offset=${issue.offset}`}` })) }
  },
  async apply(context) {
    let after = typeof context.checkpoint.value === 'string' ? context.checkpoint.value : '0'
    for (;;) {
      await context.assert_active()
      context.signal.throwIfAborted()
      const rows = await next_reference_versions(context.db, after)
      if (! rows.length)
        return
      after = rows.at(- 1)!.id
      await context.transaction(async (db) => {
        for (const before of rows) {
          if (before.kind === 'legal' && before.version !== null)
            continue
          const row = await lock_reference_version(db, before.id)
          if (! row || row.source_revision !== before.source_revision || ! row.source_hash.equals(before.source_hash))
            throw new Error(`STML source changed during maintenance: ${before.id}`)
          const candidate = await plan_reference_version(db, row)
          if (candidate.historical || candidate.source === row.source)
            continue
          await db.execute(`UPDATE content_versions SET source=?,source_revision=?,source_hash=?,metadata=?,ast=?,ast_public=?,parser_version=?,
            analysis=JSON_SET(COALESCE(analysis,JSON_OBJECT()),'$.references',?,'$.complete',CAST(? AS JSON),'$.confidential',CAST(? AS JSON)),
            updated_at=updated_at WHERE id=?`, [candidate.source, candidate.revision, candidate.cache.source_hash, JSON.stringify(candidate.metadata),
            candidate.cache.ast, candidate.cache.ast_public, candidate.cache.parser_version, candidate.index.references.length,
            JSON.stringify(Boolean(candidate.cache.ast)), JSON.stringify(candidate.confidential), row.id])
          await replace_id_reference_index(db, row.id, candidate.index)
        }
        await context.checkpoint.save(after)
      })
    }
  },
  async verify(context) {
    return (await scan_reference_cutover(context, true)).counts.blocked === 0
  },
})
