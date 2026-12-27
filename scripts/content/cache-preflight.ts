import type { RowDataPacket } from 'mysql2/promise'
import type { MigrationDatabase } from '../migration/contract'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { load_frozen_tool } from '../migration/build'

/** Run before the maintenance cutover, after stopping writers. Reads the original archive table. */
export async function scan_legacy_story_caches(db: MigrationDatabase) {
  const [columns] = await db.query<RowDataPacket[]>('SHOW COLUMNS FROM content_stories WHERE Field=\'markdown\'')
  if (! columns.length)
    throw new Error('旧档案源码列已删除，容量预检只适用于首次切换前的旧库副本')
  const [{ migrateStorySource }, { classify_story_cache }] = await Promise.all([
    load_frozen_tool<typeof import('../migration/story-reference-cutover')>('20261214110000_story_reference_scheme.ts', 'migration/story-reference-cutover.ts'),
    load_frozen_tool<typeof import('./legacy-story-cache')>('20261214130000_content_engine_backfill.ts', 'content/legacy-story-cache.ts'),
  ])
  let cursor = '0'
  const counts = { total: 0, cacheable: 0, oversized: 0, invalid: 0 }
  for (;;) {
    const [rows] = await db.execute<RowDataPacket[]>(`SELECT CAST(id AS CHAR) id,CAST(body_revision AS CHAR) source_revision,markdown FROM content_stories
      WHERE id>? AND markdown IS NOT NULL ORDER BY id LIMIT 20`, [cursor])
    if (! rows.length)
      return counts
    for (const row of rows) {
      const source = migrateStorySource(row.markdown)
      // The old trigger advances body_revision once when the scheme migration changes the bytes.
      const revision = source === row.markdown ? row.source_revision : String(BigInt(row.source_revision) + 1n)
      counts.total ++
      counts[classify_story_cache(source, revision)] ++
    }
    cursor = rows.at(- 1)!.id
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { db } = await import('@server/lib/db')
  try {
    console.log(JSON.stringify(await scan_legacy_story_caches(db)))
  }
  finally {
    await db.end()
  }
}
