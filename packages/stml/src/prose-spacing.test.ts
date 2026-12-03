import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- The standalone package runs these tests with Node.
import { test } from 'node:test'
import { parseArchive } from './core.ts'
import { parseArchiveForEditor } from './editor-archive.ts'

const header = '---\ntitle: 空白检查\n---\n\n'
const repeated = '有多余的连续空白'
const punctuation = '全角标点旁有多余空白'
const emoji = 'emoji 旁有多余空白'

function proseWarnings(body: string) {
  const source = header + body
  return parseArchive(source).diagnostics
    .filter(issue => issue.message === repeated || issue.message === punctuation || issue.message === emoji)
    .map(issue => [source.slice(issue.from, issue.to), issue.message])
}

test('marks extra runs and spaces on both sides of fullwidth punctuation', () => {
  assert.deepEqual(proseWarnings('<p>甲  乙 \t，\t丙。 丁 ! 戊</p>'), [
    [' ', repeated],
    [' \t', punctuation],
    ['\t', punctuation],
    [' ', punctuation],
  ])
})

test('recognizes punctuation entities across inline formatting, while keeping card interiors separate', () => {
  assert.deepEqual(proseWarnings('<p><strong>甲&#x3002;</strong> \t<em>乙</em> <good>，机密</good> 丙</p>'), [
    [' \t', punctuation],
  ])
  assert.deepEqual(proseWarnings('<p>甲&nbsp;乙<code>  a \t， b  </code>丙<!--  ， --> <span title="  ，  ">丁</span></p>'), [])
})

test('uses the same no-space rule for complete emoji next to formatting, cards and prose', () => {
  const card = '<file-card src="att://文档.txt" />'
  assert.deepEqual(proseWarnings(`<p>🚀<strong>词</strong>🚀${card}🇨🇳，甲👩🏽‍🚀乙</p>`), [])
  assert.deepEqual(proseWarnings(`<p>🚀\t<strong>词</strong> 🚀  ${card} 🇨🇳，甲 👩🏽‍🚀 乙</p>`), [
    ['\t', emoji], [' ', emoji], ['  ', emoji], [' ', emoji], [' ', emoji], [' ', emoji],
  ])
  assert.deepEqual(proseWarnings('<p>👩🏽‍ <strong>词</strong> 🏳︎</p>'), [])
})

test('recognizes emoji assembled from decoded entities while preserving source ranges', () => {
  assert.deepEqual(proseWarnings('<p>👩&#x1f3fd;&#x200d;🚀 \t<em>词</em> &#x1f1e8;&#x1f1f3; 甲</p>'), [
    [' \t', emoji], [' ', emoji], [' ', emoji],
  ])
})

test('reports missing or extra spacing by its rule code once per boundary in the editor', () => {
  const source = `${header}<p>🚀 <strong>词</strong> 🚀</p>\n`
  assert.deepEqual(parseArchiveForEditor(source).diagnostics.map(({ from, to, code, message }) => [source.slice(from, to), code, message]), [
    [' ', 'W28', emoji], [' ', 'W28', emoji],
  ])
  assert.deepEqual(parseArchiveForEditor(`${header}<p>🚀<strong>词</strong>🚀</p>\n`).diagnostics, [])
  assert.deepEqual(parseArchiveForEditor(`${header}<p>甲<strong>词</strong>乙</p>\n`).diagnostics.map(({ code }) => code), ['W27', 'W27'])
})

test('locates all extra spaces outside formatted punctuation and emoji in the editor', () => {
  const source = `${header}<p>甲\t<em>『乙』</em>  丙<strong><i>👩🏽‍🚀</i></strong> 丁</p>`
  const diagnostics = parseArchiveForEditor(source).diagnostics.filter(issue => ['W28', 'W29'].includes(issue.code ?? ''))
  assert.deepEqual(diagnostics.map(({ from, to, code, message }) => [source.slice(from, to), code, message]), [
    ['\t', 'W28', punctuation],
    ['  ', 'W28', punctuation],
    [' ', 'W28', emoji],
  ])
})

test('keeps the first space used for a real carousel gap', () => {
  const card = '<file-card src="att://文档.txt" />'
  assert.deepEqual(proseWarnings(`<carousel>甲。 ${card} ，乙</carousel>`), [])
  assert.deepEqual(proseWarnings(`<carousel>甲。   ${card}\t  ，乙</carousel>`), [
    ['  ', repeated],
    ['  ', repeated],
  ])
  assert.deepEqual(proseWarnings(`<carousel>🚀 ${card} 🚀</carousel>`), [])
  assert.deepEqual(proseWarnings(`<carousel>🚀   ${card}\t  🚀</carousel>`), [['  ', repeated], ['  ', repeated]])
})

test('lets earlier style rules report edge or line-tail whitespace once', () => {
  assert.deepEqual(proseWarnings('<p>  甲，  </p>\n<p>甲，   \n  乙</p>'), [])
})
