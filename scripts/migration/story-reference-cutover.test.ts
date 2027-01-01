import { describe, expect, it } from 'vitest'
import { load_frozen_tool } from './build'

describe('legacy story reference parsing', () => {
  it('only rewrites valid card attributes and retains their authored target bytes', async () => {
    const { migrateStorySource } = await load_frozen_tool<typeof import('./story-reference-cutover')>(
      '20261214110000_story_reference_scheme.ts', 'migration/story-reference-cutover.ts')
    const source = [
      '---', 'title: 档案', 'desc: content://正文示例', '---', '',
      '<p>文字 content://留着</p>',
      '<!-- <link-card src="content://留着" /> -->',
      '<pre><code>&lt;story-card src="content://留着" /&gt;</code></pre>',
      '<p><a href="content://原生属性">留着</a></p>',
      '<file-card src="content://不合法" />',
      '<link-card src="content://无效/路径" />',
      '<p><link-card src="CONTENT&#58;//旧 标题?x=1&amp;y=2#top">旧 标题</link-card></p>',
      '<good><story-card src=\'content://私密%20标题\' /></good>',
    ].join('\r\n')
    const expected = source.replace('CONTENT&#58;//', 'story://').replace('content://私密%20标题', 'story://私密%20标题')
    expect(migrateStorySource(source)).toBe(expected)
    expect(migrateStorySource(expected)).toBe(expected)
  })
})
