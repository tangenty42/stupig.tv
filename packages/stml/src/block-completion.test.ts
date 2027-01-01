import type { CompletionResult } from '@codemirror/autocomplete'
import type { Transaction, TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- The standalone package runs these tests with Node.
import { test } from 'node:test'
import { CompletionContext, pickedCompletion } from '@codemirror/autocomplete'
import { history, undo } from '@codemirror/commands'
import { EditorState } from '@codemirror/state'
import { blockCompletion, indentedBlock } from './block-completion.ts'

function completion(source: string, pos = source.length) {
  let state = EditorState.create({ doc: source, selection: { anchor: pos }, extensions: history() })
  let last: Transaction | undefined
  const view = {
    get state() { return state },
    dispatch(change: TransactionSpec) {
      last = state.update(change)
      state = last.state
    },
  } as EditorView
  return {
    view,
    context: new CompletionContext(state, pos, false),
    get last() { return last },
    accept(result: CompletionResult, to = result.to ?? pos) {
      const option = result.options[0]!
      assert.ok(typeof option.apply === 'function')
      option.apply(view, option, result.from, to)
    },
  }
}

test('indents each block and puts the caret in its first child after accepting', () => {
  const examples = [
    ['- ', 'ul', 'li', '无序列表'],
    ['1. ', 'ol', 'li', '有序列表'],
    ['> ', 'blockquote', 'p', '引用'],
  ] as const
  for (const [trigger, container, child, description] of examples) {
    const source = `  ${trigger}`
    const e = completion(source)
    const result = blockCompletion(e.context, true)
    assert.ok(result)
    assert.equal(result.options[0]?.detail, description)
    assert.equal(result.filter, false)
    e.accept(result)
    const opening = `  <${container}>\n    <${child}>`
    assert.equal(e.view.state.doc.toString(), `${opening}</${child}>\n  </${container}>`)
    assert.equal(e.view.state.selection.main.head, opening.length)
    assert.equal(e.last?.annotation(pickedCompletion), result.options[0])
    assert.equal(undo(e.view), true)
    assert.equal(e.view.state.doc.toString(), source)
  }
})

test('completes all six heading levels with or without a trailing space', () => {
  for (const trigger of ['#', '##', '###', '####', '#####', '######'].flatMap(marker => [marker, `${marker} `])) {
    const level = trigger.trimEnd().length
    const source = `---\ntitle: 测试\n---\n<section>\n  ${trigger}\n</section>`
    const e = completion(source, source.indexOf(trigger) + trigger.length)
    const result = blockCompletion(e.context, true)
    assert.ok(result)
    assert.equal(result.options[0]?.label, trigger)
    assert.equal(result.options[0]?.detail, `${level} 级标题`)
    e.accept(result)
    assert.equal(e.view.state.doc.toString(), source.replace(trigger, `<h${level}></h${level}>`))
    assert.equal(e.view.state.selection.main.head, result.from + `<h${level}>`.length)
    assert.equal(undo(e.view), true)
    assert.equal(e.view.state.doc.toString(), source)
  }
})

test('requires a single ASCII space for lists and quotes and allows at most one for headings', () => {
  for (const source of ['-', '1.', '>', '-  ', '1.\t', '>  ', '>\u00A0', '文字 - ', '2. ', '#######', '#  ', '###\t', '##\u00A0', '####### ', '正文 #', '正文 # '])
    assert.equal(blockCompletion(completion(source).context, true), null, source)
  assert.equal(blockCompletion(completion('- ', 2).context, false), null)
  assert.equal(blockCompletion(completion('- 文字', 2).context, true), null)
  assert.equal(blockCompletion(completion('# ', 2).context, false), null)
  assert.equal(blockCompletion(completion('#').context, false), null)
  assert.equal(blockCompletion(completion('#文字', 1).context, true), null)
  assert.equal(blockCompletion(completion('# 文字', 2).context, true), null)

  const e = completion('- ')
  const stale = blockCompletion(e.context, true)
  assert.ok(stale)
  e.view.dispatch({ changes: { from: 2, insert: ' ' } })
  e.accept(stale, 3)
  assert.equal(e.view.state.doc.toString(), '-  ')
})

test('indents a block on its own source line and preserves its surrounding document', () => {
  const source = '<section>\n  > \n</section>'
  const e = completion(source, source.indexOf('> \n') + 2)
  const result = blockCompletion(e.context, true)
  assert.ok(result)
  e.accept(result)
  const opening = '<section>\n  <blockquote>\n    <p>'
  assert.equal(e.view.state.doc.toString(), `${opening}</p>\n  </blockquote>\n</section>`)
  assert.equal(e.view.state.selection.main.head, opening.length)
  assert.equal(undo(e.view), true)
  assert.equal(e.view.state.doc.toString(), source)
})

test('declines shortcuts on a line containing paragraph markup or existing prose', () => {
  for (const source of ['<p>- </p>', '<p id="note">- </p>', '<section><p>- </p></section>', '<p>前文\n- </p>', '前文 - '])
    assert.equal(blockCompletion(completion(source, source.indexOf('- ') + 2).context, true), null, source)
  const multiline = '<p>\n  - \n</p>'
  assert.equal(blockCompletion(completion(multiline, multiline.indexOf('- ') + 2).context, false), null)
})

test('formats block content and closing tags with the configured line break', () => {
  assert.deepEqual(indentedBlock('\r\n', '  ', '<pre><code>', '</code></pre>'), {
    open: '<pre><code>\r\n    ',
    close: '\r\n  </code></pre>',
  })
})
