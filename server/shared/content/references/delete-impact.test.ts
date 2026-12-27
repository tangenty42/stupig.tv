import { expect, it } from 'vitest'
import { find_draft_attachment_delete_references } from './delete-impact'

it.each(['story', 'legal'] as const)('checks %s draft attachments by identity, including folder contents', (kind) => {
  const source = '---\ntitle: 文档\n---\n<file-card src="att-id://42" />\n<link-card src="att-id://43"></link-card>'
  const nodes = [
    { id: 42, path: 'docs/file.txt', kind: 'file' },
    { id: 43, path: 'docs', kind: 'folder' },
  ]
  expect(find_draft_attachment_delete_references(source, [{ path: 'docs/file.txt', kind: 'file' }], nodes, kind)).toEqual([
    { target: 'docs/file.txt', line: 4, context: 'directory', effect: 'missing' },
    { target: 'docs', line: 5, context: 'directory', effect: 'contents' },
  ])
})

it('counts a protected original in the body but excludes its unusable cover', () => {
  const source = '---\ntitle: 记录\ncover: att-id://7\n---\n<image-card src="att-id://7" />'
  const node = { id: 7, path: 'photo.gif', kind: 'file' as const, attachment: { mime_type: 'image/gif', original_only: true } }
  expect(find_draft_attachment_delete_references(source, [node], [node], 'story')).toEqual([
    { target: node.path, line: 5, context: 'media', effect: 'missing' },
  ])
})

it('tracks the cover and cards by ID while ignoring native attributes, literal text and repeated uses on one line', () => {
  const source = [
    '---', 'title: 档案', 'cover: "att-id://7"', '---',
    '<p><a href="att-id://7">附件</a><img src="att-id://7"></p>',
    '<video poster="att-id://7"></video>',
    '<p><code>att-id://7</code><link-card src="story-id://7">另一篇</link-card></p>',
    '<carousel>',
    '  <image-card src="att-id://7" /><file-card src="att-id://7" />',
    '</carousel>',
  ].join('\r\n')
  const nodes = [{ id: 7, path: 'DOCS/E\u0301.PNG', kind: 'file' }]
  expect(find_draft_attachment_delete_references(source, [{ path: 'docs/é.png', kind: 'file' }], nodes, 'story')).toEqual([
    { target: nodes[0]!.path, line: 3, context: 'cover', effect: 'missing' },
    { target: nodes[0]!.path, line: 9, context: 'media', effect: 'missing' },
  ])
})

it('distinguishes a deleted folder and its descendants from its parent and similarly named siblings', () => {
  const nodes = [
    { id: 1, path: 'a', kind: 'folder' },
    { id: 2, path: 'a/b', kind: 'folder' },
    { id: 3, path: 'a/b/photo.png', kind: 'file' },
    { id: 4, path: 'a/bc', kind: 'folder' },
  ]
  const source = [
    '<file-card src="att-id://1" />',
    '<link-card src="att-id://1">目录链接</link-card>',
    '<carousel>',
    '  <file-card src="att-id://2" />',
    '  <image-card src="att-id://3" />',
    '  <file-card src="att-id://4" />',
    '</carousel>',
  ].join('\n')
  expect(find_draft_attachment_delete_references(source, [{ path: 'A/B', kind: 'folder' }], nodes, 'story')).toEqual([
    { target: 'a', line: 1, context: 'directory', effect: 'contents' },
    { target: 'a/b', line: 4, context: 'directory', effect: 'missing' },
    { target: 'a/b/photo.png', line: 5, context: 'media', effect: 'missing' },
  ])
})

it('reports full and public references when deleting a redaction, but only full references when deleting the private file', () => {
  const source = '<image-card src="att-id://11" />\n<image-card src="att-id://12" />'
  const nodes = [
    { id: 11, path: 'photo.png.good', kind: 'file', attachment: { mime_type: 'image/png', is_private: true } },
    { id: 12, path: 'photo.png', kind: 'file' },
  ]
  const full = { target: 'photo.png.good', line: 1, context: 'media', effect: 'missing' }
  const redaction = { target: 'photo.png', line: 2, context: 'media', effect: 'missing' }
  expect(find_draft_attachment_delete_references(source, [{ path: 'photo.png', kind: 'file', redaction_of: 'photo.png.good' }], nodes, 'story'))
    .toEqual([full, redaction])
  expect(find_draft_attachment_delete_references(source, [{ path: 'photo.png.good', kind: 'file' }], nodes, 'story'))
    .toEqual([full])
})

it.each(['story', 'legal'] as const)('skips invalid draft targets but keeps valid %s references to the same node', (kind) => {
  const nodes = [{ id: 7, path: 'docs', kind: 'folder' }, { id: 8, path: 'docs/a.txt', kind: 'file' }]
  const source = [
    '---', 'title: 例', 'cover: att-id://7', '---',
    '<image-card src="att-id://7" />',
    '<image-card src="att-id://8" />',
    '<file-card src="att-id://7" />',
    '<link-card src="att-id://7">目录</link-card>',
    '<file-card src="att-id://8" src="att-id://7" />',
    '<file-card src="att-id://8" />',
  ].join('\n')
  const found = find_draft_attachment_delete_references(source, [{ kind: 'folder', path: 'docs' }], nodes, kind)
  expect(found.find(item => item.line === 9)?.target).toBe('docs/a.txt')
  expect(found.map(item => item.line)).toEqual(kind === 'legal' ? [7, 9, 10] : [7, 8, 9, 10])
})
