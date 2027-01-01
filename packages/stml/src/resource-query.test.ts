import type { ArchiveKind } from './core.ts'
import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- The standalone package runs these tests with Node.
import { test } from 'node:test'
import { ensureSyntaxTree } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { parseArchiveForEditor } from './editor-archive.ts'
import { readArchive, stmlEditor, stmlReferenceCompletionContext, stmlResourceSlot } from './editor.ts'
import { isArchiveWarningSuppressed } from './lint-suppressions.ts'

const header = '---\ntitle: Test\n---\n\n'

function warnings(source: string, kind: ArchiveKind = 'story') {
  const doc = parseArchiveForEditor(source, { kind })
  return doc.diagnostics.filter(issue => issue.code === 'W49' && ! isArchiveWarningSuppressed(doc.suppressions, issue))
}

test('reports each unfinished resource query at the original source range in both editors', () => {
  const source = `${header}<p>🐷 &amp; 前@story://标题 @att://目录/@legal://privacy/ @att://</p>\n`
  for (const kind of ['story', 'legal'] as const) {
    const issues = warnings(source, kind)
    assert.deepEqual(issues.map(issue => source.slice(issue.from, issue.to)), ['@story://标题', '@att://目录/', '@legal://privacy/', '@att://'])
    for (const issue of issues) {
      assert.equal(issue.severity, 'warning')
      assert.equal(issue.fix, undefined)
      const state = EditorState.create({ doc: source, selection: { anchor: issue.to }, extensions: stmlEditor({ kind }) })
      assert.ok(ensureSyntaxTree(state, state.doc.length, 500))
      assert.ok(stmlResourceSlot(state, issue.from))
      const context = stmlReferenceCompletionContext(state)
      assert.equal(context?.mode, 'insert')
      assert.equal(context?.from, issue.from)
      assert.equal(context?.to, issue.to)
      assert.deepEqual(readArchive(state)?.diagnostics.filter(item => item.code === 'W49'), issues)
    }
  }
})

test('ignores non-query text and positions where a card cannot be inserted', () => {
  const source = [
    '---', 'title: "@story://标题"', '---', '',
    '<!-- @att:// -->',
    '<p title="@legal://terms/">@ @user mail@example.org @story:/ &#64;att://</p>',
    '<p>https://example.org/?next=@story://示例 mailto:test@example.org?body=@att://</p>',
    '<pre><code>@att://文件夹/</code></pre>',
    '<p><code>@legal://privacy/</code></p>',
    '<ul>@story://<li><strong>@att://资料/</strong></li></ul>',
    '<table><tr>@legal://<td>@story://其他</td></tr></table>',
  ].join('\n')
  assert.deepEqual(warnings(source).map(issue => source.slice(issue.from, issue.to)), ['@att://资料/', '@story://其他'])
})

test('suppresses unfinished resource warnings only on the directive line', () => {
  const source = `${header}<p>@att:// @story://标题</p><!-- suppress: W49 -->\n<p>@att://子目录/</p>\n`.replaceAll('\n', '\r\n')
  const visible = warnings(source)
  assert.equal(visible.length, 1)
  assert.equal(visible[0]!.from, source.lastIndexOf('@'))
  assert.equal(visible[0]!.to, source.lastIndexOf('</p>'))
})
