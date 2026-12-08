import { extract_attachment_names, rename_attachment_references } from '@shared/content-markdown'
import { describe, expect, it } from 'vitest'
import { create_story_markdown } from './index'

// Keep the browser renderer integration in the app project. Shared/server
// suites must not pull DOM-dependent renderer modules into their type graph.
function render(source: string, name = 'a.txt') {
  const md = create_story_markdown({ story_id: () => 1, attachments: () => [{ file_name: name, mime_type: 'text/plain', is_image: false, file_size: 1, version: 'v1', url: `/objects/${name}` }], stories: () => [], static_url: path => path, lqip_max_bytes: 1024, folder_card_openable: () => false })
  return md.render(source, { images: [] })
}

describe('rendered references and business dependencies agree', () => {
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
