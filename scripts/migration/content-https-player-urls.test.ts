import type { MigrationCheckpoint, MigrationContext, MigrationDatabase } from './contract'
import { describe, expect, it } from 'vitest'
import migration, { rewritePlayerUrls } from '../../migrations/20261202134000_content_https_player_urls'

const header = '---\ntitle: 演示\n---\n'
const old = `${header}<iframe-card src="iframe://player.bilibili.com/player.html?bvid=1" />`
const https = old.replace('iframe://', 'https://')
const zero = 'a'.repeat(32)
const first = 'b'.repeat(32)
const second = 'c'.repeat(32)
const third = 'd'.repeat(32)
const fourth = 'e'.repeat(32)

function story(id: string, markdown = old) {
  return { id, markdown, revision: 7, body_revision: 12, public_html_body: 'cached snapshot' as string | null }
}

function draft(id: string, story_id: string | null, markdown = old, published_main_revision: number | null = story_id ? 7 : null) {
  return { id, story_id, markdown, published_main_revision, draft_revision: 11, unpublished_changes: 1, lease_epoch: 13, receipt: 'old' as string | null }
}

function fixture(stories: ReturnType<typeof story>[], drafts: ReturnType<typeof draft>[]) {
  let data = structuredClone({ stories, drafts })
  let checkpoint: MigrationCheckpoint = null
  let failingDraft: string | undefined
  const queries: string[] = []
  const db = {
    async execute(sql: string, args: unknown[] = []) {
      queries.push(sql)
      if (sql.includes('FROM content_stories s LEFT JOIN content_story_drafts d')) {
        const limit = Number(/LIMIT (\d+)/u.exec(sql)?.[1])
        const rows = data.stories.filter(row => BigInt(row.id) > BigInt(String(args[0]))).slice(0, limit).map((row) => {
          const linked = data.drafts.find(draft => draft.story_id === row.id)
          return { ... row, draft_id: linked?.id ?? null, draft_markdown: linked?.markdown ?? null,
            published_main_revision: linked?.published_main_revision ?? null, unpublished_changes: linked?.unpublished_changes ?? null }
        })
        return [structuredClone(rows)]
      }
      if (sql.includes('FROM content_story_drafts') && sql.includes('story_id IS NULL')) {
        const limit = Number(/LIMIT (\d+)/u.exec(sql)?.[1])
        return [structuredClone(data.drafts.filter(draft => draft.story_id === null && draft.id > String(args[0])).slice(0, limit))]
      }
      if (sql.startsWith('UPDATE content_stories')) {
        const row = data.stories.find(row => row.id === args[1])!
        expect(sql).toContain('public_html_body = NULL, revision = revision + 1, updated_at = updated_at')
        Object.assign(row, { markdown: args[0], revision: row.revision + 1, body_revision: row.body_revision + 1, public_html_body: null })
        return [{ affectedRows: 1 }]
      }
      if (sql.startsWith('UPDATE content_story_drafts')) {
        const row = data.drafts.find(row => row.id === args[3])!
        if (row.id === failingDraft)
          throw new Error('simulated draft write failure')
        expect(sql).toContain('lease_token_hash = NULL, lease_until = NULL, last_command_seq = 0, last_command_hash = NULL, last_command_result = NULL')
        Object.assign(row, { markdown: args[0], published_main_revision: args[1], unpublished_changes: args[2], draft_revision: row.draft_revision + 1,
          lease_epoch: row.lease_epoch + 1, receipt: null })
        return [{ affectedRows: 1 }]
      }
      throw new Error('Unexpected migration SQL')
    },
  } as unknown as MigrationDatabase
  const ctx = {
    db,
    checkpoint: {
      get value() { return checkpoint },
      async save(value: MigrationCheckpoint) { checkpoint = value },
    },
    async transaction<T>(work: (db: MigrationDatabase) => Promise<T>) {
      const before = structuredClone(data)
      const saved = checkpoint
      try {
        return await work(db)
      }
      catch (error) {
        data = before
        checkpoint = saved
        throw error
      }
    },
  } as MigrationContext
  return {
    ctx,
    queries,
    get data() { return data },
    fail(id?: string) { failingDraft = id },
  }
}

