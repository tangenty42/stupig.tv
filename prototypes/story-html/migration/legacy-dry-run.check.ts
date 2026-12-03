import assert from 'node:assert/strict'

import { test } from 'node:test'
import { parseArchive as parseCurrentArchive } from '@stupig/stml'
import { parseArchive, publicArchive } from '../../../packages/stml/src/core.cutover-20261130.ts'
import { convertLegacyArchive, convertLegacyArchiveToStml } from './legacy-dry-run.ts'

const header = '---\ntitle: 测试档案\n---\n\n'

test('writes legacy scalar values and the ordered label list as YAML', () => {
  const result = convertLegacyArchive([
    '---',
    'title:  题目: 子题  ',
    'label: #置顶   运动 /训练 #顶级 2026 true',
    'time: 2026/3/14 ~ 2026/3/16',
    'desc: 入口 #旧名',
    'cover: ![](att://旧图.jpg)',
    '---',
    '',
    '正文',
  ].join('\r\n'))
  assert.ok(result.source)
  assert.equal(result.publicProjectionVerified, true)
  assert.deepEqual(result.issues, [])
  assert.ok(result.source.includes('labels:\n  - /置顶\n  - 运动\n  - /训练\n  - /顶级\n'))
  const archive = parseArchive(result.source)
  assert.deepEqual(archive.meta, {
    title: '题目: 子题', labels: ['/置顶', '运动', '/训练', '/顶级', '2026', 'true'], time: '2026/3/14 ~ 2026/3/16', desc: '入口 #旧名', cover: 'att://旧图.jpg',
  })
  assert.match(result.source, /<p>正文<\/p>/u)
})

test('blocks legacy slash labels whose meaning would change after conversion', () => {
  for (const labels of ['/置顶', '#顶级 /顶级']) {
    const result = convertLegacyArchive(`---\ntitle: 测试档案\nlabel: ${labels}\n---\n正文`)
    assert.equal(result.source, null)
    assert.deepEqual(result.issues, [{ severity: 'blocked', code: 'legacy-special-label-collision' }])
  }
})

test('blocks duplicate legacy metadata before serializing YAML', () => {
  const result = convertLegacyArchive('---\ntitle: 第一题\ntitle: 第二题\n---\n')
  assert.equal(result.source, null)
  assert.deepEqual(result.issues, [{ severity: 'blocked', code: 'legacy-front-matter' }])
})

test('converts nested destinations and checks confidentiality against legacy source ranges', () => {
  const body = '[[<good>私密 [附件](att://秘密.txt)</good> 公用说明](att://内链.txt)](content://外链?order=1#起点)'
  const result = convertLegacyArchive(header + body)
  assert.equal(result.privateRanges, 1)
  assert.equal(result.publicProjectionVerified, true)
  assert.deepEqual(result.issues, [])
  assert.ok(result.source)
  assert.match(result.source, /<link-card src="content:\/\/外链\?order=1#%E8%B5%B7%E7%82%B9">/u)
  assert.match(result.source, /<good>私密 <link-card src="att:\/\/秘密\.txt">附件<\/link-card><\/good>/u)
  assert.deepEqual(result.references.map(ref => [ref.convertedDestination, ref.private]), [
    ['content://外链?order=1#%E8%B5%B7%E7%82%B9', false], ['att://内链.txt', false], ['att://秘密.txt', true],
  ])
  assert.doesNotMatch(JSON.stringify(publicArchive(parseArchive(result.source))), /私密|秘密/u)
})

test('keeps rich image captions, dedicated player cards, carousel cards, and literal code', () => {
  const result = convertLegacyArchive(header + [
    '![列表<ul><li>甲</li><li>乙</li></ul> [附注](att://规则.txt)](att://封面.png)',
    '![演示](iframe://player.bilibili.com/player.html?aid=1&bvid=2)',
    '<carousel>\n\n![](att://第一.png) ![](att://第二.png)\n\n</carousel>',
    '~~~html\n<good>这里是代码示例</good>\n~~~',
  ].join('\n\n'))
  assert.equal(result.publicProjectionVerified, true)
  assert.equal(result.privateRanges, 0)
  assert.ok(result.source)
  assert.match(result.source, /<div><image-card[^>]*>列表<ul><li>甲<\/li><li>乙<\/li><\/ul> <link-card/u)
  assert.match(result.source, /<iframe-card src="iframe:\/\/player\.bilibili\.com\/player\.html\?aid=1&amp;bvid=2">演示<\/iframe-card>/u)
  assert.match(result.source, /<carousel><image-card.*<\/image-card> <image-card.*<\/image-card><\/carousel>/u)
  const ast = parseArchive(result.source)
  assert.equal(ast.diagnostics.filter(diagnostic => diagnostic.severity === 'error').length, 0)
  assert.match(JSON.stringify(publicArchive(ast)), /这里是代码示例/u)
})

