import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- The standalone package runs these tests with Node.
import { test } from 'node:test'
import { parseArchive, publicArchive } from './core.ts'

const header = '---\ntitle: 表格检查\n---\n'
const spanMessage = /^(?:属性 (?:colspan|rowspan)|(?:colspan|rowspan) )/

function check(body: string) {
  const source = header + body
  const document = parseArchive(source)
  const issues = document.diagnostics.filter(issue => spanMessage.test(issue.message))
  return { document, issues, ranges: issues.map(issue => source.slice(issue.from, issue.to)) }
}

test('validates authored span syntax and limits at the attribute value', () => {
  const { issues, ranges } = check(`<table><tr>
  <th colspan="0">A</th>
  <td colspan="1001">B</td>
  <td colspan="1.0">C</td>
  <td rowspan="-1">D</td>
  <td rowspan="65535">E</td>
  <td colspan="">F</td>
  <td colspan="1
">G</td>
  <td rowspan="1&#10;">H</td>
  <td colspan="&#49;">I</td>
  <td colspan="0001">J</td>
  <td colspan="1000">K</td>
</tr></table>`)
  assert.deepEqual(ranges, ['0', '1001', '1.0', '-1', '65535', 'colspan=""', '1\n', '1&#10;'])
  assert.ok(issues.every(issue => issue.severity === 'warning' && issue.source === 'schema'))
})

test('skips occupied anchors and warns only when a colspan crosses an occupied column', () => {
  const { issues, ranges } = check(`<table><tbody>
  <tr><td rowspan="2">A</td><td>B</td><td rowspan="2">C</td></tr>
  <tr><td colspan="2">D</td><td>E</td></tr>
  <tr><td colspan="3">F</td></tr>
</tbody></table>`)
  assert.deepEqual(ranges, ['2'])
  assert.match(issues[0]!.message, /重叠/)
  assert.equal(check('<table><tr><td rowspan="2">A</td><td>B</td></tr><tr><td colspan="2">C</td></tr></table>').issues.length, 0)
})

test('retains the longest occupancy when two spanning cells already overlap', () => {
  const { issues } = check(`<table><tbody>
  <tr><td>A</td><td rowspan="4">B</td></tr>
  <tr><td colspan="2" rowspan="2">C</td></tr>
  <tr><td>D</td></tr>
  <tr><td colspan="2">E</td></tr>
</tbody></table>`)
  assert.equal(issues.length, 2)
  assert.ok(issues.every(issue => /重叠/.test(issue.message)))
})

test('checks positive rowspans against explicitly written rows without blocking publication', () => {
  const body = `<table>
  <thead><tr><th rowspan="2">A</th></tr></thead>
  <tbody><tr><td rowspan="65534">B</td></tr></tbody>
  <tfoot><tr><td>C</td></tr></tfoot>
</table>`
  const { document, issues, ranges } = check(body)
  assert.deepEqual(ranges, ['2', '65534'])
  assert.ok(issues.every(issue => /当前行组剩余/.test(issue.message)))
  assert.ok(publicArchive(document))
})

test('bare span attributes warn at the attribute name and keep publication available', () => {
  const body = '<table><tr><td colspan>A</td><th rowspan>B</th></tr></table>'
  const { document, issues, ranges } = check(body)
  assert.deepEqual(ranges, ['colspan', 'rowspan'])
  assert.ok(issues.every(issue => issue.severity === 'warning'))
  assert.ok(publicArchive(document))
  assert.equal(publicArchive(check('<table><tr><th scope>标题</th></tr></table>').document), null)
})

test('rowspan zero grows to the end of its row group and resets in the next group', () => {
  const firstRow = '<tr><td>A</td><td rowspan="0">B</td></tr>'
  const wideRow = '<tr><td colspan="2">C</td></tr>'
  const { issues, ranges } = check(`<table>
  ${firstRow}<!-- direct rows share one preview group -->${wideRow}
  <tbody>${wideRow}${firstRow}</tbody>
  <tbody>${wideRow}</tbody>
  ${firstRow}
  <tfoot>${wideRow}</tfoot>
  ${wideRow}
</table>`)
  assert.deepEqual(ranges, ['2'])
  assert.match(issues[0]!.message, /重叠/)
})

test('span warnings leave subsequent grid diagnostics enabled and use the browser value for placement', () => {
  const { issues, ranges } = check(`<table><tbody>
  <tr><td>A</td><td rowspan="+2">B</td></tr>
  <tr><td colspan="2">C</td></tr>
</tbody></table>`)
  assert.deepEqual(ranges, ['+2', '2'])
  assert.match(issues[0]!.message, /整数/)
  assert.match(issues[1]!.message, /重叠/)
})

test('keeps nested tables independent and skips unreliable grids after structural errors', () => {
  const inner = '<table><tr><td rowspan="3">内部</td></tr></table>'
  const row = `<tr><td rowspan="2">${inner}</td></tr>`
  assert.deepEqual(check(`<table>${row}<tr><td>外部</td></tr></table>`).ranges, ['3'])
  const { document, ranges } = check(`<table><tbody>${row}<div>非法子元素</div></tbody></table>`)
  assert.ok(document.diagnostics.some(issue => issue.severity === 'error' && issue.source === 'schema'))
  assert.deepEqual(ranges, ['3'])
  assert.deepEqual(check('<table><tr><td rowspan="4">正在编辑</td></tr>').ranges, [])
})

test('allows sparse and uneven rows and does not expand the slot area of big spans', () => {
  const spanning = '<td rowspan="0" colspan="1000">宽单元格</td>'.repeat(40)
  const rows = '<tr><td>内容</td></tr><tr></tr>'.repeat(300)
  assert.equal(check(`<table><tbody><tr>${spanning}</tr>${rows}</tbody></table>`).issues.length, 0)
})
