import type { Connection, RowDataPacket } from 'mysql2/promise'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import mysql from 'mysql2/promise'
import { assessSnapshot, readArchiveRows } from './archive-snapshot.ts'
import { finalizeLegacyArchive } from './legacy-dry-run.ts'

async function readSnapshot(connection: Connection) {
  await connection.query('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ')
  await connection.query('SET SESSION TRANSACTION READ ONLY')
  await connection.query('START TRANSACTION WITH CONSISTENT SNAPSHOT')
  try {
    const [[identity]] = await connection.execute<(RowDataPacket & { database_name: string, read_at: string })[]>(
      'SELECT DATABASE() AS database_name, UTC_TIMESTAMP(6) AS read_at',
    )
    if (identity?.database_name !== 'stupig_tv')
      throw new Error('development_database_mismatch')
    return await readArchiveRows(connection, identity.read_at)
  }
  finally {
    await connection.rollback()
  }
}

async function main() {
  const { MYSQL_HOST, MYSQL_PORT, MYSQL_USER, MYSQL_PASSWORD, MYSQL_DATABASE } = process.env
  if (process.argv.slice(2).join(' ') !== '--env=dev' || ! MYSQL_HOST || ! ['127.0.0.1', 'localhost'].includes(MYSQL_HOST)
    || Number(MYSQL_PORT || 3306) !== 3306 || MYSQL_DATABASE !== 'stupig_tv') {
    throw new Error('development_target_mismatch')
  }
  const connection = await mysql.createConnection({
    host: MYSQL_HOST, port: 3306, database: MYSQL_DATABASE, user: MYSQL_USER, password: MYSQL_PASSWORD,
    timezone: 'Z', dateStrings: true, connectTimeout: 5000, multipleStatements: false, supportBigNumbers: true, bigNumberStrings: true,
  })
  let snapshot
  try {
    snapshot = await readSnapshot(connection)
  }
  finally {
    await connection.end()
  }
  const candidates = new Map<string, string>()
  const audit = assessSnapshot(snapshot, candidates)
  const documents = audit.documents.map((document) => {
    const candidate = candidates.get(`${document.kind}:${document.id}`)
    return { ... document, storyCards: candidate ? finalizeLegacyArchive(candidate).storyCards : 0 }
  })
  const report = { ... audit, documents }
  const directory = resolve('.dev/story-html-dry-run')
  await mkdir(directory, { recursive: true })
  const path = resolve(directory, `development-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
  await writeFile(path, `${JSON.stringify(report, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
  process.stdout.write(`${JSON.stringify({ report: path, readAtUtc: report.readAtUtc, inventory: report.inventory })}\n`)
}

main().catch((error: NodeJS.ErrnoException) => {
  console.error(JSON.stringify({ error: 'html_dry_run_failed', code: error.code ?? (error.message.startsWith('development_') ? error.message : 'runner_error') }))
  process.exitCode = 1
})
