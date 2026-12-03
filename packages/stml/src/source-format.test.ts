import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- The standalone package runs these tests with Node.
import { test } from 'node:test'
import { parseArchive, publicArchive } from './core.ts'

const header = '---\ntitle: 样例\n---\n'

function formattingIssues(source: string) {
  return parseArchive(source).diagnostics.filter(issue => issue.source === 'format' && ! issue.message.includes('首尾标签'))
}

test('expects two spaces per nesting level and locates trailing whitespace in CRLF source', () => {
  const source = `${header}<div>\n\t<p>甲</p> \t\n    <p>乙</p>\n  </div>\n  \n`.replaceAll('\n', '\r\n')
  const issues = formattingIssues(source)
  assert.deepEqual(issues.map(issue => [source.slice(issue.from, issue.to), issue.message]), [
    ['\t', '本行应缩进 2 个空格'],
    [' \t', '行尾有多余空白'],
    ['    ', '本行应缩进 2 个空格'],
    ['  ', '本行不应缩进'],
    ['  ', '行尾有多余空白'],
  ])
  assert.ok(issues.every(issue => issue.severity === 'warning'))
  assert.ok(publicArchive(parseArchive(source)))
})

test('counts standalone opening lines and skips openers that share a line with content', () => {
  const source = `${header}<article><section>\n    <p>同行只增加一级</p>\n</section></article>\n\n<div>甲\n  乙\n</div>\n\n<div><img src="/figure.png">\n  丙\n</div>`
  assert.deepEqual(formattingIssues(source).map(issue => [source.slice(issue.from, issue.to), issue.message]), [
    ['    ', '本行应缩进 2 个空格'],
    ['  ', '本行不应缩进'],
    ['  ', '本行不应缩进'],
  ])
})

test('counts a joined code scaffold once and retains code indentation after that prefix', () => {
  const source = `${header}<article><section>\n  <pre><code>\n    one\n      two\n  </code></pre>\n</section></article>`
  assert.deepEqual(formattingIssues(source), [])
  assert.match(JSON.stringify(publicArchive(parseArchive(source))), /one\\n {2}two/u)
})

test('trims literal space at either inner tag edge and reports each range once', () => {
  const source = `${header}<good>   前后有多余空格\t </good>\n<good>  <p></p> </good>\n<good> \t </good>\n<good>  \n  <p>文字</p>\n</good>`
  assert.deepEqual(formattingIssues(source).map(issue => [source.slice(issue.from, issue.to), issue.message]), [
    ['   ', '<good> 后有多余空白'],
    ['\t ', '</good> 前有多余空白'],
    ['  ', '<good> 后有多余空白'],
    [' ', '</good> 前有多余空白'],
    [' \t ', '<good> 内有多余空白'],
    ['  ', '行尾有多余空白'],
  ])
})

test('accepts immediate newlines, explicit spacing entities, and literal code, comments, and attributes', () => {
  const source = header + [
    '<div>',
    '  <good>',
    '    <p>&nbsp;文字&nbsp;</p>',
    '  </good>',
    '  <pre>  ',
    '\t  保留行尾\t ',
    '  </pre>',
    '  <p><code>  保留两侧\t </code></p>',
    '  <!--  ',
    '\t 保留行尾 ',
    '  -->',
    '  <p',
    '    title="属性里保留行尾  ',
    '\t 属性值"',
    '  >',
    '  续行内容',
    '  </p>',
    '</div>',
  ].join('\n')
  assert.deepEqual(formattingIssues(source), [])
})

test('checks split pre and code closing tag indentation inside a private block', () => {
  const source = `${header}<good>\n  <pre><code>\n\n   </code>\n    </pre>\n</good>`
  assert.deepEqual(formattingIssues(source).map(issue => [source.slice(issue.from, issue.to), issue.message]), [
    ['   ', '本行应缩进 4 个空格'],
    ['    ', '本行应缩进 2 个空格'],
  ])
})

