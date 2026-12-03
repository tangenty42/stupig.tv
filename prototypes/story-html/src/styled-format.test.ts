import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- The standalone package runs these tests with Node.
import { test } from 'node:test'
import { parseArchiveForEditor } from './editor-archive.ts'
import { planArchiveFormat } from './format-fixes.ts'

const header = '---\ntitle: x\n---\n'

test('preserves visible indentation inside styled content and fixes unrelated prose', () => {
  const styled = '<section class="whitespace-pre">\n  <p>\n    one\ntwo  </p>\n</section>'
  const source = `${header}${styled}\n\n<p>\n  ordinary\n</p>  `
  const plan = planArchiveFormat(source)
  assert.equal(plan.valid, true)
  assert.equal(plan.source, `${header}${styled}\n\n<p>ordinary</p>`)
  assert.ok(parseArchiveForEditor(plan.source).diagnostics.some(issue => issue.message === '本行应缩进 4 个空格'))
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('keeps styled warnings from exhausting the layout budget for later paragraphs', () => {
  const styled = '<section class="whitespace-pre"><p>one\ntwo  </p></section>\n\n'.repeat(12)
  const source = `${header}${styled}<p>\n  ordinary\n</p>`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, `${header}${styled}<p>ordinary</p>`)
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('still repairs tag syntax and empty card slots inside styled content', () => {
  const body = '<p class="whitespace-pre"><file-card src="att://说明.txt"/> <image-card src="/图.png"></image-card></p>'
  const expected = '<p class="whitespace-pre"><file-card src="att://说明.txt" /> <image-card src="/图.png" /></p>'
  assert.equal(planArchiveFormat(header + body).source, header + expected)
})