describe('hTTPS player URL maintenance migration', () => {
  it('replaces only authored URL protocols without reserializing their source', () => {
    const canonical = '<iframe-card src="https://player.bilibili.com/player.html?bvid=3" />'
    const original = [
      '\uFEFF---',
      'title: iframe:// literal',
      '---',
      '<iframe-card src="iframe://player.bilibili.com/player.html?a=1&amp;b=2#section" title="iframe://caption" />',
      '<iframe src=&#73;frame&colon;&#x2f;&#47;player.bilibili.com/player.html></iframe>',
      '<a href=IFRAME://player.bilibili.com/player.html>旧链接</a>',
      '<pre><code><iframe-card src="iframe://literal" /></code></pre>',
      '<!-- <iframe-card src="iframe://comment" /> -->',
      '<p>iframe://说明 &lt;iframe-card src="iframe://example" /&gt;</p>',
      '<unknown href="iframe://unsupported" />',
      canonical,
    ].join('\r\n')
    const expected = original.replace('src="iframe://player', 'src="https://player')
      .replace('src=&#73;frame&colon;&#x2f;&#47;player', 'src=https://player')
      .replace('href=IFRAME://player', 'href=https://player')
    expect(rewritePlayerUrls(original)).toEqual({ source: expected, edits: 3, protectedContent: false })
    expect(rewritePlayerUrls(expected)).toEqual({ source: expected, edits: 0, protectedContent: false })
  })

  it('migrates published bodies and linked or new drafts with cache and lease fencing', async () => {
    const env = fixture([story('1'), story('2'), story('3', https)], [
      draft(zero, null), draft(first, '1', https), draft(second, '2', old, 6), draft(third, '3', https),
    ])
    expect(await migration.plan(env.ctx)).toMatchObject({ blocked: false, counts: { published: 2, drafts: 2, urls: 4 } })
    expect(env.queries.every(sql => sql.startsWith('SELECT') && ! sql.includes('FOR UPDATE'))).toBe(true)
    await migration.apply(env.ctx)
    expect(env.data.stories).toEqual([
      { ... story('1', https), revision: 8, body_revision: 13, public_html_body: null },
      { ... story('2', https), revision: 8, body_revision: 13, public_html_body: null },
      story('3', https),
    ])
    expect(env.data.drafts).toEqual([
      { ... draft(zero, null, https), draft_revision: 12, lease_epoch: 14, receipt: null },
      { ... draft(first, '1', https, 8), draft_revision: 12, unpublished_changes: 0, lease_epoch: 14, receipt: null },
      { ... draft(second, '2', https, 6), draft_revision: 12, unpublished_changes: 0, lease_epoch: 14, receipt: null },
      draft(third, '3', https),
    ])
    expect(await migration.verify(env.ctx)).toBe(true)
    const writes = env.queries.filter(sql => sql.startsWith('UPDATE')).length
    await migration.apply(env.ctx)
    expect(env.queries.filter(sql => sql.startsWith('UPDATE'))).toHaveLength(writes)
    env.data.drafts[0]!.markdown = old
    expect(await migration.verify(env.ctx)).toBe(false)
  })

  it('retries from committed progress without repeating revisions after an interrupted batch', async () => {
    const stories = Array.from({ length: 18 }, (_, index) => story(String(index + 1)))
    const env = fixture(stories, [draft(fourth, '18')])
    env.fail(fourth)
    await expect(migration.apply(env.ctx)).rejects.toThrow('simulated draft write failure')
    expect(env.ctx.checkpoint.value).toEqual({ phase: 'stories', after: '16' })
    expect(env.data.stories.map(row => row.revision)).toEqual([... Array.from({ length: 16 }).fill(8), 7, 7])
    expect(env.data.drafts[0]?.markdown).toBe(old)
    expect(await migration.plan(env.ctx)).toMatchObject({ blocked: false, counts: { published: 2, drafts: 1, urls: 3 } })
    env.fail()
    await migration.apply(env.ctx)
    expect(env.data.stories.map(row => row.revision)).toEqual(Array.from({ length: 18 }).fill(8))
    expect(env.data.drafts[0]).toMatchObject({ markdown: https, published_main_revision: 8, draft_revision: 12 })
    expect(await migration.verify(env.ctx)).toBe(true)
  })

  it('blocks a rewrite in a source marked as protected author content', async () => {
    const marked = `${old}\n<!-- THIS IS A GOOD DOCUMENT -->`
    const env = fixture([story('1', marked)], [])
    expect(await migration.plan(env.ctx)).toMatchObject({ blocked: true, counts: { protected_author_content: 1 } })
    await expect(migration.apply(env.ctx)).rejects.toThrow('Protected author content')
    expect(env.data.stories[0]).toEqual(story('1', marked))
    expect(env.ctx.checkpoint.value).toBeNull()
  })

  it('blocks overlapping or unpaired protection ranges and ignores unrelated markers and examples', () => {
    const card = old.slice(header.length)
    const begin = '<!-- THIS IS A GOOD SECTION BEGIN -->'
    const end = '<!-- THIS IS A GOOD SECTION END -->'
    const commentBegin = '<!-- THIS IS A GOOD COMMENT BEGIN -->'
    const commentEnd = '<!-- THIS IS A GOOD COMMENT END -->'
    expect(rewritePlayerUrls(`${header}${begin}${commentBegin}${end}${card}${commentEnd}`).protectedContent).toBe(true)
    expect(rewritePlayerUrls(`${header}${begin}${card}`).protectedContent).toBe(true)
    expect(rewritePlayerUrls(`${header}${card}${end}`).protectedContent).toBe(true)
    expect(rewritePlayerUrls(`${header}${begin}<p>保留</p>${end}${card}`).protectedContent).toBe(false)
    expect(rewritePlayerUrls(`${header}<pre><code><!-- THIS IS A GOOD DOCUMENT --></code></pre><p>THIS IS A GOOD DOCUMENT</p>${card}`).protectedContent).toBe(false)
  })
})
