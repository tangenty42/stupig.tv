import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- The standalone package runs these tests with Node.
import { test } from 'node:test'
import { archiveHtmlParser } from './core.ts'
import { lintTagSyntax } from './tag-syntax-lint.ts'

const header = '---\r\ntitle: 样例\r\n---\r\n'

function issues(body: string) {
  return lintTagSyntax(header + body, archiveHtmlParser.parse(body), header.length)
}

test('accepts canonical tags and preserves literal text inside attribute values', () => {
  const body = '<video controls muted="" title="A  B > C"></video><file-card src="att://A B.pdf" /><br><br />'
  assert.deepEqual(issues(body), [])
})

test('reports case, excess and missing gaps, and noncanonical value quotes at their source ranges', () => {
  const body = `<DIV\tTITLE = 'A  B'id=foo  >x</DIV   ><file-card src="att://A.pdf"/>`
  const source = header + body
  const diagnostics = issues(body)
  assert.ok(diagnostics.every(issue => issue.from >= header.length && issue.source === 'format' && issue.severity === 'warning'))
  assert.ok(diagnostics.slice(0, - 1).every(issue => ! issue.fix))
  assert.deepEqual(diagnostics.map(issue => [source.slice(issue.from, issue.to), issue.message]), [
    ['DIV', '标签名称必须小写'],
    ['\t', '属性前必须恰好有一个空格'],
    ['TITLE', '属性名称必须小写'],
    [' ', '属性等号前不能有空白'],
    [' ', '属性等号后不能有空白'],
    ['\'A  B\'', '属性值必须用双引号包起来'],
    ['', '属性前必须恰好有一个空格'],
    ['foo', '属性值必须用双引号包起来'],
    ['  ', '> 前不能有空白'],
    ['DIV', '标签名称必须小写'],
    ['   ', '> 前不能有空白'],
    ['', '/> 前必须恰好有一个空格'],
  ])
})

test('fixes missing and excess spaces immediately before a self-closing delimiter', () => {
  const body = '<file-card src="att://A B.pdf"/><br \t />'
  const source = header + body
  const diagnostics = issues(body)
  assert.deepEqual(diagnostics.map(({ from, to, fix }) => [source.slice(from, to), fix]), [
    ['', [{ from: source.indexOf('/>'), to: source.indexOf('/>'), insert: ' ' }]],
    [' \t ', [{ from: source.indexOf(' \t />'), to: source.lastIndexOf('/>'), insert: ' ' }]],
  ])
})

test('reports one physical line break per tag, including inside quotes', () => {
  const body = '<div\r\n  title="A\r\nB">text</div\r\n><p title="C\nD">text</p>'
  const source = header + body
  const diagnostics = issues(body)
  assert.deepEqual(diagnostics.map(issue => [source.slice(issue.from, issue.to), issue.message]), [
    ['\r\n', '标签内不能换行'],
    ['\r\n', '标签内不能换行'],
    ['\n', '标签内不能换行'],
  ])
  assert.equal(diagnostics.at(- 1)?.from, source.indexOf('\nD'))
})

test('ignores comments, escaped code, and malformed tags already covered by syntax diagnostics', () => {
  const body = '<!-- <DIV TITLE=One> --><pre><code>&lt;DIV TITLE=One&gt;</code></pre><DIV TITLE='
  assert.deepEqual(issues(body), [])
  assert.deepEqual(issues('<DIV TITLE=></div>'), [])
})
