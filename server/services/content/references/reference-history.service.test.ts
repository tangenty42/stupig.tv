import { beforeEach, describe, expect, it, vi } from 'vitest'

interface AttachmentRow {
  id: number
  file_name: string
  is_folder: number
  object_key: string | null
  version: string
  is_private?: number
}

const state = vi.hoisted(() => ({
  story: { id: 1, namespace_revision: 0 },
  nodes: [{ id: 11, file_name: 'old.png', is_folder: 0, object_key: 'key', version: 'v1' }] as AttachmentRow[],
  references: [{ attachment_id: 11, context: 'cover' }],
  journals: [] as { scope_id: number, revision: number, changes: unknown }[],
  title_revision: 0,
  committed: 0,
  rolled_back: 0,
  released: 0,
  writes: [] as string[],
  updates: [] as [number, number][],
  locks: [] as string[],
}))

vi.mock('@server/lib/db', () => {
  const execute = vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('FOR UPDATE') || sql.includes('FOR SHARE'))
      state.locks.push(sql)
    if (! sql.startsWith('SELECT'))
      state.writes.push(sql)
    if (sql.startsWith('SELECT revision FROM content_title_namespace'))
      return [[{ revision: state.title_revision }]]
    if (sql.startsWith('UPDATE content_attachments SET is_private')) {
      state.updates.push([Number(params[0]), Number(params[1])])
      return [{ affectedRows: 1 }]
    }
    if (sql.startsWith('SELECT DISTINCT attachment_id,context FROM content_references')) {
      expect(params).toEqual([state.story.id])
      return [state.references]
    }
    if (sql.includes('FROM content_attachments'))
      return [structuredClone(state.nodes)]
    if (sql.startsWith('SELECT id,namespace_revision FROM content_stories'))
      return [[{ ... state.story }]]
    if (sql.startsWith('UPDATE content_stories SET namespace_revision')) {
      expect(params).toEqual([state.story.id])
      state.story.namespace_revision ++
      return [{ affectedRows: 1 }]
    }
    if (sql.startsWith('UPDATE content_title_namespace')) {
      state.title_revision ++
      return [{ affectedRows: 1 }]
    }
    if (sql.startsWith('INSERT INTO content_reference_journals')) {
      const changes = []
      for (let index = 0; index < params.length; index += 9) {
        if (params[index + 4] !== null || params[index + 5] !== null)
          changes.push({ node_id: params[index + 3], from: params[index + 4], to: params[index + 5], is_folder: Boolean(params[index + 8]) })
      }
      state.journals.push({ scope_id: Number(params[0]), revision: Number(params[1]), changes })
      return [{ affectedRows: 1 }]
    }
    throw new Error(`Unhandled fixture SQL: ${sql}`)
  })
  return { db: {
    execute,
    getConnection: async () => ({
      execute, beginTransaction: async () => {},
      commit: async () => { state.committed ++ },
      rollback: async () => { state.rolled_back ++ },
      release: () => { state.released ++ },
    }),
  } }
})

const { begin_namespace_change, finish_namespace_change, lock_title_namespace, record_title_change, with_namespace_change } = await import('./reference-history.service')
const { db } = await import('@server/lib/db')

const initial = structuredClone(state)
beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(state, structuredClone(initial))
})

