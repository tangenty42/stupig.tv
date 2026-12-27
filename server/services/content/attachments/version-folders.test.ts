import type { Connection } from 'mysql2/promise'
import type { UploadRow } from './uploads/upload-session.repository'
import { describe, expect, it, vi } from 'vitest'
import { redaction_rows } from '../../content-attachments.service'
import { publish_uploaded_attachment } from './uploads/upload-publication.service'
import { inspect_folders, version_path } from './version-folders'

vi.mock('@server/lib/db', () => ({ db: {} }))

it('pairs case-insensitively only within the same physical parent', () => {
  const original = { id: 1, parent_id: 7, file_name: '密件.good/A.good', is_folder: 0, is_private: 1, object_key: 'original' }
  const twin = { ... original, id: 2, file_name: '密件.good/a', is_private: 0, object_key: 'public' }
  expect(redaction_rows([original, { ... twin, parent_id: 8 }]).size).toBe(0)
  expect(redaction_rows([original, twin]).get(1)).toBe(twin)
})

it.each([undefined, - 1, - 3])('rejects late upload and image adoption targeting a frozen parent with current_id %s', async (current_id) => {
  const root = { id: 1, parent_id: 0, file_name: '', name_key: '', is_folder: 1, frozen_at_version: null }
  const rows = [root,
    { ... root, id: 2, parent_id: 1, name_key: 'docs', file_name: 'docs', frozen_at_version: 1 },
    { ... root, id: 3, parent_id: 1, name_key: '/-3' }]
  const execute = vi.fn(async (sql: string) => {
    if (sql.includes('FROM content_legal_workspaces') || sql.includes('JOIN content_legal_workspaces'))
      return [[{ namespace_revision: 2 }]]
    if (sql.includes('FROM content_versions'))
      return [[{ version: 1 }]]
    if (sql.includes('FROM content_attachments'))
      return [rows]
    if (sql.includes('FROM content_stories') || sql.includes('FROM content_object_retirements'))
      return [[]]
    throw new Error(sql)
  })
  const connection = { execute } as unknown as Connection
  const session = { scope_id: 7, result: { key: 'old' }, intent: { current_id, target_parent_id: 2, target_name: 'late.jpg' } } as unknown as UploadRow
  const image = { adopt: vi.fn(), key: 'old', etag: 'etag' }
  await expect(publish_uploaded_attachment(connection, session)).rejects.toMatchObject({ statusCode: 409 })
  await expect(publish_uploaded_attachment(connection, session, image)).rejects.toMatchObject({ statusCode: 409 })
  expect(image.adopt).not.toHaveBeenCalled()
  expect(execute.mock.calls.every(([sql]) => sql.startsWith('SELECT'))).toBe(true)
})

describe('legacy attachment inventory', () => {
  const root = { id: 1, parent_id: 0, file_name: '', is_folder: 1, frozen_at_version: 1 }
  const first = { ... root, id: 2, parent_id: 1, file_name: 'current' }
  const second = { ... first, id: 3, file_name: 'v1', frozen_at_version: null }
  it('ignores a stamped technical root and preserves real names and empty folders', () => {
    expect(inspect_folders(10, [])).toEqual([])
    expect(inspect_folders(10, [root])).toEqual([])
    expect(inspect_folders(10, [root, first, second])).toEqual([second])
    expect([first, second].map(version_path)).toEqual(['v1/current', 'current/v1'])
  })
  it.each([null, 2])('blocks cross-generation children at version %s', (frozen_at_version) => {
    const late = { ... first, id: 4, parent_id: 2, file_name: 'current/a', frozen_at_version }
    expect(() => inspect_folders(42, [root, first, late])).toThrow(/42.*4/)
  })
})
