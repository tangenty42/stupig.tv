import { beforeEach, expect, it, vi } from 'vitest'
import { transaction } from './transaction'

const connection = vi.hoisted(() => ({
  beginTransaction: vi.fn(), commit: vi.fn(), rollback: vi.fn(), release: vi.fn(), destroy: vi.fn(),
}))
vi.mock('./db', () => ({ db: { getConnection: async () => connection } }))

beforeEach(() => {
  vi.resetAllMocks()
})

it('routes on the same connection before opening the business snapshot', async () => {
  const before = vi.fn().mockResolvedValue(undefined)
  const write = vi.fn().mockResolvedValue('result')
  await expect(transaction(write, before)).resolves.toBe('result')
  expect(before).toHaveBeenCalledWith(connection)
  expect(write).toHaveBeenCalledWith(connection)
  expect(before).toHaveBeenCalledBefore(connection.beginTransaction)
  expect(connection.beginTransaction).toHaveBeenCalledBefore(write)
  expect(write).toHaveBeenCalledBefore(connection.commit)
  expect(connection.commit).toHaveBeenCalledBefore(connection.release)
  expect(connection.rollback).not.toHaveBeenCalled()
  expect(connection.destroy).not.toHaveBeenCalled()
})

it.each(['write', 'commit'] as const)('rolls back a failed %s and releases only a settled connection', async (phase) => {
  const write = vi.fn()
  const failure = new Error(phase)
  const target = phase === 'write' ? write : connection.commit
  target.mockRejectedValueOnce(failure)
  await expect(transaction(write)).rejects.toBe(failure)
  expect(connection.rollback).toHaveBeenCalledOnce()
  expect(connection.rollback).toHaveBeenCalledBefore(connection.release)
  expect(connection.destroy).not.toHaveBeenCalled()
})

it('discards the connection if rollback itself fails', async () => {
  connection.rollback.mockRejectedValueOnce(new Error('lost connection'))
  await expect(transaction(vi.fn().mockRejectedValue(new Error('write')))).rejects.toThrow('lost connection')
  expect(connection.destroy).toHaveBeenCalledOnce()
  expect(connection.release).not.toHaveBeenCalled()
})
