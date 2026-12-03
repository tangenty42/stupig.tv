import { Text } from '@codemirror/state'
import { private_cover_error_message } from '@shared/content-markdown'
import { expect, it } from 'vitest'
import { build_diagnostics, diagnostics_to_items, story_lint_config } from './lint'

const limits = { titleMaxLength: 100, labelMaxBytes: 100, descMaxBytes: 100, coverMaxBytes: 100, markdownMaxBytes: 10000 }
const config = story_lint_config(limits, [], null)

it('reports body spacing warnings at editor offsets and skips front matter in a CRLF document', () => {
  const private_chip = '<good>标记</good>'
  const lines = ['---', 'title: 前**标题**后', '---', '', '😀前`代码`后', `前${private_chip} 🙂`]
  const doc = Text.of(lines)
  const warnings = build_diagnostics(lines.join('\r\n'), doc, config).filter(item => item.source === 'inline-spacing')
  const from = doc.line(5).from + '😀前'.length
  const chip_from = doc.line(6).from + '前'.length
  const space_from = chip_from + private_chip.length
  expect(warnings).toEqual([
    expect.objectContaining({ from, to: from + '`代码`'.length, severity: 'warning' }),
    expect.objectContaining({ from: chip_from, to: space_from, severity: 'warning' }),
    expect.objectContaining({ from: space_from, to: space_from + 1, severity: 'warning', message: '此处有多余空格' }),
  ])
  expect(diagnostics_to_items(warnings, doc)).toEqual([
    expect.objectContaining({ from, line: 5, severity: 'warning' }),
    expect.objectContaining({ from: chip_from, line: 6, severity: 'warning' }),
    expect.objectContaining({ from: space_from, line: 6, severity: 'warning' }),
  ])
})

it('groups story and attachment diagnostics under outer-refs', () => {
  const source = [
    '---',
    'title: 测试',
    'time: 2026/1/1',
    '---',
    '[](content://不存在)',
    '[](att://missing.png)',
  ].join('\n')
  const doc = Text.of(source.split('\n'))
  const diagnostics = build_diagnostics(source, doc, config)
  for (const message of ['档案『不存在』不可引用', '附件『missing.png』不存在']) {
    expect(diagnostics).toContainEqual(expect.objectContaining({ source: 'outer-refs', severity: 'warning', message }))
  }
})

it('leaves ordinary brackets and old definitions out of reference and spacing diagnostics', () => {
  const source = '---\ntitle: 测试\n---\n\n[example][missing] ![other][]\n[ here ][retired]\n\n[retired]: #\n[unused]: att://missing.png\n\n[ direct ](#)'
  const diagnostics = build_diagnostics(source, Text.of(source.split('\n')), config)
  expect(diagnostics.filter(item => item.from < source.indexOf('[ direct ]') && ['MD039', 'MD042', 'MD051', 'MD052', 'MD053', 'MD054', 'MD059', 'outer-refs', 'inline-spacing'].includes(item.source ?? ''))).toEqual([])
  expect(diagnostics).toContainEqual(expect.objectContaining({ source: 'MD039' }))
  expect(diagnostics).toContainEqual(expect.objectContaining({ source: 'MD042' }))
})

const photo = { mime_type: 'image/png', file_size: 1024, version: 'v1', is_image: true, url: null }
const cover_config = story_lint_config(limits, [], 1, [
  { ... photo, file_name: 'Portrait.png.good', is_private: true },
  { ... photo, file_name: 'Vault.good/É.png', is_private: true },
  { ... photo, file_name: 'Vault.good/Public.png.good', is_private: true },
  { ... photo, file_name: 'Vault.good/Public.png', is_private: false, is_redaction: true, url: '/api/links/attachments/1' },
])

function cover_document(cover: string) {
  return `---\ntitle: 测试\ncover: ${cover}\n---\n\n![正文插图](att://Vault.good/É.png)\n`
}

it.each(['![封面](ATT://portrait.PNG.good)', '![封面](att://vault.GOOD/E%CC%81.PNG)', 'Vault.good/É.png'])('flags a private attachment on the cover line: %s', (cover) => {
  const source = cover_document(cover)
  const doc = Text.of(source.split('\n'))
  const errors = build_diagnostics(source, doc, cover_config).filter(item => item.severity === 'error')
  expect(errors).toEqual([expect.objectContaining({ from: doc.line(3).from, to: doc.line(3).to, source: 'front-matter', message: private_cover_error_message })])
})

it.each(['![封面](att://Vault.good/Public.png)', '![封面](https://example.org/Portrait.png.good)'])('accepts public redactions and external images as covers: %s', (cover) => {
  const source = cover_document(cover)
  const doc = Text.of(source.split('\n'))
  expect(build_diagnostics(source, doc, cover_config).filter(item => item.severity === 'error')).toEqual([])
})

function html_diagnostics(body: string) {
  const source = `---\ntitle: 测试\ntime: 2026/1/1\n---\n${body}`
  const doc = Text.of(source.split('\n'))
  return build_diagnostics(source, doc, config).filter(item => item.source === 'html' || item.source === 'carousel')
}

it('accepts inline carousels and attributes, and checks their closing tags', () => {
  expect(html_diagnostics('前文 <carousel id="x" title="a > b">**正文**</carousel> 后文')).toEqual([])
  expect(html_diagnostics('前文 <carousel id="x">正文</div> 后文')).toEqual([
    expect.objectContaining({ source: 'html', severity: 'error', message: '闭合标签 </div> 与 <carousel> 不匹配，应为 </carousel>' }),
  ])
})

it('allows normal Markdown and nesting, and ignores fenced code examples', () => {
  const body = [
    '<carousel>',
    '普通 **文字** [链接][item] ![图][item]',
    '',
    '- 列表',
    '',
    '> 引用',
    '',
    '| A | B |',
    '| --- | --- |',
    '| a | b |',
    '',
    '<carousel>',
    '```md',
    '<carousel id="x">',
    '正文',
    '</carousel>',
    '```',
    '</carousel>',
    '</carousel>',
    '',
    '[item]: https://example.com',
  ].join('\n')
  expect(html_diagnostics(body)).toEqual([])
})