test('aligns joined pre and code tags and treats escaped closing tags as code text', () => {
  const source = `${header}<good>\n  <pre><code>\n    one\n  &lt;/code&gt;\n    </code></pre>\n</good>`
  assert.deepEqual(formattingIssues(source).map(issue => [source.slice(issue.from, issue.to), issue.message]), [
    ['    ', '本行应缩进 2 个空格'],
  ])
  const aligned = source.replace('    </code></pre>', '  </code></pre>')
  assert.deepEqual(formattingIssues(aligned).map(issue => [aligned.slice(issue.from, issue.to), issue.message]), [
    ['  ', '代码块内容至少缩进 4 个空格'],
  ])
  assert.deepEqual(formattingIssues(aligned.replace('  &lt;/code&gt;', '    &lt;/code&gt;')), [])
})

test('reports missing HTML prefixes on nonempty code lines and accepts extra indentation after the prefix', () => {
  const source = `${header}<good>\n  <pre><code>\n    one\n   short\n\tother\nzero\n    \tdeeper\n \n  </code></pre>\n</good>`.replaceAll('\n', '\r\n')
  const issues = formattingIssues(source)
  assert.deepEqual(issues.map(issue => [source.slice(issue.from, issue.to), issue.message]), [
    ['   ', '代码块内容至少缩进 4 个空格'],
    ['\t', '代码块内容至少缩进 4 个空格'],
    ['z', '代码块内容至少缩进 4 个空格'],
  ])
  assert.ok(issues.every(issue => issue.severity === 'warning'))
  assert.deepEqual(formattingIssues(`${header}<pre>\n  <code>\n  short\n    okay\n  </code>\n</pre>`).map(issue => issue.message), [
    '代码块内容至少缩进 4 个空格',
  ])
  assert.deepEqual(formattingIssues(`${header}<p><code>one\ntwo</code></p>`), [])
})

test('checks standalone pre and wrapper code delimiter rows without checking their literal contents', () => {
  const source = `${header}<good>\n  <pre>\n   <code>\n    one\n   </code>\n  </pre>\n  <pre>\n\t  one  \n   </pre>\n</good>`
  assert.deepEqual(formattingIssues(source).map(issue => [source.slice(issue.from, issue.to), issue.message]), [
    ['   ', '本行应缩进 4 个空格'],
    ['   ', '本行应缩进 4 个空格'],
    ['   ', '本行应缩进 2 个空格'],
  ])
})

test('checks the last line and front matter whitespace even without a body', () => {
  const source = '---\ntitle: 样例  \n---\t'
  assert.deepEqual(formattingIssues(source).map(issue => source.slice(issue.from, issue.to)), ['  ', '\t'])
})

test('reports one warning per run of redundant complete blank lines', () => {
  const source = `${header}<p>甲</p>\n\n \t\n\n<p>乙</p>\n\n\n`.replaceAll('\n', '\r\n')
  const issues = formattingIssues(source)
  assert.deepEqual(issues.map(issue => [source.slice(issue.from, issue.to), issue.message, issue.severity]), [
    [' \t\r\n\r\n', '不能有连续空行', 'warning'],
    ['\r\n', '不能有连续空行', 'warning'],
  ])
  assert.deepEqual(formattingIssues(`${header}<p>甲</p>\n\n<p>乙</p>\n\n`), [])
})

test('offers source edits without consuming content or its only potential separator', () => {
  const source = `${header}<good>\n<p>甲<em> 乙</em>丙</p> \n</good>\n<p> 边缘 </p>`
  const issues = formattingIssues(source)
  const edits = issues.flatMap(issue => issue.fix ?? [])
  assert.deepEqual(edits.map(({ from, to, insert }) => [source.slice(from, to), insert]), [
    ['', '  '],
    [' ', ''],
    [' ', ''],
    [' ', ''],
  ])
  assert.equal(issues.find(issue => issue.message === '<em> 后有多余空白')?.fix, undefined)
  const caption = formattingIssues(`${header}<iframe-card src="https://player.bilibili.com/player.html">  </iframe-card>`)
  assert.equal(caption.length, 1)
  assert.equal(caption[0]?.fix, undefined)
})
