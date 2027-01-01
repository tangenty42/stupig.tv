import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- The standalone package runs these tests with Node.
import { test } from 'node:test'
import { lintCardSpacing } from './card-spacing.ts'
import { archiveTags, parseArchive } from './core.ts'
import { parseArchiveForEditor } from './editor-archive.ts'

const header = '---\ntitle: 卡片间距\n---\n'
const attachment = '<file-card src="att://文档.txt" />'

function check(body: string) {
  const { nodes } = parseArchive(header + body)
  return lintCardSpacing(nodes, archiveTags)
}

test('requires space at each inline card boundary, including source HTML links and images', () => {
  for (const card of [
    attachment,
    '<link-card src="https://example.test">链接</link-card>',
    '<a href="https://example.test">链接</a>',
    '<img src="att://图.png">',
    '<image-card src="att://图.png">图注</image-card>',
    '<image-card src="att://图.png"><p>图注</p></image-card>',
    '<good>机密</good>',
    '<carousel>轮播</carousel>',
  ]) {
    assert.deepEqual(check(`<p>前${card}后</p>`).map(issue => issue.message.slice(0, 3)), ['卡片前', '卡片后'], card)
    assert.equal(check(`<p>前\t${card}\n后</p>`).length, 0, card)
  }
})

test('accepts fullwidth punctuation, decoded separators, and whole emoji clusters', () => {
  for (const [left, right] of [
    ['前，', '。后'],
    ['&#x3002;', '&emsp;后'],
    ['👩🏽‍🚀', '👨‍👩‍👧‍👦'],
    ['&#x1f469;&#x1f3fd;&#x200d;&#x1f680;', '&#x1f1e8;&#x1f1f3;'],
    ['1️⃣', '🚀'],
  ]) {
    assert.equal(check(`<p>${left}${attachment}${right}</p>`).length, 0, `${left} | ${right}`)
  }
  assert.equal(check(`<p>前,${attachment}.后</p>`).length, 2)
  assert.equal(check(`<p>👩🏽‍${attachment}👩🏽‍词</p>`).length, 2)
  assert.equal(check(`<p>🏳︎${attachment}🏳︎</p>`).length, 2)
})

test('reports one warning for adjacent cards and places warnings at the common wrapper boundary', () => {
  const body = `<p><em>甲</em><strong>${attachment}</strong><span><good>乙</good></span></p>`
  const issues = check(body)
  assert.deepEqual(issues.map(issue => issue.from - header.length), [body.indexOf('<strong>'), body.indexOf('<span>')])
  assert.match(issues[1]!.message, /^卡片之间/)
  assert.equal(check(`<div>${attachment}${attachment}</div>`).length, 1)
})

test('checks captions and private contents, including when the outer card is a block', () => {
  const body = `<p>前</p><good><p>机密${attachment}后</p></good><p>后</p>`
  assert.equal(check(body).length, 2)
  assert.equal(check(`<p><good>${attachment}</good></p>`).length, 0)
  assert.equal(check(`<image-card src="att://图片.png">图注${attachment}</image-card>`).length, 1)
  assert.equal(check(`<p>前<br>${attachment}<br>后</p>`).length, 0)
  assert.equal(check('<p>前</p><iframe src="https://player.bilibili.com/player.html"></iframe><p>后</p>').length, 0)
  assert.equal(check(`<p>前</p><iframe-card src="https://player.bilibili.com/player.html">视频 ${attachment}</iframe-card><p>后</p>`).length, 0)
  assert.equal(check(`<iframe-card src="https://player.bilibili.com/player.html">视频${attachment}</iframe-card>`).length, 1)
})

function editorInlineGaps(body: string) {
  const archive = parseArchiveForEditor(header + body)
  assert.ok(archive.structureValid, JSON.stringify(archive.diagnostics))
  return archive.diagnostics.filter(issue => issue.message.startsWith('行内元素'))
}

