import type { ArchiveSnapshot } from '../../prototypes/story-html/migration/archive-snapshot'
import type { MigrationCheckpoint, MigrationContext, MigrationDatabase } from './contract'
import { describe, expect, it } from 'vitest'
import migration from '../../migrations/20261130120000_content_html_archive'
import stmlMigration from '../../migrations/20261130120001_content_stml_archive'

const legacy = '---\ntitle: 样例\nlabel: 运动 #置顶\n---\n\n普通 **文字**\n'

function fixture(source = legacy) {
  let snapshot = {
    readAt: '',
    published: [{ id: '7', title: '样例', cover: '', markdown: source, label: '运动 #置顶', cover_label: '旧封面', revision: 2 }],
    drafts: [
      { id: 'linked', story_id: '7', markdown: source, unpublished_changes: 0, draft_revision: '4', published_main_revision: 2, lease_epoch: '6', lease_active: 1 },
      { id: 'blank', story_id: null, markdown: '---\ntitle: \n---\n', unpublished_changes: 1, draft_revision: '1', published_main_revision: null, lease_epoch: '0', lease_active: 0 },
    ],
    attachments: [],
  } as ArchiveSnapshot
  let checkpoint: MigrationCheckpoint = null
  let fault: string | undefined
  const calls: string[] = []
  const db = {
    async execute(sql: string, args: unknown[] = []) {
      calls.push(sql)
      if (sql.startsWith('SELECT')) {
        if (sql.includes(' FROM content_stories '))
          return [structuredClone(snapshot.published)]
        if (sql.includes(' FROM content_story_drafts '))
          return [structuredClone(snapshot.drafts)]
        if (sql.includes(' FROM content_story_attachments '))
          return [structuredClone(snapshot.attachments)]
      }
      if (fault && sql.startsWith(fault))
        throw new Error('simulated failure')
      if (sql.startsWith('UPDATE content_stories')) {
        const [markdown, label, revision, id] = args
        const row = snapshot.published.find(row => row.id === id)!
        Object.assign(row, { markdown, label, revision, cover_label: '' })
        return [{ affectedRows: 1 }]
      }
      if (sql.startsWith('UPDATE content_story_drafts')) {
        const [markdown, draft_revision, published_main_revision, lease_epoch, id] = args
        const row = snapshot.drafts.find(row => row.id === id)!
        Object.assign(row, { markdown, draft_revision, published_main_revision, lease_epoch, lease_active: 0 })
        return [{ affectedRows: 1 }]
      }
      throw new Error('unexpected SQL')
    },
  } as unknown as MigrationDatabase
  const ctx = {
    db,
    checkpoint: {
      get value() { return checkpoint },
      async save(value: MigrationCheckpoint) { checkpoint = value },
    },
    async transaction<T>(work: (db: MigrationDatabase) => Promise<T>) {
      const before = structuredClone(snapshot)
      const saved = structuredClone(checkpoint)
      try {
        return await work(db)
      }
      catch (error) {
        snapshot = before
        checkpoint = saved
        throw error
      }
    },
  } as MigrationContext
  return {
    ctx,
    calls,
    get snapshot() { return snapshot },
    fail(prefix: string) { fault = prefix },
  }
}

describe('hTML archive maintenance migration', () => {
  it('migrates published and draft content atomically and verifies its resume receipt', async () => {
    const env = fixture()
    const { ctx, calls } = env
    const plan = await migration.plan(ctx)
    expect(plan).toMatchObject({ blocked: false, counts: { published: 1, drafts: 2, draft_empty_template: 1 } })
    expect(calls.every(sql => sql.startsWith('SELECT') && ! sql.includes('FOR UPDATE'))).toBe(true)

    await migration.apply(ctx)
    expect(env.snapshot.published[0]).toMatchObject({ label: '运动\t#置顶', cover_label: '', revision: 3 })
    expect(env.snapshot.published[0]?.markdown).toContain('  - /置顶')
    expect(env.snapshot.published[0]?.markdown).toContain('<p>普通 <strong>文字</strong></p>')
    expect(env.snapshot.drafts[0]).toMatchObject({ draft_revision: '5', published_main_revision: 3, unpublished_changes: 0, lease_epoch: '7', lease_active: 0 })
    expect(env.snapshot.drafts[1]?.markdown).toBe('---\ntitle: ""\n---\n')
    expect(await migration.verify(ctx)).toBe(true)
    const beforeResume = calls.filter(sql => sql.startsWith('UPDATE')).length
    await migration.apply(ctx)
    expect(calls.filter(sql => sql.startsWith('UPDATE'))).toHaveLength(beforeResume)
    env.snapshot.drafts[0]!.markdown += '变更'
    expect(await migration.verify(ctx)).toBe(false)
    expect(await migration.plan(ctx)).toMatchObject({ blocked: true })
  })

  it('rolls back an incomplete apply and blocks protected author contents', async () => {
    const env = fixture()
    const before = structuredClone(env.snapshot)
    env.fail('UPDATE content_story_drafts')
    await expect(migration.apply(env.ctx)).rejects.toThrow('simulated failure')
    expect(env.snapshot).toEqual(before)
    expect(env.ctx.checkpoint.value).toBeNull()
    env.snapshot.drafts[0]!.markdown += '\n<!-- THIS IS A GOOD DOCUMENT -->'
    const report = await migration.plan(env.ctx)
    expect(report).toMatchObject({ blocked: true, counts: { protected_author_content: 1 } })
    await expect(migration.apply(env.ctx)).rejects.toMatchObject({ code: 'html_stale_preflight' })
    expect(env.snapshot.published).toEqual(before.published)
  })
})

describe('archive STML maintenance migration', () => {
  it('converts a legacy image list caption, story references and player URL in its normal entry', async () => {
    const source = `${legacy}\n<carousel>\n\n![<ul><li>甲</li><li>乙](att://相册/图片.png)</li></ul>\n\n</carousel>\n\n[](content://另一篇) [普通入口](content://另一篇)\n\n![演示](iframe://player.bilibili.com/player.html?aid=1)\n`
    const env = fixture(source)
    expect(await migration.plan(env.ctx)).toMatchObject({ blocked: true })
    expect(await stmlMigration.plan(env.ctx)).toMatchObject({ blocked: false })
    await stmlMigration.apply(env.ctx)
    const converted = env.snapshot.published[0]!.markdown
    expect(converted).toContain('<image-card src="att://相册/图片.png"><ul><li>甲</li><li>乙</li></ul></image-card>')
    expect(converted).toContain('<story-card src="content://另一篇" /> <link-card src="content://另一篇">普通入口</link-card>')
    expect(converted).toContain('src="https://player.bilibili.com/player.html?aid=1"')
    expect(env.snapshot.drafts[0]).toMatchObject({ markdown: converted, lease_active: 0, published_main_revision: 3 })
    expect(await stmlMigration.verify(env.ctx)).toBe(true)
    const beforeResume = env.calls.filter(sql => sql.startsWith('UPDATE')).length
    await stmlMigration.apply(env.ctx)
    expect(env.calls.filter(sql => sql.startsWith('UPDATE'))).toHaveLength(beforeResume)
  })
})
