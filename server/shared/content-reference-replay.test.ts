import { describe, expect, it } from 'vitest'
import { content_ref_changes, rewrite_content_refs } from './content-markdown'
import { replay_content_references } from './content-reference-replay'

const catalogs = {
  attachment_targets: [{ id: 1, name: 'C/a.png' }, { id: 2, name: 'B/b.png' }, { id: 3, name: 'C' }],
  title_targets: [{ id: 4, name: '新标题' }],
}

describe('reference journal replay', () => {
  it('updates default basenames on declassification while preserving custom captions', () => {
    const source = '![photo.png.good](att://docs/photo.png.good) [photo.png.good](att://docs/photo.png.good) ![自定义说明](att://docs/photo.png.good "keep")'
    const result = replay_content_references(source, {
      attachments: [{ revision: 1, changes: [{ node_id: 1, from: 'att://docs/photo.png.good', to: 'att://docs/photo.png' }] }],
      titles: [], attachment_targets: [{ id: 1, name: 'docs/photo.png' }], title_targets: [],
    })
    expect(result.markdown).toBe('![photo.png](att://docs/photo.png) [photo.png](att://docs/photo.png) ![自定义说明](att://docs/photo.png "keep")')
    expect(result.changes.reduceRight((text, change) => text.slice(0, change.from) + change.insert + text.slice(change.to), source)).toBe(result.markdown)
  })
  it.each([
    ['![photo.png.good](ATT://DOCS/PHOTO.PNG.GOOD?download=1#part)', '![photo.png](att://docs/photo.png?download=1#part)'],
    ['![PHOTO.PNG.GOOD](ATT://DOCS/PHOTO.PNG.GOOD)', '![photo.png](att://docs/photo.png)'],
    ['[docs/photo.png.good](att://docs/photo.png.good)', '[docs/photo.png](att://docs/photo.png)'],
    ['[photo.png](att://docs/photo.png.good)', '[photo.png](att://docs/photo.png)'],
    ['![](att://docs/photo.png.good)', '![](att://docs/photo.png)'],
    ['![**photo.png.good**](att://docs/photo.png.good "caption")', '![**photo.png.good**](att://docs/photo.png "caption")'],
    ['[custom photo.png.good](att://docs/photo.png.good)', '[custom photo.png.good](att://docs/photo.png)'],
    ['> ![photo.png.good](<att://docs/photo.png.good> "keep")\r\n', '> ![photo.png](<att://docs/photo.png> "keep")\r\n'],
    ['---\ntitle: [photo.png.good][p]\ncover: ![photo.png.good](att://docs/photo.png.good)\n---\n![photo.png.good][p]\n\n[p]: att://docs/photo.png.good',
      '---\ntitle: [photo.png.good][p]\ncover: ![photo.png](att://docs/photo.png)\n---\n![photo.png.good][p]\n\n[p]: att://docs/photo.png.good'],
  ])('keeps helper and journal replay aligned for default labels: %s', (source, expected) => {
    const result = replay_content_references(source, {
      attachments: [{ revision: 1, changes: [{ node_id: 1, from: 'att://docs/photo.png.good', to: 'att://docs/photo.png' }] }],
      titles: [], attachment_targets: [{ id: 1, name: 'docs/photo.png' }], title_targets: [],
    })
    expect(result.markdown).toBe(expected)
    expect(rewrite_content_refs(source, [{ attachments: [{ from: 'docs/photo.png.good', to: 'docs/photo.png' }] }])).toBe(expected)
    expect(replay_content_references(source, {
      attachments: [{ revision: 1, changes: [{ node_id: 1, from: 'att://docs/photo.png.good', to: 'att://docs/photo.png' }] }],
      titles: [], attachment_targets: [], title_targets: [],
    }, false).markdown).toBe(expected)
    for (let index = 1; index < result.changes.length; index ++)
      expect(result.changes[index - 1]!.to).toBeLessThanOrEqual(result.changes[index]!.from)
    expect(result.changes.reduceRight((text, change) => text.slice(0, change.from) + change.insert + text.slice(change.to), source)).toBe(expected)
  })
  it.each([
    '[![photo.png.good](att://docs/photo.png.good)](att://outer.png)',
    '![outer [photo.png.good](att://docs/photo.png.good) ![photo.png.good](att://docs/photo.png.good)](att://outer.png)',
    '![outer [photo.png.good][p]](att://outer.png)',
    '<div>\n    ![outer [photo.png.good](att://docs/photo.png.good)](att://outer.png)\n</div>',
  ])('returns disjoint editor patches for nested direct targets: %s', (usage) => {
    const source = `${usage}\n\n[p]: att://docs/photo.png.good`
    const result = replay_content_references(source, {
      attachments: [{ revision: 1, changes: [{ node_id: 1, from: 'att://docs/photo.png.good', to: 'att://docs/photo.png' }] }],
      titles: [], attachment_targets: [], title_targets: [],
    })
    expect(result.markdown).toBe(source.replaceAll('[photo.png.good](att://docs/photo.png.good)', '[photo.png](att://docs/photo.png)'))
    expect(result.markdown).toContain('outer')
    for (let index = 1; index < result.changes.length; index ++)
      expect(result.changes[index - 1]!.to).toBeLessThanOrEqual(result.changes[index]!.from)
    expect(result.changes.reduceRight((text, change) => text.slice(0, change.from) + change.insert + text.slice(change.to), source)).toBe(result.markdown)
  })
  it('preserves disabled definitions, their labels, code and HTML attributes', () => {
    const source = '![photo.png.good][p] ![说明][p]\n`![photo.png.good][p]`\n\n```md\n![photo.png.good][p]\n```\n<div data-name="photo.png.good">![photo.png.good][p]</div>\n\n[p]: att://docs/photo.png.good\n[p]: att://shadow.good\n[unused]: att://docs/photo.png.good'
    const result = replay_content_references(source, {
      attachments: [{ revision: 1, changes: [{ node_id: 1, from: 'att://docs/photo.png.good', to: 'att://docs/photo.png' }] }],
      titles: [], attachment_targets: [], title_targets: [],
    })
    expect(result.markdown).toBe(source)
    expect(result.changes).toEqual([])
  })
  it('leaves ordinary names and unresolved definition syntax unchanged', () => {
    const source = 'photo.png.good [photo.png.good] ![photo.png.good][missing]\nordinary att://docs/photo.png.good'
    expect(rewrite_content_refs(source, [{ attachments: [{ from: 'docs/photo.png.good', to: 'docs/photo.png' }] }])).toBe(source)
  })
  it('follows Unicode/case folder moves and later renames without changing custom descriptions', () => {
    const source = '[É/PHOTO.PNG.GOOD](att://E%CC%81/PHOTO.PNG.GOOD) ![PHOTO.PNG.GOOD](att://E%CC%81/PHOTO.PNG.GOOD) [照片](att://é/photo.png.good)'
    const steps = [{ attachments: [{ from: 'é', to: 'Moved', is_folder: true }] }, { attachments: [{ from: 'moved/photo.png.good', to: 'Moved/final.png' }] }]
    const result = rewrite_content_refs(source, steps)
    expect(result).toBe('[Moved/final.png](att://Moved/final.png) ![final.png](att://Moved/final.png) [照片](att://Moved/final.png)')
    const changes = content_ref_changes(source, result)
    expect(changes.reduceRight((text, change) => text.slice(0, change.from) + change.insert + text.slice(change.to), source)).toBe(result)
  })
  it('rewrites persisted text identically without generating editor patches or diagnostics', () => {
    const text = '[x](att://a/file.txt#top) [s](content://Old)\n`[ignored](content://Old)`\n<good>unfinished'
    const namespace = { attachments: [{ revision: 1, changes: [{ node_id: 1, from: 'att://a', to: 'att://b', is_folder: true }] }],
      titles: [{ revision: 1, changes: [{ node_id: 2, from: 'content://Old', to: 'content://New' }] }], attachment_targets: [], title_targets: [] }
    const normal = replay_content_references(text, namespace)
    const persisted = replay_content_references(text, namespace, false)
    expect(persisted.markdown).toBe(normal.markdown)
    expect(normal.changes.length).toBeGreaterThan(0)
    expect(normal.diagnostics.length).toBeGreaterThan(0)
    expect(persisted.changes).toEqual([])
    expect(persisted.diagnostics).toEqual([])
  })
  it('matches normalized URIs while preserving parameters, fragments and unrelated destinations', () => {
    const markdown = '[](ATT://DOcs/E%CC%81.PNG?download=1#p2) [story](CONTENT://OLD?view=card#top) [](att://UNTOUCHED.PNG?x=2)'
    const result = replay_content_references(markdown, {
      attachments: [{ revision: 1, changes: [{ node_id: 1, from: 'att://Docs/É.png', to: 'att://Moved/Photo.PNG' }] }],
      titles: [{ revision: 2, changes: [{ node_id: 2, from: 'content://Old', to: 'content://NewTitle' }] }],
      attachment_targets: [{ id: 1, name: 'Moved/Photo.PNG' }, { id: 3, name: 'untouched.png' }], title_targets: [{ id: 2, name: 'NewTitle' }],
    })
    expect(result.markdown).toBe('[](att://Moved/Photo.PNG?download=1#p2) [story](content://NewTitle?view=card#top) [](att://UNTOUCHED.PNG?x=2)')
    expect(result.diagnostics).toEqual([])
  })

  it('keeps attachment and story identities separate and handles Unicode folder boundaries', () => {
    const result = replay_content_references('[](att://E%CC%81/Sub/A.png#page) [](att://Éx/a.png) [](content://É)', {
      attachments: [{ revision: 1, changes: [{ node_id: 1, from: 'att://é', to: 'att://Moved', is_folder: true }] }], titles: [],
      attachment_targets: [{ id: 1, name: 'Moved/Sub/A.png' }, { id: 2, name: 'Éx/a.png' }], title_targets: [{ id: 3, name: 'É' }],
    })
    expect(result.markdown).toBe('[](att://Moved/Sub/A.png#page) [](att://Éx/a.png) [](content://É)')
    expect(result.diagnostics).toEqual([])
  })

  it('follows the rename of a same-name attachment recreated after deletion', () => {
    const result = replay_content_references('[](att://old.png)', {
      attachment_targets: [{ id: 2, name: 'new.png' }], title_targets: [], titles: [],
      attachments: [
        { revision: 1, changes: [{ node_id: 1, from: 'att://old.png', to: null }] },
        { revision: 2, changes: [] },
        { revision: 3, changes: [{ node_id: 2, from: 'att://old.png', to: 'att://new.png' }] },
      ],
    })
    expect(result.markdown).toBe('[](att://new.png)')
    expect(result.diagnostics).toEqual([])
  })
  it('replays direct destinations across CRLF and silently resolves a same-name replacement', () => {
    const markdown = '[picture](att://A/a.png "keep") [story](content://Old)\r\n\r\n[unused]: att://A/a.png'
    const result = replay_content_references(markdown, {
      attachment_targets: [{ id: 1, name: 'B/a.png' }], title_targets: [{ id: 2, name: 'New' }],
      attachments: [{ revision: 1, changes: [{ node_id: 1, from: 'att://A', to: 'att://B', is_folder: true }] }],
      titles: [{ revision: 1, changes: [{ node_id: 2, from: 'content://Old', to: 'content://New' }] }],
    })
    expect(result.markdown).toBe(markdown.replace('(att://A/a.png', '(att://B/a.png').replace('content://Old', 'content://New'))
    expect(result.diagnostics).toEqual([])
    expect(result.changes).toHaveLength(2)
    expect(result.changes.reduceRight((text, change) => text.slice(0, change.from) + change.insert + text.slice(change.to), markdown)).toBe(result.markdown)
    const deleted = replay_content_references('[f](att://old)', {
      attachment_targets: [{ id: 99, name: 'old' }], title_targets: [], titles: [],
      attachments: [{ revision: 1, changes: [{ node_id: 1, from: 'att://old', to: null }] }],
    })
    expect(deleted.diagnostics).toEqual([])
  })
  it('replays simultaneous batches in order, including cover and folder cards, preserving unrelated text', () => {
    const markdown = '---\ntitle: 本文\ncover: att://A/a.png\n---\n[A/a.png](att://A/a.png) [](att://B/b.png) [](att://A/) [](content://旧标题)\n`[](att://A/a.png)`\n<div data-ref="att://A/a.png">正文</div>'
    const result = replay_content_references(markdown, {
      ... catalogs,
      attachments: [
        { revision: 1, changes: [{ node_id: 1, from: 'att://A', to: 'att://B', is_folder: true }, { node_id: 2, from: 'att://B', to: 'att://A', is_folder: true }] },
        { revision: 2, changes: [{ node_id: 1, from: 'att://B', to: 'att://C', is_folder: true }, { node_id: 2, from: 'att://A', to: 'att://B', is_folder: true }] },
      ],
      titles: [{ revision: 1, changes: [{ node_id: 4, from: 'content://旧标题', to: 'content://新标题' }] }],
    })
    expect(result.markdown).toContain('cover: att://C/a.png')
    expect(result.markdown).toContain('[C/a.png](att://C/a.png) [](att://B/b.png) [](att://C) [](content://新标题)')
    expect(result.markdown).toContain('`[](att://A/a.png)`')
    expect(result.markdown).toContain('<div data-ref="att://A/a.png">正文</div>')
    expect(result.diagnostics).toEqual([])
    expect(result.changes.reduceRight((text, change) => text.slice(0, change.from) + change.insert + text.slice(change.to), markdown)).toBe(result.markdown)
    // B/b.png returns to its original path, so only four ranges actually change.
    expect(result.changes).toHaveLength(4)
  })

  it('silently follows recreated attachment and story names', () => {
    const result = replay_content_references('[](att://old) [](content://旧标题)', {
      attachment_targets: [{ id: 77, name: 'new' }], title_targets: [{ id: 88, name: '旧标题' }],
      attachments: [
        { revision: 1, changes: [{ node_id: 1, from: 'att://old', to: null }] },
        { revision: 3, changes: [{ node_id: 77, from: 'att://old', to: 'att://new' }] },
      ],
      titles: [{ revision: 1, changes: [{ node_id: 4, from: 'content://旧标题', to: null }] }],
    })
    expect(result.markdown).toBe('[](att://new) [](content://旧标题)')
    expect(result.diagnostics).toEqual([])
  })

  it('follows a recreated story after it is renamed', () => {
    const result = replay_content_references('[](content://旧标题)', {
      attachment_targets: [], title_targets: [{ id: 2, name: '新标题' }], attachments: [],
      titles: [
        { revision: 1, changes: [{ node_id: 1, from: 'content://旧标题', to: null }] },
        { revision: 2, changes: [{ node_id: 2, from: 'content://旧标题', to: 'content://新标题' }] },
      ],
    })
    expect(result.markdown).toBe('[](content://新标题)')
    expect(result.diagnostics).toEqual([])
  })

  it('reports unresolved deletions as missing and matches title renames case insensitively', () => {
    const result = replay_content_references('[](att://gone) [](content://OLD)', {
      attachment_targets: [], title_targets: [{ id: 1, name: 'next' }],
      attachments: [{ revision: 1, changes: [{ node_id: 2, from: 'att://gone', to: null }] }],
      titles: [{ revision: 1, changes: [{ node_id: 1, from: 'content://old', to: 'content://next' }] }],
    })
    expect(result.markdown).toBe('[](att://gone) [](content://next)')
    expect(result.diagnostics).toMatchObject([{ target: 'gone', reason: 'missing' }])
  })
})
