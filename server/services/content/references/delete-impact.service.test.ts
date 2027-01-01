import { beforeEach, expect, it, vi } from 'vitest'

const execute = vi.hoisted(() => vi.fn())
vi.mock('@server/lib/db', () => ({ db: { execute } }))
const { get_delete_impact } = await import('./delete-impact.service')

beforeEach(() => execute.mockReset().mockResolvedValue([[]]))

it('uses the original story ID and filters confidential references in SQL', async () => {
  execute.mockResolvedValueOnce([[{ kind: 'story', id: 10, title: 'Same name' }]])
    .mockResolvedValueOnce([[{ id: 2, title: 'Visible', context: 'link', source_from: 38, line: 7 }]])
  const impact = await get_delete_impact({ kind: 'story', id: 10 }, false)
  expect(impact.sources).toEqual([{ story_id: 2, title: 'Visible', references: [{ target: 'Same name', line: 7, context: 'link', effect: 'missing' }] }])
  expect(execute).toHaveBeenNthCalledWith(2, expect.stringMatching(/r.target_entry_id=\?.*AND r.confidential=0/su), [10, 10])
})

it('rejects stale or cross-scope attachment targets', async () => {
  execute.mockResolvedValueOnce([[{ kind: 'story', id: 1, title: 'Story' }]]).mockResolvedValueOnce([[]])
  await expect(get_delete_impact({ kind: 'attachment', id: 1, targets: [9] }, true)).rejects.toMatchObject({ statusCode: 409 })
})

it('reports indexed covers and parent-directory impacts by attachment ID', async () => {
  execute.mockResolvedValueOnce([[{ kind: 'story', id: 1, title: 'Story' }]])
    .mockResolvedValueOnce([[{ id: 9, file_name: 'docs', is_folder: 1 }, { id: 10, file_name: 'docs/cover.png', is_folder: 0 }]])
    .mockResolvedValueOnce([[{ id: 1, title: 'Story', attachment: '10', context: 'cover', line: 2 },
      { id: 1, title: 'Story', attachment: '9', context: 'directory', line: 8 }]])
    .mockResolvedValueOnce([[{ found: 1 }]])
  const impact = await get_delete_impact({ kind: 'attachment', id: 1, targets: [10] }, true)
  expect(impact.sources[0]?.references).toEqual([
    { target: 'docs/cover.png', line: 2, context: 'cover', effect: 'missing' },
    { target: 'docs', line: 8, context: 'directory', effect: 'contents' },
  ])
  expect(impact.cloud_draft_references).toBe(true)
  expect(execute.mock.calls[2]?.[1]).toEqual(['["9","10"]', 1])
})

it('reports the public redaction path without exposing the paired private filename', async () => {
  execute.mockResolvedValueOnce([[{ kind: 'story', id: 1, title: 'Story' }]])
    .mockResolvedValueOnce([[{ id: 9, file_name: 'docs.good/photo.png', is_folder: 0, is_private: 0, object_key: 'redaction' },
      { id: 10, file_name: 'Docs.good/Photo.png.good', is_folder: 0, is_private: 1, object_key: 'full' }]])
    .mockResolvedValueOnce([[{ id: 1, title: 'Story', attachment: '10', context: 'media', line: 5 }]])
  const impact = await get_delete_impact({ kind: 'attachment', id: 1, targets: [9] }, false)
  expect(impact.targets).toEqual([{ path: 'docs.good/photo.png', kind: 'file' }])
  expect(impact.sources[0]?.references).toEqual([{ target: 'docs.good/photo.png', line: 5, context: 'media', effect: 'missing' }])
})

it('checks the actual entry kind before reading any legal inventory', async () => {
  execute.mockResolvedValue([[{ kind: 'legal' }]])
  await expect(get_delete_impact({ kind: 'story', id: 7 }, true, true)).rejects.toMatchObject({ statusCode: 404 })
  await expect(get_delete_impact({ kind: 'attachment', id: 7, targets: [8] }, true, false)).rejects.toMatchObject({ statusCode: 404 })
  expect(execute).toHaveBeenCalledTimes(2)
})

it('does not let story permissions bypass frozen version protection', async () => {
  execute.mockResolvedValueOnce([[{ kind: 'legal' }]])
    .mockResolvedValueOnce([[{ id: 8, file_name: 'a', frozen_at_version: 1 }]])
  await expect(get_delete_impact({ kind: 'attachment', id: 7, targets: [8] }, true, true, false)).rejects.toMatchObject({ statusCode: 409 })
})
