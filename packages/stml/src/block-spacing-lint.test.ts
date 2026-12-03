import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- The standalone package runs these tests with Node.
import { test } from 'node:test'
import { lintBlockSpacing } from './block-spacing-lint.ts'
import { parseArchive } from './core.ts'

const header = '---\ntitle: 块级空行\n---\n'

function issues(body: string, prefix = header) {
  const source = prefix + body
  const archive = parseArchive(source)
  assert.ok(archive.structureValid, JSON.stringify(archive.diagnostics))
  return lintBlockSpacing(source, archive).map(issue => [source.slice(issue.from, issue.to), issue.message, issue.severity, issue.fix?.map(({ from, to, insert }) => [source.slice(from, to), insert])])
}

test('reports one format warning per missing blank line between blocks or surrounding text', () => {
  assert.deepEqual(issues('正文\n<p>甲</p>\n<p>乙</p>\n结尾'), [
    ['<p>', '块级元素 <p> 前须留空行', 'warning', [['\n', '\n\n']]],
    ['<p>', '块级元素 <p> 前须留空行', 'warning', [['\n', '\n\n']]],
    ['</p>', '块级元素 <p> 后须留空行', 'warning', [['\n', '\n\n']]],
  ])
  assert.deepEqual(issues('<div><p>甲</p><p>乙</p></div>'), [
    ['<p>', '块级元素 <p> 前须留空行', 'warning', [['', '\n\n  ']]],
  ])
})

test('accepts direct parent and body boundaries and actual blank lines', () => {
  for (const newline of ['\n', '\r\n', '\r']) {
    const body = '<div><p>甲</p></div>\n \t\n<div>\n  <p>乙</p>\n</div>'.replaceAll('\n', newline)
    assert.deepEqual(issues(body, newline === '\r' ? header : header.replaceAll('\n', newline)), [])
  }
  assert.deepEqual(issues('<p>甲</p>\r\n<p>乙</p>', header.replaceAll('\n', '\r\n')).map(([tag]) => tag), ['<p>'])
})

test('requires a single line break between adjacent list items and table cells', () => {
  for (const newline of ['\n', '\r\n', '\r']) {
    assert.deepEqual(issues(`<ul><li>甲</li>${newline}<li>乙</li></ul>`), [])
    assert.deepEqual(issues(`<table><tr><th>甲</th>${newline}<td>乙</td></tr></table>`), [])
  }
  assert.deepEqual(issues('<ol><li>甲</li><li>乙</li></ol>'), [
    ['<li>', '块级元素 <li> 前须换行', 'warning', [['', '\n  ']]],
  ])
  assert.deepEqual(issues('<table><tr><td>甲</td><!-- 注释\n内部 --><th>乙</th></tr></table>'), [
    ['<th>', '块级元素 <th> 前须换行', 'warning', [['', '\n    ']]],
  ])
})

test('still requires blank lines between rows and between paragraphs within a list item or cell', () => {
  const body = '<ul><li><p>甲</p>\n<p>乙</p></li></ul>\n\n<table><tr><th>表头</th></tr>\n<tr><td><p>丙</p>\n<p>丁</p></td></tr></table>'
  assert.deepEqual(issues(body).map(([tag, message]) => [tag, message]), [
    ['<p>', '块级元素 <p> 前须留空行'],
    ['<tr>', '块级元素 <tr> 前须留空行'],
    ['<p>', '块级元素 <p> 前须留空行'],
  ])
})

test('uses authored source boundaries while ignoring comment bodies and attributes', () => {
  const body = '<p title="含有\n\n空行">甲</p>\n<!-- 注释里\n\n也是空行 -->\n<p>乙</p>'
  assert.deepEqual(issues(body).map(([tag]) => tag), ['<p>'])
  assert.deepEqual(issues(body.replace('-->\n<p>', '-->\n\n<p>')), [])
  assert.deepEqual(issues('<div><!-- 注释 --><p>首个内容</p><!-- 注释 --></div>'), [])
  assert.deepEqual(issues('<p>甲</p>&#10;&#10;<p>乙</p>').map(([tag]) => tag), ['</p>', '<p>'])
})

test('marks the fixable gap when a multiline comment takes it off the closing tag line', () => {
  const source = `${header}<p>甲</p><!-- 注释\n末行 -->  乙`
  const [warning, other] = lintBlockSpacing(source, parseArchive(source))
  const from = source.indexOf('  乙')
  assert.equal(other, undefined)
  assert.equal(warning?.message, '块级元素 <p> 后须留空行')
  assert.equal(warning?.from, from)
  assert.equal(warning?.to, from + 2)
  assert.deepEqual(warning?.fix, [{ from, to: from + 2, insert: '\n\n' }])
})

test('watches block-shaped containers while leaving inline wrappers and literal code alone', () => {
  const inline = '<p>正文 <good>密文</good> <carousel>轮播</carousel> 与 <image-card src="att://图.png"></image-card></p>'
  assert.deepEqual(issues(inline), [])
  assert.deepEqual(issues(`${inline}\n<good>独占行</good>\n<carousel>独立轮播</carousel>\n<hr>`).map(([tag]) => tag), ['</p>', '<carousel>', '<hr>'])
  assert.deepEqual(issues('甲\n<good>机密</good>\n<iframe-card src="https://player.bilibili.com/player.html?aid=1" />\n乙'), [])
  assert.deepEqual(issues('甲\n<good><p>块状内容</p></good>').map(([tag]) => tag), ['<good>'])
  assert.deepEqual(issues('<image-card src="att://图.png"><p>块状图注</p></image-card>\n<p>正文</p>').map(([tag]) => tag), ['<p>'])
  assert.deepEqual(issues('<div><pre><code>\n    &lt;p&gt;字面源码&lt;/p&gt;\n  </code></pre></div>'), [])
})

test('waits for a structurally valid body before checking sibling spacing', () => {
  const source = `${header}<p>甲</p>\n<div>未闭合`
  assert.deepEqual(lintBlockSpacing(source, parseArchive(source)), [])
})
