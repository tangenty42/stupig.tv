import { db } from '@server/lib/db'
import { scan_reference_cutover } from './id-reference-cutover'

const connection = await db.getConnection()
try {
  await connection.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY')
  const report = await scan_reference_cutover({ db: connection, signal: new AbortController().signal }, process.argv.includes('--verify'))
  console.log(JSON.stringify(report, null, 2))
  process.exitCode = report.counts.blocked ? 1 : 0
}
finally {
  await connection.rollback()
  connection.release()
  await db.end()
}
