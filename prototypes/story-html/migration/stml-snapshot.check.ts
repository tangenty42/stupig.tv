import type { ArchiveSnapshot } from './archive-snapshot.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseArchive, publicArchive } from '../src/core.ts'
import { assessStmlSnapshot, normalizeLegacyImageCaptions } from './stml-snapshot.ts'

const invalidCaption = '  ![<ul><li>第一项</li><li>第二项](att://样图.png)</li></ul>'
const fixedCaption = '  ![<ul><li>第一项</li><li>第二项</li></ul>](att://样图.png)'
const header = '---\ntitle: 转换测试\n---\n\n'

test('repairs a misplaced caption list close and leaves literal and protected source intact', () => {
  const untouched = [
    `\`\`\`md\n${invalidCaption}\n\`\`\``,
    `  ${invalidCaption}`,
    `<pre>\n${invalidCaption}\n</pre>`,
    `<!--\n${invalidCaption}\n-->`,
    invalidCaption.replace('<ul>', '<ol>'),
  ].join('\n\n')
  const prefix = `<carousel>\n\n${invalidCaption}\n\n</carousel>\n\n`
  const markdown = header + prefix + untouched
  assert.deepEqual(normalizeLegacyImageCaptions(markdown), { markdown: header + prefix.replace(invalidCaption, fixedCaption) + untouched, repaired: 1 })
  for (const excluded of [`${header}<!-- THIS IS A GOOD DOCUMENT -->\n\n${prefix}`, header.replace('---\n\n', 'labels:\n  - test\n---\n\n') + prefix])
    assert.deepEqual(normalizeLegacyImageCaptions(excluded), { markdown: excluded, repaired: 0 })
})

test('audits final STML with summary cards, image lists and HTTPS players before storing a candidate', () => {
  const markdown = header + [
    `<carousel>\n\n${invalidCaption}\n\n</carousel>`,
    '[](content://另一篇) [带文字](content://另一篇)',
    '![视频](iframe://player.bilibili.com/player.html?aid=1&bvid=2)',
    '<good>机密示例</good>',
  ].join('\n\n')
  const snapshot: ArchiveSnapshot = {
    readAt: '',
    published: [
      { id: '12', title: '转换测试', markdown, cover: '', cover_label: '', label: '', revision: 1 },
      { id: '13', title: '另一篇', markdown: '---\ntitle: 另一篇\n---\n\n公开示例', cover: '', cover_label: '', label: '', revision: 1 },
    ],
    drafts: [],
    attachments: [{ id: '1', story_id: '12', file_name: '样图.png', parent_id: '0', is_folder: 0, is_private: 0 }],
  }
  const unchanged = structuredClone(snapshot)
  const candidates = new Map<string, string>()
  const report = assessStmlSnapshot(snapshot, candidates, true)
  assert.deepEqual(snapshot, unchanged)
  assert.deepEqual(report.changes, { imageCaptionLists: 1, storyCards: 1, playerUrls: 1 })
  assert.deepEqual(report.documents.flatMap(row => row.findings.filter(issue => issue.severity === 'blocked')), [])
  const source = candidates.get('published:12')
  assert.ok(source)
  assert.match(source, /<image-card src="att:\/\/样图\.png"><ul><li>第一项<\/li><li>第二项<\/li><\/ul><\/image-card>/u)
  assert.match(source, /<story-card src="content:\/\/另一篇" \/> <link-card src="content:\/\/另一篇">带文字<\/link-card>/u)
  assert.match(source, /src="https:\/\/player\.bilibili\.com\/player\.html\?aid=1&amp;bvid=2"/u)
  const visible = publicArchive(parseArchive(source))
  assert.ok(visible)
  assert.doesNotMatch(JSON.stringify(visible), /机密示例/u)
})
