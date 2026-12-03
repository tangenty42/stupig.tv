import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- The standalone package runs these tests with Node.
import { test } from 'node:test'
import { parseArchiveForEditor } from './editor-archive.ts'
import { planArchiveFormat } from './format-fixes.ts'
import { formatLayoutKey } from './format-layout.ts'

const header = '---\ntitle: 样例\n---\n\n'

function layoutIssues(source: string) {
  return parseArchiveForEditor(source).diagnostics.filter(issue => issue.code === 'W21' || issue.code === 'W22' || issue.code === 'W23')
}

function checkPublishedLayout(body: string, formatted: string) {
  const source = `${header}${body}\n`
  const expected = `${header}${formatted}\n`
  const before = parseArchiveForEditor(source)
  const plan = planArchiveFormat(source, before)
  assert.equal(plan.valid, true, body)
  assert.equal(plan.source, expected, body)
  const after = parseArchiveForEditor(plan.source)
  assert.equal(formatLayoutKey(after.nodes, plan.source), formatLayoutKey(before.nodes, source), body)
  assert.deepEqual(layoutIssues(plan.source), [], body)
  assert.equal(planArchiveFormat(plan.source, after).fixes, 0, body)
  return plan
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

test('preserves lists whose contents already follow their authored structure', () => {
  const examples = [
    '<ul>\n  <li>甲</li>\n</ul>',
    '<ol>\n  <li>甲</li>\n</ol>',
    '<dl>\n  <dd>甲</dd>\n</dl>',
    '<good>\n  <ul>\n    <li>甲</li>\n  </ul>\n</good>',
    '<carousel>\n  <ul>\n    <li>甲</li>\n  </ul>\n</carousel>',
    '<blockquote><ul>\n  <li>甲</li>\n</ul></blockquote>',
    '<ul>\n  <li>\n    <ul>\n      <li>甲</li>\n    </ul>\n  </li>\n</ul>',
    '<ul></ul>\n\n<ol></ol>\n\n<dl></dl>',
  ]
  for (const example of examples)
    checkPublishedLayout(example, example)
})

test('separates a list from its items without expanding a single-line nested quote', () => {
  const quote = '<blockquote><p>实则不然🤪并非再见</p></blockquote>'
  const expected = `<ul>\n  <li>${quote}</li>\n</ul>`
  checkPublishedLayout(`<ul><li>${quote}</li></ul>`, expected)
  checkPublishedLayout(expected, expected)
  checkPublishedLayout(`<ul>\n  <li>\n    ${quote}\n  </li>\n</ul>`, expected)
  checkPublishedLayout('<ol start="2"><li>甲</li><li>乙</li></ol>', '<ol start="2">\n  <li>甲</li>\n  <li>乙</li>\n</ol>')
  checkPublishedLayout('<dl><dt>词</dt><dd>解释</dd></dl>', '<dl>\n  <dt>词</dt>\n\n  <dd>解释</dd>\n</dl>')
})

test('separates the table shell and each explicit row group while retaining single-cell rows', () => {
  const source = '<table><thead><tr><th colspan="3" class="text-center">甲</th></tr></thead><tbody><tr><td colspan="3">乙</td></tr></tbody><tfoot><tr><td colspan="3">丙</td></tr></tfoot></table>'
  const expected = '<table>\n  <thead>\n    <tr><th colspan="3" class="text-center">甲</th></tr>\n  </thead>\n\n  <tbody>\n    <tr><td colspan="3">乙</td></tr>\n  </tbody>\n\n  <tfoot>\n    <tr><td colspan="3">丙</td></tr>\n  </tfoot>\n</table>'
  checkPublishedLayout(source, expected)
  checkPublishedLayout('<table><tr><td>甲</td></tr></table>', '<table>\n  <tr><td>甲</td></tr>\n</table>')
})

test('expands explicit columns but preserves empty span column groups and caption content', () => {
  const source = '<table><caption>\n  表题\n</caption><colgroup span="2"></colgroup><colgroup><col span="2"></colgroup><tr><td colspan="4">甲</td></tr></table>'
  const expected = '<table>\n  <caption>表题</caption>\n\n  <colgroup span="2"></colgroup>\n\n  <colgroup>\n    <col span="2">\n  </colgroup>\n\n  <tr><td colspan="4">甲</td></tr>\n</table>'
  checkPublishedLayout(source, expected)
})

test('compacts by the authored cell count and separates rows with several or multiline cells', () => {
  checkPublishedLayout(
    '<table>\n  <tr>\n    <td colspan="3">甲</td>\n  </tr>\n</table>',
    '<table>\n  <tr><td colspan="3">甲</td></tr>\n</table>',
  )
  checkPublishedLayout(
    '<table>\n  <tr><td>甲</td><th>乙</th></tr>\n</table>',
    '<table>\n  <tr>\n    <td>甲</td>\n    <th>乙</th>\n  </tr>\n</table>',
  )
  checkPublishedLayout(
    '<table>\n  <tr><td>甲\n  乙</td></tr>\n</table>',
    '<table>\n  <tr>\n    <td>\n      甲\n      乙\n    </td>\n  </tr>\n</table>',
  )
})

test('keeps same-line W31 suppressions between list items and cells', () => {
  const cases = [
    '<ul>\n  <li>甲</li><li>乙</li> <!-- suppress: W31 -->\n</ul>',
    '<table>\n  <tr>\n    <td>甲</td><td>乙</td> <!-- suppress: W31 -->\n  </tr>\n</table>',
  ]
  for (const body of cases) {
    assert.deepEqual(parseArchiveForEditor(`${header}${body}\n`).diagnostics.map(issue => issue.code), ['W31'])
    checkPublishedLayout(body, body)
  }
})

test('separates each list in a carousel while leaving previously touching lists adjacent', () => {
  checkPublishedLayout(
    '<carousel><ul><li>甲</li></ul><ul><li>乙</li></ul></carousel>',
    '<carousel>\n  <ul>\n    <li>甲</li>\n  </ul><ul>\n  <li>乙</li>\n  </ul>\n</carousel>',
  )
})

test('keeps the outer block separation and locates a missing table break at its closing tag', () => {
  const section = '<section><p>甲</p></section>'
  const table = '<table>\n  <tr><td>乙</td></tr></table>'
  const body = `${section}\n\n${table}`
  const source = `${header}${body}\n`
  const [issue, extra] = layoutIssues(source)
  const closing = source.lastIndexOf('</table>')
  assert.equal(extra, undefined)
  assert.equal(issue?.code, 'W22')
  assert.deepEqual({ from: issue.from, to: issue.to }, { from: closing, to: closing + '</table>'.length })
  assert.deepEqual(issue.fix, [{ from: closing, to: closing, insert: '\n' }])

  const expected = `${section}\n\n<table>\n  <tr><td>乙</td></tr>\n</table>`
  checkPublishedLayout(body, expected)
  checkPublishedLayout(`${section}<table><tr><td>乙</td></tr></table>`, expected)
})

test('preserves table comments and authored whitespace entities during structural formatting', () => {
  const body = '<table><!-- 注释 -->&#10;<tr><td>甲</td></tr>&#9;<!-- 末尾 --></table>'
  assert.deepEqual(parseArchiveForEditor(`${header}${body}\n`).diagnostics.map(issue => issue.code), ['W22'])
  checkPublishedLayout(body, '<table><!-- 注释 -->&#10;\n<tr><td>甲</td></tr>&#9;<!-- 末尾 -->\n</table>')
})

test('keeps authored whitespace entities when separating adjacent table rows', () => {
  checkPublishedLayout(
    '<table><tr><td>甲</td></tr>&#32;<tr><td>乙</td></tr></table>',
    '<table>\n  <tr><td>甲</td></tr>&#32;\n\n  <tr><td>乙</td></tr>\n</table>',
  )
})

test('rechecks the one-cell row after separating consecutive paragraphs inside the cell', () => {
  const plan = checkPublishedLayout(
    '<table><tr><td><p>甲</p><p>乙</p></td></tr></table>',
    '<table>\n  <tr>\n    <td>\n      <p>甲</p>\n\n      <p>乙</p>\n    </td>\n  </tr>\n</table>',
  )
  assert.ok(plan.rounds.length > 1)
})

test('locates multiline cell content separately from its row container', () => {
  const headedTable = '<table>\n  <thead>\n    <tr>\n      <th colspan="3" class="text-center">甲</th>\n    </tr>\n  </thead>\n\n  <tbody>\n    <tr><td colspan="3">乙</td></tr>\n  </tbody>\n</table>'
  const multilineCell = `${header}${headedTable.replace('甲</th>', '甲\n        丙</th>')}\n`
  const split = layoutIssues(multilineCell).find(issue => issue.from === multilineCell.indexOf('<th '))
  assert.equal(split?.code, 'W22')
  assert.equal(split.from, multilineCell.indexOf('<th '))
  const expected = multilineCell.replace('>甲\n        丙</th>', '>\n        甲\n        丙\n      </th>')
  assert.equal(planArchiveFormat(multilineCell).source, expected)
  assert.deepEqual(layoutIssues(expected), [])
})

test('reports the actual inner boundary and honors its same-line suppression', () => {
  const multiline = `${header}<ul>\n  <li>\n    甲\n    乙</li>\n</ul>\n`
  const [split] = layoutIssues(multiline)
  const closer = multiline.indexOf('</li>')
  assert.equal(split?.code, 'W22')
  assert.equal(split.message, '<li> 的多行内容须与首尾标签分行')
  assert.equal(split.from, closer)
  assert.deepEqual(split.fix, [{ from: closer, to: closer, insert: '\n  ' }])
  assert.equal(planArchiveFormat(multiline).source, multiline.replace('乙</li>', '乙\n  </li>'))

  const suppressed = multiline.replace('</li>', '</li> <!-- suppress: W22 -->')
  assert.equal(planArchiveFormat(suppressed).source, suppressed)

  const compact = `${header}<section><p>\n  甲\n</p></section>\n`
  const [join] = layoutIssues(compact)
  assert.equal(join?.code, 'W23')
  assert.equal(join.message, '<p> 的单行内容须与首尾标签同行')
  assert.equal(join.from, compact.indexOf('<p>'))
  assert.equal(planArchiveFormat(compact).source, `${header}<section><p>甲</p></section>\n`)
})

test('leaves multiline tag syntax to the corresponding rule', () => {
  const source = `${header}<div>\n  <p title="甲\n乙">丙</p>\n</div>\n`
  assert.deepEqual(layoutIssues(source), [])
  assert.equal(parseArchiveForEditor(source).diagnostics.some(issue => issue.code === 'W33'), true)
  assert.equal(planArchiveFormat(source).source, source)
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

test('points pre indentation warnings to the pre instead of a surrounding wrapper', () => {
  const source = `${header}<section>\n  <pre><code>\n  甲\n    乙\n  </code></pre>\n</section>`
  const [issue] = layoutIssues(source)
  assert.equal(issue?.code, 'W21')
  assert.equal(issue.message, '<pre> 的代码缩进须与首尾标签对齐')
  assert.equal(source.slice(issue.from, issue.to), '</pre>')
  assert.ok(issue.fix?.every(({ from, to }) => from > source.indexOf('<pre>') && to <= source.indexOf('</code>')))
})

test('uses authored lines and keeps comments as content and group boundaries', () => {
  const source = `${header}<div title="第一行\n第二行">甲</div>\n<p>首行&#10;次行</p>\n<div><!-- 一行注释 --><p>正文</p>\n</div>`
  const issues = layoutIssues(source)
  assert.deepEqual(issues.map(issue => issue.message), ['<div> 的单行内容须与首尾标签同行'])
})

test('suggests class-independent edits while protecting shared lines and private placeholder layout', () => {
  const source = `${header}<p>甲<em>\n  一\n  二\n</em>乙</p>\n\n<good>\n  机密\n</good><p>公开</p>\n\n<p class="keeps-layout">\n  单行\n</p>`
  const issues = layoutIssues(source)
  assert.deepEqual(issues.map(({ message, fix }) => [message, !! fix]), [
    ['<p> 的多行内容须与首尾标签分行', true],
    ['<em> 的多行内容须与首尾标签分行', false],
    ['<good> 的单行内容须与首尾标签同行', false],
    ['<p> 的单行内容须与首尾标签同行', true],
  ])
})
