import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- The standalone package runs these tests with Node.
import { test } from 'node:test'
import { parseArchive } from './core.ts'
import { lintBareParagraphs } from './paragraph-lint.ts'

const header = '---\ntitle: 测试\n---\n'

function issues(body: string) {
  const source = header + body
  return lintBareParagraphs(source, parseArchive(source)).map(({ from, to, fix, severity }) => ({
    content: source.slice(from, to),
    severity,
    fix: fix?.map(edit => [edit.from - from, edit.to - from, edit.insert]),
  }))
}

function contentIssues(body: string) {
  return issues(body).map(issue => issue.content)
}

test('identifies bare text and inline tags as one warning for each physical paragraph', () => {
  const paragraphs = ['甲 <strong>乙</strong>\r\n丙', '&nbsp; 丁 <br> 戊', '己']
  const body = `${paragraphs[0]}\r\n \t\r\n${paragraphs[1]}\r\n<h2>标题</h2>${paragraphs[2]}`
  assert.deepEqual(issues(body), paragraphs.map(content => ({
    content,
    severity: 'warning',
    fix: [[0, 0, '<p>'], [content.length, content.length, '</p>']],
  })))
})

test('uses only line breaks between inline siblings and keeps comments and entities between them', () => {
  const body = '甲\n<!-- 注释\n\n保留 -->\n<strong title="内部\n\n换行">乙\n\n丙</strong>&#10;丁\n\n戊'
  assert.deepEqual(contentIssues(body), [body.slice(0, - 3), '戊'])
  assert.deepEqual(contentIssues('<!-- 注释内\n\n的空行 -->\n\n \t'), [])
})

test('offers to wrap standalone inline cards and inline good as ordinary paragraphs', () => {
  const cards = '<file-card src="att://附件.txt" /> <image-card src="att://示意图.png" />'
  const media = '<iframe-card src="https://player.bilibili.com/player.html?aid=1" />'
  const link = '<link-card src="/details" />'
  const multilineGood = '<good>机密第一行\n机密第二行</good>'
  const groups = [`甲\n${cards}\n乙 <good>机密</good> 丙`, `${media}\n${link}`, multilineGood, '<good></good>']
  assert.deepEqual(issues(groups.join('\n\n')), groups.map(content => ({
    content,
    severity: 'warning',
    fix: [[0, 0, '<p>'], [content.length, content.length, '</p>']],
  })))
  assert.deepEqual(contentIssues(`<div>${cards}</div>`), [cards])
})

test('treats cards with block captions as inline without changing standalone good or carousel', () => {
  const card = '<iframe-card src="https://player.bilibili.com/player.html?aid=1"><p>图注</p></iframe-card>'
  const blocks = `<good><p>整块机密</p></good>\n\n${card}\n\n<carousel>原样</carousel>`
  assert.deepEqual(contentIssues(blocks), [card])
  assert.deepEqual(contentIssues(`<div>查看 ${card} 详情</div>`), [`查看 ${card} 详情`])
  assert.deepEqual(contentIssues(`<good>${card}</good>`), [`<good>${card}</good>`])
  assert.deepEqual(contentIssues(`<p>${card}</p>`), [])
})

test('treats an existing slot or tight list item as a content boundary', () => {
  const body = '<details><summary>小标题</summary>正文</details>\n<ul><li>甲 <em>乙</em><ul><li>丙</li></ul></li><li>丁\n\n戊</li><li><p>己</p>庚</li></ul>\n<table><tbody><tr><td>辛</td><td>壬</td></tr></tbody></table>\n<figure><figcaption>图注</figcaption></figure>\n<file-card src="att://附件.txt">说明</file-card>\n<pre><code>字面内容</code></pre>'
  assert.deepEqual(contentIssues(body), ['正文', '丁', '戊', '庚', '<file-card src="att://附件.txt">说明</file-card>'])
})

test('offers to wrap standalone markers and prose under class attributes', () => {
  const markers = '<br> <span id="marker"></span>'
  const body = `<blockquote class="markdown-alert-note">标题</blockquote>\n<div class="whitespace-pre"><section>原文</section></div>\n\n${markers}`
  assert.deepEqual(issues(body), ['标题', '原文', markers].map(content => ({
    content,
    severity: 'warning',
    fix: [[0, 0, '<p>'], [content.length, content.length, '</p>']],
  })))
  const inlineGood = '<good>机密</good>'
  assert.deepEqual(issues(`<p>甲</p>${inlineGood}<p>乙</p>`), [{ content: inlineGood, severity: 'warning', fix: [[0, 0, '<p>'], [inlineGood.length, inlineGood.length, '</p>']] }])
  assert.deepEqual(issues('<div>未闭合'), [])
})
