import { EditorState } from '@codemirror/state'
import { extract_attachment_names, rename_attachment_references } from '@shared/content-markdown'
import { replay_content_references } from '@shared/content-reference-replay'
import { describe, expect, it } from 'vitest'
import { create_story_markdown } from './index'

// Keep the browser renderer integration in the app project. Shared/server
// suites must not pull DOM-dependent renderer modules into their type graph.
function render(source: string, name = 'a.txt') {
  const md = create_story_markdown({ story_id: () => 1, attachments: () => [{ file_name: name, mime_type: 'text/plain', is_image: false, file_size: 1, version: 'v1', url: `/objects/${name}` }], stories: () => [], static_url: path => path, lqip_max_bytes: 1024, folder_card_openable: () => false })
  return md.render(source, { images: [] })
}

describe('rendered references and business dependencies agree', () => {
  it.each([
    ['[![photo.png.good](att://docs/photo.png.good)](att://outer.png)', '[![photo.png](att://docs/photo.png)](att://outer.png)'],
    ['![custom ![photo.png.good](att://docs/photo.png.good)](att://outer.png)', '![custom ![photo.png](att://docs/photo.png)](att://outer.png)'],
    ['[![photo.png.good][p]](att://outer.png)', '[![photo.png.good][p]](att://outer.png)'],
    ['![custom [photo.png.good][p]](att://outer.png)', '![custom [photo.png.good][p]](att://outer.png)'],
  ] as const)('applies nested direct-link edits through real CodeMirror: %s', (usage, rewritten) => {
    const source = `${usage}\n\n[p]: att://docs/photo.png.good`
    const result = replay_content_references(source, {
      attachments: [{ revision: 1, changes: [{ node_id: 1, from: 'att://docs/photo.png.good', to: 'att://docs/photo.png' }] }],
      titles: [], attachment_targets: [], title_targets: [],
    })
    const expected = `${rewritten}\n\n[p]: att://docs/photo.png.good`
    expect(result.markdown).toBe(expected)
    for (let index = 1; index < result.changes.length; index ++)
      expect(result.changes[index - 1]!.to).toBeLessThanOrEqual(result.changes[index]!.from)
    const updated = EditorState.create({ doc: source }).update({ changes: result.changes }).state
    expect(updated.doc.toString()).toBe(expected)
  })
  it('renders the new default filename after declassification and keeps a custom caption', () => {
    const source = '[photo.png.good](att://docs/photo.png.good) ![photo.png.good](att://docs/photo.png.good) ![我写的说明](att://docs/photo.png.good)'
    const next = replay_content_references(source, {
      attachments: [{ revision: 1, changes: [{ node_id: 1, from: 'att://docs/photo.png.good', to: 'att://docs/photo.png' }] }],
      titles: [], attachment_targets: [{ id: 1, name: 'docs/photo.png' }], title_targets: [],
    }).markdown
    const md = create_story_markdown({ story_id: () => 1, attachments: () => [{ file_name: 'docs/photo.png', mime_type: 'image/png', is_image: true, file_size: 1, version: 'v1', url: '/objects/photo' }],
      stories: () => [], static_url: path => path, lqip_max_bytes: 1024, folder_card_openable: () => false })
    const html = md.render(next, { images: [] })
    expect(html).toContain('alt="photo.png"')
    expect(html).toContain('aria-label="预览：photo.png"')
    expect(html).toContain('我写的说明')
    expect(html).not.toContain('photo.png.good')
  })
  it('leaves entity-escaped targets in definitions as prose', () => {
    const source = '[f]\n\n[f]: att://&#97;.txt'
    expect(render(source)).toContain('[f]: att://a.txt')
    expect(render(source)).not.toContain('/objects/a.txt')
    expect(extract_attachment_names(source)).toEqual([])
  })
  it.each([
    '[label](att://a.txt)',
    '> [label](<att://a.txt> "title")',
    '- <div>\n\t[label](att://a.txt)\n\t</div>',
    '<div>\n    [label](att://a.txt)\n</div>',
    '😀 [label](att://a.txt)\r\n',
    'prefix <table><tr><td>[](att://a.txt)</td></tr></table>',
  ])('renders the same attachment that deletion protects and rename follows: %s', (source) => {
    expect(render(source)).toContain('/objects/a.txt')
    expect(extract_attachment_names(source)).toEqual(['a.txt'])
    const next = rename_attachment_references(source, 'a.txt', 'b.txt')
    expect(render(next, 'b.txt')).toContain('/objects/b.txt')
    expect(extract_attachment_names(next)).toEqual(['b.txt'])
  })

  it.each([
    '[label][f] [f][] [f] ![label][f] ![f][] ![f]\n\n[f]: att://a.txt',
    '> [label][f]\n>\n> [f]: att://a.txt',
    '<div>\n[f]: att://a.txt\n[label][f]\n</div>',
    '<carousel>[label][f]</carousel>\n\n[f]: att://a.txt',
    '<good>[label][f]</good>\n\n[f]: att://a.txt',
    '![图注内 [label][f]](/image.png)\n\n[f]: att://a.txt',
    '<table><tr><td>[f] [](att://a.txt)</td></tr></table>\n\n[f]: att://a.txt',
    '```md\n[f]\n```\n\n[f]: att://a.txt',
    '<div>\n    [label][f]\n\n    [f]: att://a.txt\n</div>',
    '[f]\n\n[f]: att://a.txt garbage',
  ])('neither renders nor protects an inactive target: %s', (source) => {
    expect(render(source)).not.toContain('/objects/a.txt')
    expect(extract_attachment_names(source)).toEqual([])
    expect(rename_attachment_references(source, 'a.txt', 'b.txt')).toBe(source)
  })
})
