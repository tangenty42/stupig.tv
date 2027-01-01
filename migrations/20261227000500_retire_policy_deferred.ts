import type { RowDataPacket } from 'mysql2/promise'
import type { MigrationReadContext } from '../scripts/migration/contract'
import { define_migration } from '../scripts/migration/contract'

const decisions = '\'accepted\',\'declined\',\'acknowledged\',\'withdrawn\''
const current = `enum(${decisions})`
const legacy = `enum(${decisions},'deferred')`

async function inspect({ db }: MigrationReadContext) {
  const [[column]] = await db.execute<RowDataPacket[]>(`SELECT column_type AS definition FROM information_schema.columns
    WHERE table_schema=DATABASE() AND table_name='account_policy_decisions' AND column_name='decision'
      AND is_nullable='NO' AND column_default IS NULL`)
  const pending = column?.definition === legacy
  const unexpected = ! pending && column?.definition !== current
  let invalid = 0
  if (! unexpected) {
    // Also reject the empty ENUM value that a non-strict legacy writer could have stored.
    const [[row]] = await db.execute<RowDataPacket[]>(`SELECT COUNT(*) AS invalid FROM account_policy_decisions
      WHERE decision NOT IN (${decisions})`)
    invalid = Number(row!.invalid)
  }
  return {
    summary: '确认没有待定或异常决定后收窄协议决定枚举',
    counts: { pending: Number(pending), unexpected_schema: Number(unexpected), invalid_decisions: invalid },
    blocked: unexpected || invalid !== 0,
  }
}

export default define_migration({
  plan: inspect,
  async apply(context) {
    const report = await inspect(context)
    if (report.blocked)
      throw new Error('协议决定中仍有待定记录或表结构异常，已停止修改枚举')
    if (report.counts.pending) {
      await context.assert_active()
      await context.db.query(`ALTER TABLE account_policy_decisions MODIFY COLUMN decision ${current} NOT NULL`)
    }
  },
  async verify(context) {
    const report = await inspect(context)
    return ! report.blocked && ! report.counts.pending
  },
})
