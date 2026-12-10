import type { Connection } from 'mysql2/promise'
import { beforeEach, expect, it, vi } from 'vitest'

const { require_adoptable_objects } = await import('./object-adoption.service')

const execute = vi.fn()
const connection = { execute } as unknown as Pick<Connection, 'execute'>
const lock = 'SELECT object_key FROM content_object_retirements WHERE object_key = ? FOR UPDATE'

beforeEach(() => {
  vi.clearAllMocks()
  execute.mockResolvedValue([[]])
})

it('locks every distinct object key once in a stable order', async () => {
  await require_adoptable_objects(connection, ['content/att/b', 'content/att/a', 'content/att/b'])
  expect(execute.mock.calls.map(([sql, args]) => [String(sql), args])).toEqual([
    [lock, ['content/att/a']],
    [lock, ['content/att/b']],
  ])
})

it('skips the keys an attachment never stored', async () => {
  await require_adoptable_objects(connection, [null, undefined, '', 'content/att/a'])
  expect(execute.mock.calls.map(([, args]) => args)).toEqual([['content/att/a']])
})

it('resolves when no key entered retirement', async () => {
  await expect(require_adoptable_objects(connection, ['content/att/a'])).resolves.toBeUndefined()
  expect(execute).toHaveBeenCalledOnce()
})

it('refuses to adopt an object that entered retirement', async () => {
  execute.mockResolvedValue([[{ object_key: 'content/att/a' }]])
  await expect(require_adoptable_objects(connection, ['content/att/a'])).rejects.toMatchObject({ statusCode: 409, message: '附件对象已进入退役流程，请重新上传' })
})

it('stops at the first retired key instead of checking the rest', async () => {
  execute.mockResolvedValueOnce([[{ object_key: 'content/att/a' }]])
  await expect(require_adoptable_objects(connection, ['content/att/a', 'content/att/b'])).rejects.toMatchObject({ statusCode: 409 })
  expect(execute).toHaveBeenCalledOnce()
})
