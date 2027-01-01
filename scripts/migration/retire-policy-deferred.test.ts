import type { MigrationContext } from './contract'
import { expect, it, vi } from 'vitest'
import migration from '../../migrations/20261227000500_retire_policy_deferred'

const current = 'enum(\'accepted\',\'declined\',\'acknowledged\',\'withdrawn\')'
const legacy = 'enum(\'accepted\',\'declined\',\'acknowledged\',\'withdrawn\',\'deferred\')'

function fixture() {
  const state = { definition: legacy as string | undefined, invalid: 0 }
  const assert_active = vi.fn()
  const execute = vi.fn(async (sql: string) => {
    if (sql.includes('information_schema.columns'))
      return [state.definition ? [{ definition: state.definition }] : []]
    expect(sql).toContain('WHERE decision NOT IN (\'accepted\',\'declined\',\'acknowledged\',\'withdrawn\')')
    return [[{ invalid: state.invalid }]]
  })
  const query = vi.fn(async (sql: string) => {
    expect(sql).toBe(`ALTER TABLE account_policy_decisions MODIFY COLUMN decision ${current} NOT NULL`)
    state.definition = current
  })
  const context = { db: { execute, query }, assert_active } as unknown as MigrationContext
  return { context, state, query, assert_active }
}

it('narrows only the known enum and resumes after the DDL has committed', async () => {
  const { context, query, assert_active } = fixture()
  expect(migration.execution).toBe('maintenance')
  expect(await migration.plan(context)).toMatchObject({ blocked: false, counts: { pending: 1 } })
  expect(await migration.verify(context)).toBe(false)
  await migration.apply(context)
  expect(await migration.verify(context)).toBe(true)
  await migration.apply(context)
  expect(assert_active).toHaveBeenCalledOnce()
  expect(query).toHaveBeenCalledOnce()
})

it('rechecks for deferred or invalid records before applying, without rewriting answers', async () => {
  const { context, state, query } = fixture()
  expect((await migration.plan(context)).blocked).toBe(false)
  state.invalid = 1
  await expect(migration.apply(context)).rejects.toThrow('已停止修改枚举')
  expect(await migration.plan(context)).toMatchObject({ blocked: true, counts: { invalid_decisions: 1 } })
  expect(await migration.verify(context)).toBe(false)
  expect(query).not.toHaveBeenCalled()
})

it.each([undefined, 'enum(\'accepted\',\'custom\')'])('blocks missing or unexpected definition %s', async (definition) => {
  const { context, state, query } = fixture()
  state.definition = definition
  expect(await migration.plan(context)).toMatchObject({ blocked: true, counts: { unexpected_schema: 1 } })
  await expect(migration.apply(context)).rejects.toThrow('已停止修改枚举')
  expect(query).not.toHaveBeenCalled()
})