test('converts plain covers and table structure while recording styling gaps', () => {
  const result = convertLegacyArchive('---\ntitle: 测试档案\ncover: ![不再保留的 Alt](图片.png)\n---\n\n'
    + '| A | B |\n| :--- | ---: |\n| one | two |\n| ^^ | three |\n\n| merged ||\n[表题]')
  assert.ok(result.source)
  assert.match(result.source, /^cover: att:\/\/图片\.png$/mu)
  assert.match(result.source, /<caption class="archive-caption-bottom">表题<\/caption>/u)
  assert.match(result.source, /rowspan="2"/u)
  assert.match(result.source, /colspan="2"/u)
  assert.equal(result.source.match(/<tbody>/gu)?.length, 2)
  assert.deepEqual(result.issues, [
    { severity: 'warning', code: 'cover-alt-removed' },
    { severity: 'warning', code: 'table-alignment-preview-style' },
  ])
})

test('uses ordinary text alignment classes only on current STML table cells', () => {
  const body = [
    '| A | B | C |\n| :--- | :---: | ---: |\n| one | two | three |',
    '<table><caption class="archive-caption-bottom">表题</caption><tr><td class="emphasis archive-align-right archive-align-rightish" title="archive-align-left">四</td></tr></table>',
    '<div class="archive-align-left">作者的类</div>',
    '<!-- archive-align-center -->',
    '~~~html\n<td class="archive-align-right">代码示例</td>\n~~~',
  ].join('\n\n')
  const frozen = convertLegacyArchive(header + body)
  assert.ok(frozen.source)
  assert.match(frozen.source, /<th class="archive-align-center">B<\/th>/u)

  const current = convertLegacyArchiveToStml(header + body)
  assert.ok(current.source)
  assert.equal(current.publicProjectionVerified, true)
  assert.match(current.source, /<th class="text-left">A<\/th>/u)
  assert.match(current.source, /<th class="text-center">B<\/th>/u)
  assert.match(current.source, /<th class="text-right">C<\/th>/u)
  assert.match(current.source, /<td class="text-center">two<\/td>/u)
  assert.match(current.source, /<caption class="archive-caption-bottom">表题<\/caption>/u)
  assert.match(current.source, /<td class="emphasis text-right archive-align-rightish" title="archive-align-left">四<\/td>/u)
  assert.match(current.source, /<div class="archive-align-left">/u)
  assert.match(current.source, /<!-- archive-align-center -->/u)
  assert.match(current.source, /&lt;td class=&quot;archive-align-right&quot;&gt;代码示例&lt;\/td&gt;/u)
})

test('blocks ambiguous legacy boundaries and newly actionable raw custom references', () => {
  const malformed = convertLegacyArchive(`${header}<good>没有闭合的部分`)
  assert.equal(malformed.source, null)
  assert.deepEqual(malformed.issues, [{ severity: 'blocked', code: 'legacy-private-boundary' }])

  const raw = convertLegacyArchive(`${header}文本 <a href="att://路径.txt">旧页面不跳转</a>`)
  assert.ok(raw.issues.some(issue => issue.severity === 'blocked' && issue.code === 'raw-html-internal-reference'))
})

test('uses a story card for a legacy archive link without a label', () => {
  const body = [
    '[](content://另一篇?order=1&size=2#起点 "旧提示") [打开](content://另一篇) [ ](content://另一篇)',
    '<good>[](content://机密引用)</good>',
    '~~~html\n<link-card src="content://字面示例"></link-card>\n~~~',
  ].join('\n\n')
  const result = convertLegacyArchiveToStml(header + body)
  assert.ok(result.source)
  assert.deepEqual(result.issues, [])
  assert.equal(result.publicProjectionVerified, true)
  assert.match(result.source, /<story-card src="content:\/\/另一篇\?order=1&amp;size=2#%E8%B5%B7%E7%82%B9" title="旧提示" \/>/u)
  assert.match(result.source, /<link-card src="content:\/\/另一篇">打开<\/link-card> <link-card src="content:\/\/另一篇"> <\/link-card>/u)
  assert.match(result.source, /<good>\s*<p><story-card src="content:\/\/机密引用" \/><\/p>\s*<\/good>/u)
  assert.match(result.source, /&lt;link-card src=&quot;content:\/\/字面示例&quot;&gt;&lt;\/link-card&gt;/u)
  const current = parseCurrentArchive(result.source)
  assert.ok(! current.diagnostics.some(issue => issue.severity === 'error'))
  const visible = publicArchive(current)
  assert.ok(visible)
  assert.doesNotMatch(JSON.stringify(visible), /机密引用/u)

  const raw = convertLegacyArchiveToStml(`${header}<link-card src="content://另一篇"></link-card>`)
  assert.match(raw.source ?? '', /<link-card src="content:\/\/另一篇"><\/link-card>/u)
  assert.ok(raw.issues.some(issue => issue.severity === 'blocked' && issue.code === 'raw-html-internal-reference'))
})
