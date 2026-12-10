import { describe, expect, it } from 'vitest'
import { replay_story_html_references } from './content-reference-replay'

const catalogs = {
  attachment_targets: [{ id: 1, name: 'C/a.png' }, { id: 2, name: 'B/b.png' }, { id: 3, name: 'C' }],
  title_targets: [{ id: 4, name: '新标题' }],
}

describe('reference journal replay', () => {
  it('updates default basenames on declassification while preserving custom captions', () => {
    const source = '<image-card src="att://docs/photo.png.good">photo.png.good</image-card> <image-card src="att://docs/photo.png.good">自定义说明</image-card>'
    const result = replay_story_html_references(source, {
      attachments: [{ revision: 1, changes: [{ node_id: 1, from: 'att://docs/photo.png.good', to: 'att://docs/photo.png' }] }],
      titles: [], attachment_targets: [{ id: 1, name: 'docs/photo.png' }], title_targets: [],
    })
    expect(result.markdown).toBe('<image-card src="att://docs/photo.png">photo.png</image-card> <image-card src="att://docs/photo.png">自定义说明</image-card>')
    expect(result.changes.reduceRight((text, change) => text.slice(0, change.from) + change.insert + text.slice(change.to), source)).toBe(result.markdown)
  })
  it.each([
    ['<image-card src="ATT://DOCS/PHOTO.PNG.GOOD?download=1#part">photo.png.good</image-card>', '<image-card src="att://docs/photo.png?download=1#part">photo.png</image-card>'],
    ['<image-card src="ATT://DOCS/PHOTO.PNG.GOOD">PHOTO.PNG.GOOD</image-card>', '<image-card src="att://docs/photo.png">photo.png</image-card>'],
    ['<link-card src="att://docs/photo.png.good">docs/photo.png.good</link-card>', '<link-card src="att://docs/photo.png">docs/photo.png</link-card>'],
    ['<link-card src="att://docs/photo.png.good">photo.png</link-card>', '<link-card src="att://docs/photo.png">photo.png</link-card>'],
    ['<image-card src="att://docs/photo.png.good" />', '<image-card src="att://docs/photo.png" />'],
    ['<image-card src="att://docs/photo.png.good"><strong>photo.png.good</strong></image-card>', '<image-card src="att://docs/photo.png"><strong>photo.png.good</strong></image-card>'],
    ['<link-card src="att://docs/photo.png.good">custom photo.png.good</link-card>', '<link-card src="att://docs/photo.png">custom photo.png.good</link-card>'],
    ['<blockquote><image-card src="att://docs/photo.png.good">photo.png.good</image-card></blockquote>', '<blockquote><image-card src="att://docs/photo.png">photo.png</image-card></blockquote>'],
    ['---\ntitle: 标题\ncover: att://docs/photo.png.good\n---\n<image-card src="att://docs/photo.png.good">photo.png.good</image-card>',
      '---\ntitle: 标题\ncover: att://docs/photo.png\n---\n<image-card src="att://docs/photo.png">photo.png</image-card>'],
  ])('replays default labels through journal replay: %s', (source, expected) => {
    const result = replay_story_html_references(source, {
      attachments: [{ revision: 1, changes: [{ node_id: 1, from: 'att://docs/photo.png.good', to: 'att://docs/photo.png' }] }],
      titles: [], attachment_targets: [{ id: 1, name: 'docs/photo.png' }], title_targets: [],
    })
    expect(result.markdown).toBe(expected)
    expect(replay_story_html_references(source, {
      attachments: [{ revision: 1, changes: [{ node_id: 1, from: 'att://docs/photo.png.good', to: 'att://docs/photo.png' }] }],
      titles: [], attachment_targets: [], title_targets: [],
    }, false).markdown).toBe(expected)
    for (let index = 1; index < result.changes.length; index ++)
      expect(result.changes[index - 1]!.to).toBeLessThanOrEqual(result.changes[index]!.from)
    expect(result.changes.reduceRight((text, change) => text.slice(0, change.from) + change.insert + text.slice(change.to), source)).toBe(expected)
  })
  it.each([
    '<link-card src="att://outer.png"><image-card src="att://docs/photo.png.good">photo.png.good</image-card></link-card>',
    '<image-card src="att://outer.png">outer <image-card src="att://docs/photo.png.good">photo.png.good</image-card> <image-card src="att://docs/photo.png.good">photo.png.good</image-card></image-card>',
    '<div><image-card src="att://outer.png">outer <image-card src="att://docs/photo.png.good">photo.png.good</image-card></image-card></div>',
  ])('returns disjoint editor patches for nested direct targets: %s', (usage) => {
    const result = replay_story_html_references(usage, {
      attachments: [{ revision: 1, changes: [{ node_id: 1, from: 'att://docs/photo.png.good', to: 'att://docs/photo.png' }] }],
      titles: [], attachment_targets: [], title_targets: [],
    })
    expect(result.markdown).toContain('att://outer.png')
    expect(result.markdown).not.toContain('att://docs/photo.png.good')
    for (let index = 1; index < result.changes.length; index ++)
      expect(result.changes[index - 1]!.to).toBeLessThanOrEqual(result.changes[index]!.from)
    expect(result.changes.reduceRight((text, change) => text.slice(0, change.from) + change.insert + text.slice(change.to), usage)).toBe(result.markdown)
  })
  it('leaves code, HTML attributes and non-card prose untouched', () => {
    const source = '<pre><code>&lt;image-card src="att://docs/photo.png.good"&gt;</code></pre>\n<div data-name="att://docs/photo.png.good">正文 att://docs/photo.png.good</div>'
    const result = replay_story_html_references(source, {
      attachments: [{ revision: 1, changes: [{ node_id: 1, from: 'att://docs/photo.png.good', to: 'att://docs/photo.png' }] }],
      titles: [], attachment_targets: [], title_targets: [],
    })
    expect(result.markdown).toBe(source)
    expect(result.changes).toEqual([])
  })
  it('leaves ordinary prose and bare destinations unchanged', () => {
    const source = '<p>photo.png.good ordinary att://docs/photo.png.good</p>'
    const result = replay_story_html_references(source, {
      attachments: [{ revision: 1, changes: [{ node_id: 1, from: 'att://docs/photo.png.good', to: 'att://docs/photo.png' }] }],
      titles: [], attachment_targets: [], title_targets: [],
    })
    expect(result.markdown).toBe(source)
    expect(result.changes).toEqual([])
  })
  it('follows Unicode/case folder moves and later renames without changing custom descriptions', () => {
    const source = '<link-card src="att://E%CC%81/PHOTO.PNG.GOOD">É/PHOTO.PNG.GOOD</link-card> <image-card src="att://E%CC%81/PHOTO.PNG.GOOD">PHOTO.PNG.GOOD</image-card> <link-card src="att://é/photo.png.good">照片</link-card>'
    const result = replay_story_html_references(source, {
      attachments: [
        { revision: 1, changes: [{ node_id: 1, from: 'att://é', to: 'att://Moved', is_folder: true }] },
        { revision: 2, changes: [{ node_id: 1, from: 'att://moved/photo.png.good', to: 'att://Moved/final.png' }] },
      ],
      titles: [], attachment_targets: [{ id: 1, name: 'Moved/final.png' }], title_targets: [],
    })
    expect(result.markdown).toBe('<link-card src="att://Moved/final.png">Moved/final.png</link-card> <image-card src="att://Moved/final.png">final.png</image-card> <link-card src="att://Moved/final.png">照片</link-card>')
    expect(result.changes.reduceRight((text, change) => text.slice(0, change.from) + change.insert + text.slice(change.to), source)).toBe(result.markdown)
  })
  it('matches only STML sources when replaying a stored journal', () => {
    const source = '<image-card src="att://docs/photo.png?download=1#part" />'
    const result = replay_story_html_references(source, {
      attachments: [{
        revision: 1,
        changes: [
          { node_id: 1, from: 'att://docs%2Fphoto.png', to: 'att://wrong.png' },
          { node_id: 1, from: 'att://docs/photo.png', to: 'att://right.png' },
        ],
      }],
      titles: [], attachment_targets: [{ id: 1, name: 'right.png' }], title_targets: [],
    })
    expect(result.markdown).toBe('<image-card src="att://right.png?download=1#part" />')
    expect(result.diagnostics).toEqual([])
  })
  it('rewrites persisted text identically without generating editor patches or diagnostics', () => {
    const text = '<link-card src="att://a/file.txt#top">x</link-card> <story-card src="content://Old" />\n<pre><code>ignored</code></pre>\n<good>unfinished'
    const namespace = { attachments: [{ revision: 1, changes: [{ node_id: 1, from: 'att://a', to: 'att://b', is_folder: true }] }],
      titles: [{ revision: 1, changes: [{ node_id: 2, from: 'content://Old', to: 'content://New' }] }], attachment_targets: [], title_targets: [] }
    const normal = replay_story_html_references(text, namespace)
    const persisted = replay_story_html_references(text, namespace, false)
    expect(persisted.markdown).toBe(normal.markdown)
    expect(normal.changes.length).toBeGreaterThan(0)
    expect(normal.diagnostics.length).toBeGreaterThan(0)
    expect(persisted.changes).toEqual([])
    expect(persisted.diagnostics).toEqual([])
  })
  it('matches normalized URIs while preserving parameters, fragments and unrelated destinations', () => {
    const markdown = '<link-card src="ATT://DOcs/E%CC%81.PNG?download=1#p2" /> <story-card src="CONTENT://OLD?view=card#top" /> <link-card src="att://UNTOUCHED.PNG?x=2" />'
    const result = replay_story_html_references(markdown, {
      attachments: [{ revision: 1, changes: [{ node_id: 1, from: 'att://Docs/É.png', to: 'att://Moved/Photo.PNG' }] }],
      titles: [{ revision: 2, changes: [{ node_id: 2, from: 'content://Old', to: 'content://NewTitle' }] }],
      attachment_targets: [{ id: 1, name: 'Moved/Photo.PNG' }, { id: 3, name: 'untouched.png' }], title_targets: [{ id: 2, name: 'NewTitle' }],
    })
    expect(result.markdown).toBe('<link-card src="att://Moved/Photo.PNG?download=1#p2" /> <story-card src="content://NewTitle?view=card#top" /> <link-card src="att://UNTOUCHED.PNG?x=2" />')
    expect(result.diagnostics).toEqual([])
  })

  it('keeps attachment and story identities separate and handles Unicode folder boundaries', () => {
    const result = replay_story_html_references('<link-card src="att://E%CC%81/Sub/A.png#page" /> <link-card src="att://Éx/a.png" /> <story-card src="content://É" />', {
      attachments: [{ revision: 1, changes: [{ node_id: 1, from: 'att://é', to: 'att://Moved', is_folder: true }] }], titles: [],
      attachment_targets: [{ id: 1, name: 'Moved/Sub/A.png' }, { id: 2, name: 'Éx/a.png' }], title_targets: [{ id: 3, name: 'É' }],
    })
    expect(result.markdown).toBe('<link-card src="att://Moved/Sub/A.png#page" /> <link-card src="att://Éx/a.png" /> <story-card src="content://É" />')
    expect(result.diagnostics).toEqual([])
  })

  it('follows the rename of a same-name attachment recreated after deletion', () => {
    const result = replay_story_html_references('<link-card src="att://old.png" />', {
      attachment_targets: [{ id: 2, name: 'new.png' }], title_targets: [], titles: [],
      attachments: [
        { revision: 1, changes: [{ node_id: 1, from: 'att://old.png', to: null }] },
        { revision: 2, changes: [] },
        { revision: 3, changes: [{ node_id: 2, from: 'att://old.png', to: 'att://new.png' }] },
      ],
    })
    expect(result.markdown).toBe('<link-card src="att://new.png" />')
    expect(result.diagnostics).toEqual([])
  })
  it('replays direct destinations across CRLF and silently resolves a same-name replacement', () => {
    const markdown = '<link-card src="att://A/a.png">picture</link-card> <story-card src="content://Old" />\r\n\r\n<pre><code>unused</code></pre>'
    const result = replay_story_html_references(markdown, {
      attachment_targets: [{ id: 1, name: 'B/a.png' }], title_targets: [{ id: 2, name: 'New' }],
      attachments: [{ revision: 1, changes: [{ node_id: 1, from: 'att://A', to: 'att://B', is_folder: true }] }],
      titles: [{ revision: 1, changes: [{ node_id: 2, from: 'content://Old', to: 'content://New' }] }],
    })
    expect(result.markdown).toContain('att://B/a.png')
    expect(result.markdown).toContain('content://New')
    expect(result.diagnostics).toEqual([])
    expect(result.changes).toHaveLength(2)
    expect(result.changes.reduceRight((text, change) => text.slice(0, change.from) + change.insert + text.slice(change.to), markdown)).toBe(result.markdown)
    const deleted = replay_story_html_references('<link-card src="att://old">f</link-card>', {
      attachment_targets: [{ id: 99, name: 'old' }], title_targets: [], titles: [],
      attachments: [{ revision: 1, changes: [{ node_id: 1, from: 'att://old', to: null }] }],
    })
    expect(deleted.diagnostics).toEqual([])
  })
  it('replays simultaneous batches in order, including cover and folder cards, preserving unrelated text', () => {
    const markdown = '---\ntitle: 本文\ncover: att://A/a.png\n---\n<link-card src="att://A/a.png">A/a.png</link-card> <link-card src="att://B/b.png" /> <file-card src="att://A/" /> <story-card src="content://旧标题" />\n<pre><code>ignored</code></pre>\n<div data-ref="att://A/a.png">正文</div>'
    const result = replay_story_html_references(markdown, {
      ... catalogs,
      attachments: [
        { revision: 1, changes: [{ node_id: 1, from: 'att://A', to: 'att://B', is_folder: true }, { node_id: 2, from: 'att://B', to: 'att://A', is_folder: true }] },
        { revision: 2, changes: [{ node_id: 1, from: 'att://B', to: 'att://C', is_folder: true }, { node_id: 2, from: 'att://A', to: 'att://B', is_folder: true }] },
      ],
      titles: [{ revision: 1, changes: [{ node_id: 4, from: 'content://旧标题', to: 'content://新标题' }] }],
    })
    expect(result.markdown).toContain('cover: att://C/a.png')
    expect(result.markdown).toContain('<link-card src="att://C/a.png">C/a.png</link-card>')
    expect(result.markdown).toContain('<link-card src="att://B/b.png" />')
    expect(result.markdown).toContain('<file-card src="att://C" />')
    expect(result.markdown).toContain('<story-card src="content://新标题" />')
    expect(result.markdown).toContain('<div data-ref="att://A/a.png">正文</div>')
    expect(result.diagnostics).toEqual([])
    expect(result.changes.reduceRight((text, change) => text.slice(0, change.from) + change.insert + text.slice(change.to), markdown)).toBe(result.markdown)
  })

  it('silently follows recreated attachment and story names', () => {
    const result = replay_story_html_references('<link-card src="att://old" /> <story-card src="content://旧标题" />', {
      attachment_targets: [{ id: 77, name: 'new' }], title_targets: [{ id: 88, name: '旧标题' }],
      attachments: [
        { revision: 1, changes: [{ node_id: 1, from: 'att://old', to: null }] },
        { revision: 3, changes: [{ node_id: 77, from: 'att://old', to: 'att://new' }] },
      ],
      titles: [{ revision: 1, changes: [{ node_id: 4, from: 'content://旧标题', to: null }] }],
    })
    expect(result.markdown).toBe('<link-card src="att://new" /> <story-card src="content://旧标题" />')
    expect(result.diagnostics).toEqual([])
  })

  it('follows a recreated story after it is renamed', () => {
    const result = replay_story_html_references('<story-card src="content://旧标题" />', {
      attachment_targets: [], title_targets: [{ id: 2, name: '新标题' }], attachments: [],
      titles: [
        { revision: 1, changes: [{ node_id: 1, from: 'content://旧标题', to: null }] },
        { revision: 2, changes: [{ node_id: 2, from: 'content://旧标题', to: 'content://新标题' }] },
      ],
    })
    expect(result.markdown).toBe('<story-card src="content://新标题" />')
    expect(result.diagnostics).toEqual([])
  })

  it('reports unresolved deletions as missing and matches title renames case insensitively', () => {
    const result = replay_story_html_references('<link-card src="att://gone" /> <story-card src="content://OLD" />', {
      attachment_targets: [], title_targets: [{ id: 1, name: 'next' }],
      attachments: [{ revision: 1, changes: [{ node_id: 2, from: 'att://gone', to: null }] }],
      titles: [{ revision: 1, changes: [{ node_id: 1, from: 'content://old', to: 'content://next' }] }],
    })
    expect(result.markdown).toBe('<link-card src="att://gone" /> <story-card src="content://next" />')
    expect(result.diagnostics).toMatchObject([{ target: 'gone', reason: 'missing' }])
  })
})
