import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { baseline_migration, baseline_sql_checksums } from './baseline'
import { build_migration_scripts } from './build'

/**
 * Applied migrations are frozen, byte for byte.
 *
 * `scripts/migration/local.ts` records a sha256 of each migration file it applies (or
 * baselines) and refuses to run when a recorded file no longer matches — the
 * mismatch means the schema a database actually has may differ from the chain
 * that claims to describe it. Nothing else catches this before production: CI
 * replays the chain on a fresh database, which records the *current* bytes, so
 * an edit to an applied file passes every check and then crash-loops the
 * container at startup. That is exactly how `20261008000000_init_schema.sql`
 * went down on 2026-10-09, from a comment-only edit.
 *
 * So the hashes below are pinned. A diff in this file means someone changed an
 * applied migration: undo the change rather than updating the pin. (The one
 * legitimate reason to touch a recorded row is a line-ending artifact — see
 * `.github/instructions/migrations.instructions.md` — and that does not change
 * the file's content, so it does not change this list.)
 *
 * Adding a migration: add its sha256 in the same commit. The hash is computed
 * over the LF form of the file, which is what `.gitattributes`
 * (`* text=auto eol=lf`) puts in the blob and therefore what the Linux
 * container reads. Line endings are normalised here on purpose: a Windows
 * working tree can hold a *stale* CRLF copy from before `.gitattributes`
 * existed, and that copy's hash is not what any deployment sees.
 */
const frozen_migrations: Record<string, string> = {
  ... baseline_sql_checksums,
  '20261211102900_create_content_story_visits.sql': 'eb6e05206403623926393d3144066358f16c76f708a766942d1c506aaacfdd29',
  '20261211133000_count_signed_in_story_visits.sql': 'd860ffe33c277ec6c54bf8e099bee0b22dc4045d64978a470e337ee38e258cbd',
  [baseline_migration]: 'c21db973446a8d339a6c15620b34c88c6cdc0b6effc2b4751e9a13696dd73e40',
}

const migrations_dir = resolve(import.meta.dirname, '../../migrations')
// Pin the bundled dependency closure, not just the entry file. Add each TS artifact digest here.
const frozen_scripts: Record<string, string> = {
  '20261204152700_retire_legacy_redaction.ts': 'b2230531b532c6715a60f5faea7773d9506df877b49786e9e147b573a7bc81a3',
  '20261205054400_retire_webp_migration_details.ts': 'e733c971bde4aaaac6829f718bffa85ef0b905eebff166c80e404cc037a697d1',
  '20261211055749_drop_cover_label.ts': 'b7896a6d118bd9576866d7e6a9178c0f8b014058ab5d34865fde69ee39d246be',
}

function canonical_sha256(filename: string) {
  const content = readFileSync(resolve(migrations_dir, filename), 'utf-8').replaceAll('\r\n', '\n')
  return createHash('sha256').update(content).digest('hex')
}

describe('frozen migrations', () => {
  it('脚本及其依赖产物未改动，新增脚本也必须显式冻结', async () => {
    const manifest = await build_migration_scripts(migrations_dir, resolve(import.meta.dirname, '../../.nuxt/frozen-migration-scripts'))
    const scripts = (JSON.parse(readFileSync(manifest, 'utf8')) as { scripts: { filename: string, checksum: string }[] }).scripts
    expect(Object.fromEntries(scripts.map(item => [item.filename, item.checksum]))).toEqual(frozen_scripts)
  })
  it('已应用的迁移字节未变（改动会让容器启动失败）', () => {
    const changed = Object.entries(frozen_migrations)
      .filter(([filename, checksum]) => canonical_sha256(filename) !== checksum)
      .map(([filename, checksum]) => `${filename}：记录 ${checksum}，实际 ${canonical_sha256(filename)}`)

    expect(changed).toEqual([])
  })

  // 未列入清单的文件等于没被守住，所以新增迁移必须同时补上 hash，而不是只加文件。
  it('migrations/ 里每个迁移都在冻结清单中', () => {
    const files = readdirSync(migrations_dir).filter(name => name.endsWith('.sql')).sort()

    expect(files).toEqual(Object.keys(frozen_migrations).sort())
  })
})
