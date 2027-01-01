import type { Pool } from 'mysql2/promise'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'

vi.mock('@config/loader', () => ({ runtime_config: () => ({ app: { backgroundRunner: { mode: 'app' } } }) }))
vi.mock('@server/lib/db', () => ({ db: {} }))
vi.mock('@server/services/content/background.service', () => ({ local_background_status: () => null }))
const { read_background_ledgers } = await import('./status.service')

it('aggregates domain ledgers and receipt compaction without exposing payloads or raw errors', async () => {
  const execute = vi.fn(async (sql: string) => {
    if (sql.includes('FROM content_preload_sites'))
      return [[{ total: '2', leased: '1', last_error_code: 'permission_denied', base_url: 'secret' }]]
    if (sql.includes('FROM storage_audit_findings'))
      return [[{ kind: 'orphan_candidate', total: '2' }]]
    if (sql.includes('FROM storage_audit_targets ORDER BY'))
      return [[{ destination_id: 'a'.repeat(64), phase: 'objects', references_checked: '20', objects_checked: '100', last_error_code: 'https://signed.secret/?auth_key=x' }]]
    return [[{ phase: 'queued', error_code: 'https://signed.secret/?auth_key=x', total: '3', pending: '2', due: '1', leased: '1', oldest_pending_at: new Date('2026-10-24T00:00:00Z'), payload: 'secret' }]]
  })
  const result = await read_background_ledgers({ execute } as unknown as Pool, { receipts: 60, images: 5, action_retention: 300, device_observations: 60, policies: 15 }, 300)
  expect(result.ledgers.map(group => group.id)).toEqual(['receipts', 'images', 'uploads', 'retirement', 'preload', 'sync', 'storage_audit', 'action_retention', 'device_observations', 'policies'])
  expect(result.ledgers.map(group => group.interval_seconds)).toEqual([60, 5, null, null, null, null, null, 300, 60, 15])
  expect(result.ledgers[0]!.groups[0]).toEqual({ phase: 'queued', error_code: null, total: 3, pending: 2, due: 1, leased: 1, oldest_pending_at: '2026-10-24T00:00:00.000Z' })
  expect(result.preload_targets).toEqual([{ total: 2, leased: 1, error_code: 'permission_denied' }])
  expect(result.storage_audit_findings).toEqual([{ kind: 'orphan_candidate', total: 2 }])
  expect(result.storage_audit[0]).toMatchObject({ phase: 'objects', references_checked: 20, objects_checked: 100, error_code: null })
  expect(JSON.stringify(result)).not.toContain('secret')
  expect(execute).toHaveBeenCalledTimes(13)
})

it('counts work with the same expiry, app, cooldown, dependency and policy epoch boundaries as the sweepers', async () => {
  using database = new DatabaseSync(':memory:')
  database.function('UTC_TIMESTAMP', _precision => 1000000)
  database.function('TIMESTAMPADD', (_unit, seconds, time) => Number(time) + Number(seconds) * 1000)
  database.exec(`
    CREATE TABLE action_logs(id, status, created_at, expires_at, cooldown_until);
    INSERT INTO action_logs VALUES (1,'pending',100000,500000,NULL), (2,'pending',900000,2000000,NULL),
      (3,'ok',100000,800000,2000000), (4,'ok',100000,800000,NULL), (5,'ok',100000,800000,NULL);
    CREATE TABLE action_log_subjects(action_log_id,expires_at);
    INSERT INTO action_log_subjects VALUES (1,500000),(4,800000);
    CREATE TABLE auth_challenge_redemptions(expires_at);
    CREATE TABLE action_search_subjects(expires_at);
    CREATE TABLE action_access_audit(expires_at);
    INSERT INTO action_access_audit VALUES (1000000),(1000001);
    CREATE TABLE device_observation_consents(app_id,expires_at,withdrawn_at,erased_at);
    INSERT INTO device_observation_consents VALUES ('a',1000000,400000,NULL),('a',2000000,800000,NULL),
      ('b',2000000,900000,NULL),('a',2000000,800000,900000),('a',2000000,NULL,NULL);
    CREATE TABLE content_entries(id,kind,key);
    INSERT INTO content_entries VALUES (7,'legal','story_visits');
    CREATE TABLE content_versions(id,entry_id,version,effective_at,cancelled_at);
    INSERT INTO content_versions VALUES (1,7,1,500000,NULL),(2,7,2,1000000,NULL),(3,7,3,2000000,NULL),(4,7,4,1000000,800000);
    CREATE TABLE policy_version_settings(version_id,notified_at,confirmation_epoch);
    INSERT INTO policy_version_settings VALUES (1,500001,1),(2,NULL,2),(3,NULL,3),(4,NULL,4);
    CREATE TABLE content_story_readers(visits_epoch,last_viewed_at);
    INSERT INTO content_story_readers VALUES (NULL,200000),(1,300000),(2,1000000);
  `)
  const execute = async (sql: string, values: string[] = []) => {
    if (! sql.includes('HAVING COUNT(*)'))
      return [[]]
    return [database.prepare(sql.replaceAll('TIMESTAMPADD(SECOND,', 'TIMESTAMPADD(\'SECOND\',')).all(... values)]
  }
  async function snapshot(app?: string) {
    const { ledgers } = await read_background_ledgers({ execute } as unknown as Pool, {}, 300, app)
    return Object.fromEntries(ledgers.map(({ id, groups }) => [id, groups.map(row => [row.phase, row.pending, row.due])]))
  }
  expect(await snapshot('a')).toMatchObject({
    action_retention: [['overdue', 1, 1], ['action_log_subjects', 2, 1], ['action_logs', 3, 1], ['action_access_audit', 1, 1]],
    policies: [['notify', 1, 1], ['visits', 2, 2]],
    device_observations: [['expired', 1, 1], ['erase', 1, 1]],
  })
  expect((await snapshot()).device_observations).toEqual([['expired', 1, 1]])
  database.exec('DELETE FROM device_observation_consents')
  expect((await snapshot('a')).device_observations).toEqual([])
})