test('applies the card exemptions to the outside of supported inline elements', () => {
  for (const tag of ['code', 'strong', 'em', 'b', 'i', 'del', 'kbd']) {
    const inline = `<${tag}>词</${tag}>`
    assert.equal(editorInlineGaps(`<p>前${inline}后</p>`).length, 2, tag)
    assert.equal(editorInlineGaps(`<p>前，${inline}&#x3002;后</p>`).length, 0, tag)
    assert.equal(editorInlineGaps(`<p>👩🏽‍🚀${inline}&#x1F1E8;&#x1F1F3;</p>`).length, 0, tag)
    assert.equal(editorInlineGaps(`<p>前\t${inline}\n后</p>`).length, 0, tag)
    assert.equal(editorInlineGaps(`<p>👩🏽‍${inline}.</p>`).length, 2, tag)
  }
})

test('checks the rendered punctuation or emoji at each edge of inline formatting', () => {
  assert.deepEqual(editorInlineGaps('<p>甲<strong>（乙）</strong>丙</p>'), [])
  assert.deepEqual(editorInlineGaps('<p>甲<em><strong>&#x1F1E8;&#x1F1F3;乙。</strong></em>丙</p>'), [])
  assert.deepEqual(editorInlineGaps('<p><strong>甲。</strong><em>乙</em></p>'), [])
  assert.deepEqual(editorInlineGaps('<p><em><strong>甲。</strong> </em>乙</p>'), [])
  assert.equal(editorInlineGaps('<p>甲<strong>乙。</strong>丙</p>').length, 1)
  assert.equal(editorInlineGaps('<p><code>甲。</code>乙</p>').length, 1)
})

test('exempts span without hiding a checked element at its edge', () => {
  assert.deepEqual(editorInlineGaps('<p>前<span class="accent">词</span>后</p>'), [])
  const body = '<p>前<span><code>x</code></span>后</p>'
  assert.deepEqual(editorInlineGaps(body).map(issue => issue.from - header.length), [body.indexOf('<span>'), body.indexOf('后')])
})

test('lets decorated scripts attach to their base even when the base itself is checked', () => {
  const body = '<p>H<sub><i>2</i></sub>O，<code>x</code><sup><em>2</em></sup></p>'
  assert.deepEqual(editorInlineGaps(body), [])
  const nested = '<p>H<sub>前<i>2</i>后</sub>O</p>'
  assert.deepEqual(editorInlineGaps(nested).map(issue => issue.from - header.length), [nested.indexOf('<i>'), nested.indexOf('后')])
})

test('reports one shared boundary for adjacent inline elements and cards', () => {
  const body = `<p>前<em><strong>甲</strong></em>${attachment}<kbd>乙</kbd>后</p>`
  const issues = editorInlineGaps(body)
  assert.deepEqual(issues.map(issue => issue.from - header.length), [body.indexOf('<em>'), body.indexOf(attachment), body.indexOf('<kbd>'), body.indexOf('后')])
  assert.deepEqual(issues.map(issue => issue.message.slice('行内元素'.length).split('应')[0]), ['前', '之间', '之间', '后'])
})

test('treats ruby as a single boundary and skips invisible structural tags', () => {
  const ruby = '<ruby>字<rp>（</rp><rt><i>zi</i></rt><rp>）</rp></ruby>'
  const body = `<p>前${ruby}后</p>`
  assert.deepEqual(editorInlineGaps(body).map(issue => issue.from - header.length), [body.indexOf('<ruby>'), body.indexOf('后')])
  assert.deepEqual(editorInlineGaps('<p>前<br><strong>词</strong><br>后<wbr>续</p>'), [])
  assert.deepEqual(editorInlineGaps('<video><source src="/video.mp4"><source src="/video.webm"></video>'), [])
  assert.deepEqual(editorInlineGaps('<pre><code>\n  text &lt;b&gt;x&lt;/b&gt;\n</code></pre>'), [])
})
