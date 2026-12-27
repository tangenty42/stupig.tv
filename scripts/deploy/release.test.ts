import type { DeploymentPreflight } from '../migration/deployment'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { baseline_migration } from '../migration/baseline'
import { run_migrations } from '../migration/runner'
import { decision_environment, release_cli, release_plan, safe_rollback } from './release'

vi.mock('../migration/runner', () => ({ run_migrations: vi.fn() }))

const hash = 'a'.repeat(64)
const migrations: DeploymentPreflight = {
  version: 1, fingerprint: hash,
  database: { host: 'mysql', port: 3306, name: 'stupig', server_uuid: '11111111-1111-1111-1111-111111111111' },
  catalog: [{ filename: '20261031010000_next.sql', checksum: hash }],
  ledger: [],
  pending: [{ filename: '20261031010000_next.sql', checksum: hash, status: 'pending', phase: 'apply', execution: 'automatic' }],
  requires_maintenance: false, sql_recovery_required: [],
}
const identity = {
  commit: 'a'.repeat(40), app: `registry.example/app@sha256:${hash}`, mqtt: `registry.example/app@sha256:${hash}`,
  environment_sha256: hash, compose_sha256: hash, previous_protocol: 'cloud-v1' as const, previous_release_sha256: hash,
}

describe('release approval and rollback', () => {
  it('binds approval to the immutable images, environment, old release and ledger', () => {
    const plan = release_plan(migrations, identity)
    expect(release_plan(structuredClone(migrations), { ... identity }).id).toBe(plan.id)
    for (const key of ['commit', 'app', 'mqtt', 'environment_sha256', 'compose_sha256', 'previous_release_sha256'] as const) {
      const value = key === 'app' || key === 'mqtt' ? identity[key].replace(hash, 'b'.repeat(64)) : identity[key].replaceAll('a', 'b')
      expect(release_plan(migrations, { ... identity, [key]: value }).id).not.toBe(plan.id)
    }
    expect(release_plan({ ... migrations, ledger: [{ filename: 'old.sql', checksum: hash, status: 'completed', phase: 'verify', attempts: 1, finished: true }] }, identity).id).not.toBe(plan.id)
    expect(release_plan(migrations, { ... identity, previous_protocol: 'legacy' }).requires_maintenance).toBe(true)
    expect(release_plan({ ... migrations, requires_maintenance: true }, identity).requires_maintenance).toBe(true)
  })

  it('does not emit executable shell syntax from database identifiers', () => {
    const plan = release_plan(migrations, identity)
    expect(decision_environment(plan).trimEnd().split('\n')).toEqual([
      `PLAN_ID=${plan.id}`, 'MAINTENANCE_REQUIRED=0', 'SQL_RECOVERY_REQUIRED=0',
      'DB_HOST=mysql', 'DB_NAME=stupig', `DB_UUID=${migrations.database.server_uuid}`,
      'TEMPORARY_TRIGGER_CREATION_MIGRATION=',
    ])
    expect(() => decision_environment({ ... plan, migrations: { ... migrations, database: { ... migrations.database, name: 'db; env' } } })).toThrow(/safely/)
    expect(() => release_plan(migrations, { ... identity, app: 'registry/app:latest' })).toThrow(/immutable/)
  })

  it('requests temporary trigger creation only when initializing the baseline', () => {
    const baseline = { ... migrations.pending[0]!, filename: baseline_migration, execution: 'maintenance' as const }
    const initialize = { ... migrations, pending: [{ ... baseline, action: 'initialize' as const }] }
    expect(decision_environment(release_plan(initialize, identity))).toContain(`TEMPORARY_TRIGGER_CREATION_MIGRATION=${baseline_migration}\n`)

    const record = { ... migrations, pending: [{ ... baseline, action: 'record' as const }] }
    expect(decision_environment(release_plan(record, identity))).toContain('TEMPORARY_TRIGGER_CREATION_MIGRATION=\n')
    expect(decision_environment(release_plan(migrations, identity))).toContain('TEMPORARY_TRIGGER_CREATION_MIGRATION=\n')
  })

  it.each(['verify', 'receipt'])('checks the approved database and full catalog again at %s', async (command) => {
    const directory = mkdtempSync(join(tmpdir(), 'stupig-release-'))
    onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
    const plan = release_plan(migrations, identity)
    writeFileSync(join(directory, 'plan.json'), JSON.stringify(plan))
    const receipt = join(directory, 'result.json')
    const finished = { ... migrations, pending: [], ledger: migrations.catalog.map(file => ({
      ... file, status: 'completed' as const, phase: 'apply' as const, attempts: 1, finished: true,
    })) }
    const run = (preflight: typeof finished) => {
      vi.mocked(run_migrations).mockResolvedValueOnce({ applied: [], pending: [], preflight })
      return release_cli([command, 'maintenance', 'qa-1'], directory)
    }
    for (const mismatch of [
      { ... finished, database: { ... finished.database, server_uuid: '22222222-2222-2222-2222-222222222222' } },
      { ... finished, catalog: [{ ... finished.catalog[0]!, checksum: 'b'.repeat(64) }] },
    ]) {
      await expect(run(mismatch)).rejects.toThrow(/database or migration catalog/i)
      expect(existsSync(receipt)).toBe(false)
    }
    await expect(run({ ... finished, ledger: [{ ... finished.ledger[0]!, finished: false }] })).rejects.toThrow(/incomplete/)
    expect(existsSync(receipt)).toBe(false)
    await run(finished)
    if (command === 'receipt')
      expect(JSON.parse(readFileSync(receipt, 'utf8'))).toMatchObject({ plan_id: plan.id, status: 'application_ready' })
    else
      expect(existsSync(receipt)).toBe(false)
  })

  it('permits rollback only across completed reviewed online steps', () => {
    const row = { filename: migrations.pending[0]!.filename, checksum: hash, status: 'completed', phase: 'apply', attempts: 1, finished: true }
    const after = { ... migrations, ledger: [row], pending: [] }
    expect(safe_rollback(migrations, after)).toBe(true)
    expect(safe_rollback({ ... migrations, pending: [{ ... migrations.pending[0]!, execution: 'maintenance' }] }, after)).toBe(false)
    expect(safe_rollback({ ... migrations, pending: [{ ... migrations.pending[0]!, action: 'record' }] }, after)).toBe(false)
    expect(safe_rollback(migrations, { ... after, ledger: [{ ... row, status: 'failed', finished: false }] })).toBe(false)
    expect(safe_rollback(migrations, { ... after, ledger: [{ ... row, filename: 'unexpected.sql' }] })).toBe(false)
    expect(safe_rollback(after, { ... after, ledger: [] })).toBe(false)
    expect(safe_rollback(after, { ... after, database: { ... after.database, server_uuid: '22222222-2222-2222-2222-222222222222' } })).toBe(false)
  })
})
