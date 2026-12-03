import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- The standalone package runs these tests with Node.
import { test } from 'node:test'
import { parseArchiveForEditor } from './editor-archive.ts'
import { planArchiveFormat } from './format-fixes.ts'

const header = '---\ntitle: x\n---\n\n'

test('formats prose while retaining the authored class value and literal code whitespace', () => {
  const classes = 'class="whitespace-pre  custom-layout"'
  const literal = '<pre class="whitespace-normal"><code>\n  first \t\n    second \n</code></pre>'
  const source = `${header}<section ${classes}>\n  <p>\n    one\ntwo  </p>\n</section>\n\n${literal}\n\n<p>\n  ordinary\n</p>  \n`
  const plan = planArchiveFormat(source)
  assert.equal(plan.valid, true)
  assert.equal(plan.source, `${header}<section ${classes}>\n  <p>\n    one\n    two\n  </p>\n</section>\n\n${literal}\n\n<p>ordinary</p>\n`)
  assert.deepEqual(parseArchiveForEditor(plan.source).diagnostics, [])
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('formats a batch of multiline paragraphs inside containers with classes', () => {
  const styled = '<section class="whitespace-pre"><p>one\ntwo  </p></section>\n\n'.repeat(12)
  const formatted = '<section class="whitespace-pre"><p>\n  one\n  two\n</p></section>\n\n'.repeat(12)
  const source = `${header}${styled}<p>\n  ordinary\n</p>\n`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, `${header}${formatted}<p>ordinary</p>\n`)
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('repairs tag syntax and empty card slots while retaining the class value', () => {
  const body = '<p class="whitespace-pre"><file-card src="att://说明.txt"/> <image-card src="/图.png"></image-card></p>\n'
  const expected = '<p class="whitespace-pre"><file-card src="att://说明.txt" /> <image-card src="/图.png" /></p>\n'
  assert.equal(planArchiveFormat(header + body).source, header + expected)
})
