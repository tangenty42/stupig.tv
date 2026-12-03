import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- The standalone package runs these tests with Node.
import { test } from 'node:test'
import { parseArchive } from './core.ts'

const header = '---\ntitle: 样例\n---\n'

function layoutIssues(source: string) {
  return parseArchive(source).diagnostics.filter(issue => issue.source === 'format' && issue.message.includes('首尾标签'))
}

test('multiline content requires separate opening and closing lines even when both tags were inline', () => {
  const source = `${header}<p>111\n  <a href="https://example.com/outer"><link-card src="https://example.com/inner">内层链接</link-card></a>\n  111</p>`
  const [issue, extra] = layoutIssues(source)
  assert.equal(extra, undefined)
  assert.equal(issue?.message, '<p> 的多行内容须与首尾标签分行')
  assert.equal(issue?.severity, 'warning')
  assert.deepEqual(issue?.fix, [
    { from: source.indexOf('111'), to: source.indexOf('111'), insert: '\n  ' },
    { from: source.lastIndexOf('</p>'), to: source.lastIndexOf('</p>'), insert: '\n' },
  ])
})

test('single-line content compacts either separated edge, including multiple wrapper tags', () => {
  const source = `${header}<div>\r\n  <p><em>甲</em></p>\r\n</div>\r\n<p>乙\r\n</p>\r\n<p>\r\n  丙</p>\r\n<p></p>\r\n<p>\r\n</p>`
  const issues = layoutIssues(source)
  assert.deepEqual(issues.map(issue => issue.message), [
    '<div> 的单行内容须与首尾标签同行',
    '<p> 的单行内容须与首尾标签同行',
    '<p> 的单行内容须与首尾标签同行',
  ])
  const edits = issues.flatMap(issue => issue.fix ?? []).sort((left, right) => right.from - left.from)
  const formatted = edits.reduce((text, { from, to, insert }) => text.slice(0, from) + insert + text.slice(to), source)
  assert.equal(formatted, `${header}<div><p><em>甲</em></p></div>\r\n<p>乙</p>\r\n<p>丙</p>\r\n<p></p>\r\n<p>\r\n</p>`)
})

test('supports joined and split pre/code wrappers and preserves extra blank code lines', () => {
  const examples = [
    '<pre><code>一</code></pre>',
    '<pre><code>\n  一\n  二\n</code></pre>',
    '<pre>\n  <code>\n    一\n    二\n  </code>\n</pre>',
    '<pre><code>\n\n  一\n\n</code></pre>',
  ]
  for (const source of examples)
    assert.deepEqual(layoutIssues(header + source), [])
  const broken = `${header}<pre><code>一\n  二</code></pre>\n\n<pre><code>\n  一\n</code></pre>`
  const issues = layoutIssues(broken)
  assert.deepEqual(issues.map(issue => issue.message), [
    '<pre> 的多行内容须与首尾标签分行',
    '<pre> 的单行内容须与首尾标签同行',
  ])
  assert.equal(issues[0]?.fix?.length, 3)
  assert.equal(issues[1]?.fix?.length, 2)
})

test('uses authored lines and keeps comments as content and group boundaries', () => {
  const source = `${header}<div title="第一行\n第二行">甲</div>\n<p>首行&#10;次行</p>\n<div><!-- 一行注释 --><p>正文</p>\n</div>`
  const issues = layoutIssues(source)
  assert.deepEqual(issues.map(issue => issue.message), ['<div> 的单行内容须与首尾标签同行'])
})

test('warns before changing a shared exterior line, custom styles or private placeholder layout', () => {
  const source = `${header}<p>甲<em>\n  一\n  二\n</em>乙</p>\n\n<good>\n  机密\n</good><p>公开</p>\n\n<p class="keeps-layout">\n  单行\n</p>`
  const issues = layoutIssues(source)
  assert.deepEqual(issues.map(({ message, fix }) => [message, !! fix]), [
    ['<p> 的多行内容须与首尾标签分行', true],
    ['<em> 的多行内容须与首尾标签分行', false],
    ['<good> 的单行内容须与首尾标签同行', false],
    ['<p> 的单行内容须与首尾标签同行', false],
  ])
})