describe('transactional reference history', () => {
  it('changes the title catalog and journals the rename without scanning dependent bodies', async () => {
    state.title_revision = 12
    const connection = await db.getConnection()
    const { revision } = await lock_title_namespace(connection, true)
    expect(revision).toBe(12)
    await record_title_change(connection, revision, { node_id: 2, from: 'story://旧标题', to: 'story://新标题' })
    expect(state.title_revision).toBe(13)
    expect(state.journals).toEqual([{ scope_id: 0, revision: 13, changes: [{ node_id: 2, from: 'story://旧标题', to: 'story://新标题', is_folder: false }] }])
    expect(vi.mocked(connection.execute).mock.calls.map(([sql]) => sql)).toEqual([
      expect.stringContaining('SELECT revision FROM content_title_namespace WHERE id = 1 FOR UPDATE'),
      expect.stringContaining('UPDATE content_title_namespace'), expect.stringContaining('INSERT INTO content_reference_journals'),
    ])
  })

  it('refreshes the workspace and story detail when a body-only attachment is renamed', async () => {
    state.references = [{ attachment_id: 11, context: 'file' }]
    const connection = await db.getConnection()
    const before = await begin_namespace_change(connection, 1)
    state.nodes[0]!.file_name = 'new.png'
    expect(await finish_namespace_change(connection, before)).toEqual({ attachments: true, story: true })
  })

  it('distinguishes namespace-only changes from saved references and list ordering changes', async () => {
    const connection = await db.getConnection()
    const before = await begin_namespace_change(connection, 1)
    expect(await finish_namespace_change(connection, before)).toEqual({})
    state.nodes.push({ id: 12, file_name: 'unused.txt', is_folder: 0, object_key: 'other', version: 'v1' })
    expect(await finish_namespace_change(connection, before)).toEqual({ attachments: true })
    const next = await begin_namespace_change(connection, 1)
    state.nodes[0]!.file_name = 'new.png'
    expect(await finish_namespace_change(connection, next)).toEqual({ attachments: true, story: true, stories: true })
  })

  it.each([
    { is_private: 1 }, { storage_bucket: 'private' }, { storage_provider: 'aliyun', oss_version_id: 'new-version' },
  ])('refreshes a changed cover without writing a new publication timestamp: %j', async (change) => {
    const connection = await db.getConnection()
    const before = await begin_namespace_change(connection, 1)
    Object.assign(state.nodes[0]!, change)
    expect(await finish_namespace_change(connection, before)).toEqual({ attachments: true, story: true, stories: true })
    expect(state.writes.some(sql => sql.includes('content_versions'))).toBe(false)
  })

  it('refreshes attachment versions even when a command leaves the path unchanged', async () => {
    const connection = await db.getConnection()
    const before = await begin_namespace_change(connection, 1)
    Object.assign(state.nodes[0]!, { node_revision: 2 })
    expect(await finish_namespace_change(connection, before)).toEqual({ attachments: true, story: true, stories: true })
  })

  it('refreshes a confidential cover when its 删减版 appears or disappears', async () => {
    state.nodes[0]!.file_name = 'old.png.good'
    Object.assign(state.nodes[0]!, { is_private: 1 })
    const connection = await db.getConnection()
    const before = await begin_namespace_change(connection, 1)
    state.nodes.push({ id: 12, file_name: 'old.png', is_folder: 0, object_key: 'public-copy', version: 'v2' })
    expect(await finish_namespace_change(connection, before)).toEqual({ attachments: true, story: true, stories: true })
    const added = await begin_namespace_change(connection, 1)
    state.nodes.pop()
    expect(await finish_namespace_change(connection, added)).toEqual({ attachments: true, story: true, stories: true })
    expect(state.writes.some(sql => sql.includes('content_versions'))).toBe(false)
  })

  it('makes a 删减版 inside a private folder public', async () => {
    state.nodes = [
      { id: 11, file_name: 'a.good', is_folder: 1, object_key: null, version: '', is_private: 1 },
      { id: 12, file_name: 'a.good/b.jpg', is_folder: 0, object_key: 'twin', version: 'v1', is_private: 1 },
      { id: 13, file_name: 'a.good/b.jpg.good', is_folder: 0, object_key: 'source', version: 'v1', is_private: 1 },
    ]
    const connection = await db.getConnection()
    await finish_namespace_change(connection, await begin_namespace_change(connection, 1))
    expect(state.writes.filter(sql => sql.startsWith('UPDATE content_attachments SET is_private'))).toHaveLength(1)
    expect(state.updates).toEqual([[0, 12]])
  })

  it('journals the attachment rename without changing source, cache or source revision', async () => {
    state.story.namespace_revision = 7
    await with_namespace_change(1, async () => {
      state.nodes[0]!.file_name = 'new.png'
    })
    expect(state.story.namespace_revision).toBe(8)
    expect(state.writes.some(sql => sql.includes('content_versions'))).toBe(false)
    expect(state.writes.filter(sql => sql.startsWith('UPDATE content_stories'))).toEqual([
      'UPDATE content_stories SET namespace_revision = namespace_revision + 1 WHERE id = ?',
    ])
    expect(state.journals).toEqual([{ scope_id: 1, revision: 8, changes: [{ node_id: 11, from: 'att://old.png', to: 'att://new.png', is_folder: false }] }])
    expect(state.committed).toBe(1)
    expect(state.locks[0]).toContain('FROM content_stories')
  })
  it('records an upload/byte replacement with an empty mapping and skips no-op revisions', async () => {
    await with_namespace_change(1, async () => {})
    expect(state.journals).toEqual([])
    expect(state.story.namespace_revision).toBe(0)
    await with_namespace_change(1, async () => {
      state.nodes[0]!.version = 'v2'
    })
    expect(state.story.namespace_revision).toBe(1)
    expect(state.writes.some(sql => sql.includes('content_versions'))).toBe(false)
    expect(state.journals).toEqual([{ scope_id: 1, revision: 1, changes: [] }])
  })
})
