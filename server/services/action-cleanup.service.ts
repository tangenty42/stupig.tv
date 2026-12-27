import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import { runtime_config } from '@config/loader'
import { db } from '@server/lib/db'
import { log_info, log_warn } from '@server/lib/log'
import { action_deletions, expired, overdue_actions } from './background/maintenance-queries'

// The scheduled sweep avoids counting the backlog. Explicit previews also report blocked rows.
export async function preview_deletions(signal: AbortSignal) {
  const report = []
  for (const [table, eligible] of action_deletions) {
    if (signal.aborted)
      break
    const [[row]] = await db.query<RowDataPacket[]>(`SELECT COUNT(*) AS total,COUNT(IF(${eligible},1,NULL)) AS ready,
      TIMESTAMPDIFF(SECOND,MIN(expires_at),UTC_TIMESTAMP(3)) AS delay_seconds FROM ${table} WHERE ${expired}`)
    const total = Number(row!.total)
    const ready = Number(row!.ready)
    const fields = { table, total, ready, blocked: total - ready, delay_seconds: Number(row!.delay_seconds) }
    report.push(fields)
    log_info('Action retention', { mode: 'preview', ... fields })
  }
  return report
}

// Resume at the next table if one slow statement exhausts the time budget.
let resume = 0
export async function sweep_actions(signal: AbortSignal) {
  const { mode, scanLimit, pendingSeconds, maxSweepMs, maxBatches, backlogIntervalSeconds } = runtime_config().app.actionRetention
  const pending = overdue_actions(pendingSeconds)
  if (signal.aborted)
    return
  if (mode === 'preview') {
    const [[row]] = await db.query<RowDataPacket[]>(`SELECT COUNT(*) AS overdue FROM action_logs WHERE ${pending}`)
    log_info('Action retention', { mode, table: 'action_logs', overdue: Number(row!.overdue) })
    await preview_deletions(signal)
    return
  }
  const tasks = [
    { table: 'action_logs', basis: 'created_at', where: pending, order: 'created_at,id',
      statement: 'UPDATE action_logs SET status=\'unknown\',result_code=\'interrupted\',completed_at=UTC_TIMESTAMP(3)' },
    ... action_deletions.map(([table, eligible, order]) => ({
      table, basis: 'expires_at', where: `${expired} AND ${eligible}`, order, statement: `DELETE FROM ${table}`,
    })),
  ]
  const deadline = performance.now() + maxSweepMs
  const queue = tasks.map((_, i) => (resume + i) % tasks.length)
  const processed = tasks.map(() => 0)
  // One bounded statement per turn. Recheck eligibility under the row lock.
  for (let i = 0; queue.length && i < maxBatches && performance.now() < deadline; i ++) {
    if (signal.aborted)
      return
    const index = queue.shift()!
    resume = (index + 1) % tasks.length
    const { statement, where, order } = tasks[index]!
    const [result] = await db.query<ResultSetHeader>(`${statement} WHERE ${where} ORDER BY ${order} LIMIT ${scanLimit}`)
    processed[index]! += result.affectedRows
    if (result.affectedRows === scanLimit)
      queue.push(index)
    // A second pass over children may unlock parents missed in the first pass.
    const dependent = index === 0 ? 1 : index === 1 ? 2 : undefined
    if (dependent !== undefined && result.affectedRows && ! queue.includes(dependent))
      queue.push(dependent)
  }
  if (! queue.length)
    resume = 0
  // Measure remaining lag only after the work. One indexed lookup per task
  // in a single statement keeps a slow sample from starving later tables.
  const delays = new Map<number, number>()
  if (! signal.aborted && performance.now() < deadline) {
    const samples = tasks.map(({ table, basis }, index) => `SELECT ${index} AS task_index,
      (SELECT TIMESTAMPDIFF(SECOND,${basis},UTC_TIMESTAMP(3)) FROM ${table}
        WHERE ${index === 0 ? pending : expired} ORDER BY ${basis} LIMIT 1) AS delay_seconds`)
    try {
      const [rows] = await db.query<RowDataPacket[]>(samples.join(' UNION ALL '))
      for (const row of rows)
        delays.set(Number(row.task_index), Number(row.delay_seconds ?? 0))
    }
    catch {
      // Preserve the retry hint even if the diagnostic query fails.
      log_warn('Action retention delay unavailable', { mode })
    }
  }
  for (const [index, { table, basis }] of tasks.entries()) {
    if (signal.aborted)
      return
    const backlog = queue.includes(index)
    if (! processed[index] && ! backlog && ! delays.get(index))
      continue
    const log = backlog || index === 0 ? log_warn : log_info
    log('Action retention', { mode, table, basis, processed: processed[index], delay_seconds: delays.get(index), backlog })
  }
  if (queue.length)
    return { retryAfterSeconds: backlogIntervalSeconds }
}
