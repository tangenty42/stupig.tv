import type { EditorView as EditorViewType } from '@codemirror/view'
import type { StmlEditorOptions } from './editor.ts'
import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- The standalone package runs these tests with Node.
import { test } from 'node:test'
import { history, redo, undo } from '@codemirror/commands'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { EditorSelection, EditorState, Text, Transaction } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { publicArchive } from './core.ts'
import { readArchive, saveStml, stmlEditor } from './editor.ts'

const header = '---\ntitle: 测试档案\n---\n\n'

function parsedState(state: EditorState) {
  // There is no EditorView to resume a time-sliced parse or publish its tree.
  const tree = ensureSyntaxTree(state, state.doc.length, 500)
  assert.ok(tree)
  return tree === syntaxTree(state) ? state : state.update({}).state
}

function createTestState(config: Parameters<typeof EditorState.create>[0]) {
  return parsedState(EditorState.create(config))
}

function editor(body: string, from = body.length, to = from, options?: Omit<StmlEditorOptions, 'kind'>) {
  let state = createTestState({
    doc: header + body,
    selection: EditorSelection.range(header.length + from, header.length + to),
    extensions: [stmlEditor({ kind: 'story', ... options }), history()],
  })
  const view = {
    get state() { return state },
    dispatch(tr: Transaction | Parameters<EditorState['update']>[0]) {
      state = parsedState(tr instanceof Transaction ? tr.state : state.update(tr).state)
    },
  } as EditorViewType
  return {
    view,
    text: () => state.sliceDoc(header.length),
    selection: () => [state.selection.main.anchor - header.length, state.selection.main.head - header.length],
    key(name: string) {
      return state.facet(keymap).flat().some(binding => binding.key === name
        ? binding.run?.(view)
        : `Shift-${binding.key}` === name && binding.shift?.(view),
      )
    },
    type(text: string) {
      const { from, to } = state.selection.main
      const insert = () => state.update({
        changes: { from, to, insert: text },
        selection: { anchor: from + text.length },
        userEvent: 'input.type',
      })
      if (! state.facet(EditorView.inputHandler).some(handler => handler(view, from, to, text, insert)))
        view.dispatch(insert())
    },
    select(from: number, to = from) {
      view.dispatch({ selection: EditorSelection.range(header.length + from, header.length + to) })
    },
  }
}

function editorAtCaret(source: string) {
  const caret = source.indexOf('|')
  assert.ok(caret >= 0)
  return editor(source.replace('|', ''), caret)
}

test('paste stays separate from adjacent typing in both directions', () => {
  const e = editor('')
  const insert = (text: string, event: string, time: number) => e.view.dispatch({
    ... e.view.state.replaceSelection(text),
    annotations: Transaction.time.of(time),
    userEvent: event,
  })
  insert('A', 'input.type', 1000)
  insert('一\n二', 'input.paste', 1010)
  insert('B', 'input.type', 1020)
  insert('C', 'input.type', 1030)

  for (const text of ['A一\n二', 'A', '']) {
    assert.equal(undo(e.view), true)
    assert.equal(e.text(), text)
    assert.deepEqual(e.selection(), [text.length, text.length])
  }
  assert.equal(undo(e.view), false)
  for (const text of ['A', 'A一\n二', 'A一\n二BC']) {
    assert.equal(redo(e.view), true)
    assert.equal(e.text(), text)
    assert.deepEqual(e.selection(), [text.length, text.length])
  }
})

test('backspace after replacing a selection by paste or cut can be undone separately', () => {
  for (const [event, text] of [['input.paste', '粘贴'], ['delete.cut', '']] as const) {
    const e = editor('a原文b', 3, 1)
    e.view.dispatch({ ... e.view.state.replaceSelection(text), userEvent: event, annotations: Transaction.time.of(1000) })
    const from = e.view.state.selection.main.head - 1
    e.view.dispatch({ changes: { from, to: from + 1 }, selection: { anchor: from }, userEvent: 'delete.backward', annotations: Transaction.time.of(1010) })

    assert.equal(undo(e.view), true)
    assert.equal(e.text(), `a${text}b`)
    assert.deepEqual(e.selection(), [1 + text.length, 1 + text.length])
    assert.equal(undo(e.view), true)
    assert.equal(e.text(), 'a原文b')
    assert.deepEqual(e.selection(), [3, 1])
  }
})

function checkStructuredEnter(before: string, after: string) {
  const e = editorAtCaret(before)
  assert.equal(e.key('Enter'), true)
  assert.equal(e.text(), after.replace('|', ''))
  const caret = after.indexOf('|')
  assert.deepEqual(e.selection(), [caret, caret])
  assert.equal(readArchive(e.view.state)?.structureValid, true)
  assert.equal(undo(e.view), true)
  assert.equal(e.text(), before.replace('|', ''))
  assert.deepEqual(e.selection(), [before.indexOf('|'), before.indexOf('|')])
}

function checkSourceOnlyEnter(before: string, key = 'Enter') {
  const e = editorAtCaret(before)
  const [left, right] = before.split('|') as [string, string]
  assert.equal(e.key(key), true)
  const after = e.text()
  assert.ok(after.startsWith(left) && after.endsWith(right), after)
  assert.match(after.slice(left.length, after.length - right.length), /^\n[\t ]*$/u)
}

test('save writes the formatted source once and separates the fix from previous input in undo history', () => {
  const saves: Array<{ source: string, fixes: number }> = []
  const body = '<p>甲  乙</p>  \n<p>开<strong>终 </strong>尾</p>\n<p><span>one </span> two</p>'
  const caret = body.indexOf('终')
  const e = editor(body, caret, caret, { save: { write: (source, fixes) => saves.push({ source, fixes }) } })
  e.type('始')
  const eof = readArchive(e.view.state)?.diagnostics.find(issue => issue.code === 'W46')
  assert.equal(eof?.from, e.view.state.doc.length)
  assert.equal(e.key('Mod-s'), true)
  const formatted = '<p>甲 乙</p>\n\n<p>开 <strong>始终</strong> 尾</p>\n\n<p><span>one</span> two</p>\n'
  assert.equal(e.text(), formatted)
  assert.deepEqual(saves, [{ source: header + formatted, fixes: 9 }])
  assert.deepEqual(e.selection(), [formatted.indexOf('终'), formatted.indexOf('终')])
  assert.equal(undo(e.view), true)
  assert.equal(e.text(), body.replace('终', '始终'))
  assert.deepEqual(e.selection(), [caret + 1, caret + 1])
  assert.equal(saves.length, 1)
  assert.equal(undo(e.view), true)
  assert.equal(e.text(), body)
})

test('save stops at structural errors and leaves clean saves outside undo history', () => {
  const saves: Array<{ source: string, fixes: number }> = []
  let invalid = 0
  const save = { save: {
    write: (source, fixes) => saves.push({ source, fixes }),
    onInvalid: () => { invalid ++ },
  } } satisfies Omit<StmlEditorOptions, 'kind'>
  const broken = editor('<good>机密内容  ', undefined, undefined, save)
  assert.equal(saveStml(broken.view), true)
  assert.equal(broken.text(), '<good>机密内容  ')
  assert.deepEqual(saves, [])
  assert.equal(invalid, 1)
  assert.equal(undo(broken.view), false)

  const body = '<p>完整。</p>\n'
  const clean = editor(body, undefined, undefined, save)
  assert.equal(saveStml(clean.view), true)
  assert.deepEqual(saves, [{ source: header + body, fixes: 0 }])
  assert.equal(undo(clean.view), false)
})

test('save writes paragraph repairs in one undo step and still accepts unresolved format warnings', () => {
  const cards = '<file-card src="att://计分表.txt" /> <good>机密</good>'
  const first = '<blockquote><p>甲</p></blockquote>'
  const second = '<blockquote><p>乙</p></blockquote>'
  const third = '<blockquote><p>丁</p></blockquote>'
  const carousel = `<carousel>${first}${second} ${third}</carousel>`
  const formattedCarousel = `<carousel>\n  ${first}${second}\n  ${third}\n</carousel>`
  const privateCarousel = '<carousel><image-card src="att://图.png" /> <good>机密轮播项</good></carousel>'
  const body = `甲 <em>乙</em>\n\n丙\n\n${cards}\n\n<div class="whitespace-pre">正文</div>\n\n${carousel}\n\n${privateCarousel}`
  const saved: string[] = []
  const view = editor(body, 1, 1, { save: { write: source => saved.push(source) } })
  assert.equal(view.key('Mod-s'), true)
  assert.deepEqual(saved, [`${header}<p>甲 <em>乙</em></p>\n\n<p>丙</p>\n\n<p>${cards}</p>\n\n<div class="whitespace-pre"><p>正文</p></div>\n\n${formattedCarousel}\n\n${privateCarousel}\n`])
  assert.deepEqual(readArchive(view.view.state)?.diagnostics.map(issue => issue.code), ['SW05', 'SW05', 'SW05'])
  assert.equal(undo(view.view), true)
  assert.equal(view.text(), body)
})

test('save wraps each standalone image card with a paragraph and list in its caption, in one undo step', () => {
  const card = [
    '<image-card src="att-id://20">',
    '  <p>每人记有『德育分』：</p>',
    '',
    '  <ul>',
    '    <li>迟到扣分❌；</li>',
    '    <li>早到加分✅；</li>',
    '  </ul>',
    '</image-card>',
  ]
  const bare = card.join('\n')
  const wrapped = `<p>\n${card.map(line => line && `  ${line}`).join('\n')}\n</p>`
  const body = `<p></p>\n\n${bare}\n\n${bare}\n`
  const expected = `<p></p>\n\n${wrapped}\n\n${wrapped}\n`
  const e = editor(body, body.length, body.length, { save: { write: () => {} } })
  assert.deepEqual(readArchive(e.view.state)?.diagnostics.map(issue => issue.code), ['W30', 'W30'])
  assert.equal(e.key('Mod-s'), true)
  assert.equal(e.text(), expected)
  assert.deepEqual(readArchive(e.view.state)?.diagnostics, [])
  assert.equal(e.key('Mod-s'), true)
  assert.equal(undo(e.view), true)
  assert.equal(e.text(), body)
  assert.equal(redo(e.view), true)
  assert.equal(e.text(), expected)
})

test('save normalizes either code-block layout in one undoable change', () => {
  for (const [body, expected] of [
    ['<pre><code>\n  111\n</code></pre>', '<pre><code>111</code></pre>'],
    ['<pre><code>\n  111</code></pre>', '<pre><code>\n\n    111\n</code></pre>'],
  ] as const) {
    const saved: string[] = []
    const point = body.indexOf('111') + 1
    const view = editor(body, point, point, { save: { write: source => saved.push(source) } })
    assert.equal(view.key('Mod-s'), true)
    assert.deepEqual(saved, [`${header}${expected}\n`])
    assert.equal(undo(view.view), true)
    assert.equal(view.text(), body)
  }
})

test('save maps edits to CodeMirror document offsets and retains the configured CRLF separator', () => {
  const values: string[] = []
  let state = createTestState({
    doc: `${header}<p>甲</p>  \n<p>乙 <file-card src="att://记录.txt"/> 丙</p>\n\n`.replaceAll('\n', '\r\n'),
    extensions: [EditorState.lineSeparator.of('\r\n'), stmlEditor({ kind: 'story', save: { write: source => values.push(source) } }), history()],
  })
  const original = state.sliceDoc()
  const view = {
    get state() { return state },
    dispatch(transaction: Transaction) { state = parsedState(transaction.state) },
  } as EditorViewType
  const diagnostics = readArchive(state)?.diagnostics ?? []
  const [issue] = diagnostics
  assert.ok(issue)
  assert.equal(state.doc.sliceString(issue.from, issue.to), '  ')
  const extra = diagnostics.find(issue => issue.code === 'W17')
  assert.ok(extra)
  assert.equal(state.doc.lineAt(extra.from).number, 8)
  assert.equal(extra.to, extra.from)
  assert.equal(saveStml(view), true)
  const expected = `${header}<p>甲</p>\n\n<p>乙 <file-card src="att://记录.txt" /> 丙</p>\n`.replaceAll('\n', '\r\n')
  assert.deepEqual(values, [expected])
  assert.equal(state.sliceDoc(), expected)
  assert.equal(undo(view), true)
  assert.equal(state.sliceDoc(), original)
})

test('Tab and Shift-Tab indent the current or selected source lines by two spaces', () => {
  const body = '<section>\n<p>甲</p>\n<p>乙</p>\n</section>'
  const caret = body.indexOf('甲')
  const single = editor(body, caret)
  assert.equal(single.key('Tab'), true)
  assert.equal(single.text(), '<section>\n  <p>甲</p>\n<p>乙</p>\n</section>')
  assert.deepEqual(single.selection(), [caret + 2, caret + 2])
  assert.equal(single.key('Shift-Tab'), true)
  assert.equal(single.text(), body)
  assert.deepEqual(single.selection(), [caret, caret])

  const selected = editor(body, caret, body.indexOf('</section>'))
  assert.equal(selected.key('Tab'), true)
  assert.equal(selected.text(), '<section>\n  <p>甲</p>\n  <p>乙</p>\n</section>')
  assert.equal(selected.key('Shift-Tab'), true)
  assert.equal(selected.text(), body)

  const tab = editor('\t<p>正文</p>')
  assert.equal(tab.key('Shift-Tab'), true)
  assert.equal(tab.text(), '<p>正文</p>')
})

test('parsed editor diagnostics are cached separately for different reference checks on the same document', () => {
  const doc = Text.of(`${header}<p><file-card src="att://计分表.txt" /></p>\n`.split('\n'))
  const missing = createTestState({ doc, extensions: stmlEditor({ kind: 'story', checkReference: () => false }) })
  const present = createTestState({ doc, extensions: stmlEditor({ kind: 'story', checkReference: () => true }) })
  assert.equal(missing.doc, present.doc)
  assert.equal(readArchive(missing)?.diagnostics.filter(issue => issue.source === 'reference' && issue.severity === 'warning').length, 1)
  assert.deepEqual(readArchive(present)?.diagnostics, [])
  assert.equal(readArchive(missing)?.diagnostics.filter(issue => issue.source === 'reference' && issue.severity === 'warning').length, 1)
})

test('selected star cycles across wrappers and each press is independently undoable', () => {
  const e = editor('<p>前内容后</p>', 4, 6)
  e.type('*')
  assert.equal(e.text(), '<p>前<em>内容</em>后</p>')
  assert.deepEqual(e.selection(), [4, 15])
  e.type('*')
  assert.equal(e.text(), '<p>前<strong>内容</strong>后</p>')
  e.type('*')
  assert.equal(e.text(), '<p>前<strong><em>内容</em></strong>后</p>')
  assert.equal(undo(e.view), true)
  assert.equal(e.text(), '<p>前<strong>内容</strong>后</p>')
  assert.equal(undo(e.view), true)
  assert.equal(e.text(), '<p>前<em>内容</em>后</p>')
  e.type('_')
  assert.equal(e.text(), '<p>前_后</p>')
})

test('a selected backtick wraps literal code in a single undoable change', () => {
  const inline = 'a && b'
  const prefix = '<p>示例 '
  const e = editor(`${prefix}${inline}</p>`, prefix.length, prefix.length + inline.length)
  e.type('`')
  const escaped = 'a &amp;&amp; b'
  assert.equal(e.text(), `${prefix}<code>${escaped}</code></p>`)
  assert.deepEqual(e.selection(), [prefix.length + '<code>'.length, prefix.length + '<code>'.length + escaped.length])
  assert.equal(undo(e.view), true)
  assert.equal(e.text(), `${prefix}${inline}</p>`)

  const sample = 'if (a < b)\n  return a > 0'
  const block = editor(sample, 0, sample.length)
  block.type('`')
  assert.equal(block.text(), '<pre><code>\n  if (a &lt; b)\n    return a &gt; 0\n</code></pre>')
  assert.equal(readArchive(block.view.state)?.structureValid, true)

  const nestedBody = '<blockquote>\n  a\n    b\n</blockquote>'
  const nested = editor(nestedBody, nestedBody.indexOf('a'), nestedBody.indexOf('b\n') + 1)
  nested.type('`')
  assert.equal(nested.text(), '<blockquote>\n  <pre><code>\n    a\n      b\n  </code></pre>\n</blockquote>')
})

test('a selected backtick does not convert tags, comments or attributes to visible code', () => {
  for (const [body, from, to] of [
    ['<good>隐藏</good>', 0, '<good>隐藏</good>'.length],
    ['甲<!--隐藏-->乙', 0, '甲<!--隐藏-->乙'.length],
    ['<p title="说明">正文</p>', '<p title="'.length, '<p title="说明'.length],
  ] as const) {
    const { view, text } = editor(body, from, to)
    const { state } = view
    const insert = () => state.update(state.replaceSelection('`'))
    assert.equal(state.facet(EditorView.inputHandler).some(handler => handler(view, state.selection.main.from, state.selection.main.to, '`', insert)), false)
    assert.equal(text(), body)
  }
})

test('arrows jump over tag syntax and leave text and attribute interiors to normal movement', () => {
  const body = '<link-card src="att://a">内容</link-card>'
  const openEnd = body.indexOf('>') + 1
  const closeStart = body.indexOf('</')
  const e = editor(body, 0)
  assert.equal(e.key('ArrowRight'), true)
  assert.deepEqual(e.selection(), [openEnd, openEnd])
  assert.equal(e.key('ArrowRight'), false)
  assert.equal(e.key('ArrowLeft'), true)
  assert.deepEqual(e.selection(), [0, 0])
  e.select(closeStart)
  assert.equal(e.key('ArrowLeft'), false)
  assert.equal(e.key('ArrowRight'), true)
  assert.deepEqual(e.selection(), [body.length, body.length])
  assert.equal(e.key('ArrowLeft'), true)
  assert.deepEqual(e.selection(), [closeStart, closeStart])
  e.select(openEnd + 1)
  assert.equal(e.key('ArrowRight'), false)
  e.select(body.indexOf(' '))
  assert.equal(e.key('ArrowRight'), false)
})

test('arrows cross one complete nested or self-closing tag per press', () => {
  const tags = ['<p>', '<strong title=">">', '</strong>', '<br>', '<file-card src="att://文档.txt" />', '</p>']
  const e = editor(tags.join(''), 0)
  const boundaries = tags.reduce((positions, tag) => [... positions, positions.at(- 1)! + tag.length], [0])
  for (const pos of boundaries.slice(1)) {
    assert.equal(e.key('ArrowRight'), true)
    assert.deepEqual(e.selection(), [pos, pos])
  }
  for (const pos of boundaries.slice(0, - 1).reverse()) {
    assert.equal(e.key('ArrowLeft'), true)
    assert.deepEqual(e.selection(), [pos, pos])
  }
})

test('arrows cross whole runs of whitespace from their edges and stop at the body boundary', () => {
  const body = '  <p> \t\n  甲乙  </p>'
  const e = editor(body, 0)
  const archive = readArchive(e.view.state)
  assert.ok(archive)
  const bodyStart = archive.frontMatter.bodyFrom - header.length
  const paragraph = body.indexOf('<p>')
  const firstText = body.indexOf('甲')
  const afterText = firstText + '甲乙'.length
  for (const [start, end] of [[bodyStart, paragraph], [paragraph + 3, firstText], [afterText, body.indexOf('</p>')]] as const) {
    e.select(start)
    assert.equal(e.key('ArrowRight'), true)
    assert.deepEqual(e.selection(), [end, end])
    assert.equal(e.key('ArrowLeft'), true)
    assert.deepEqual(e.selection(), [start, start])
    e.select(start + 1)
    assert.equal(e.key('ArrowRight'), false)
    assert.equal(e.key('ArrowLeft'), false)
  }
})

test('arrows leave literal whitespace and incomplete tags to normal movement', () => {
  for (const body of ['<!--甲  乙-->', '<p><code>甲  乙</code></p>', '<p title="甲  乙">正文</p>']) {
    const e = editor(body, body.indexOf('甲') + 1)
    assert.equal(e.key('ArrowRight'), false)
  }
  const incomplete = editor('<p title="甲  乙"', 0)
  assert.equal(incomplete.key('ArrowRight'), false)
})

test('arrows skip each comment delimiter and leave the comment contents alone', () => {
  const body = '<p>甲<!--乙  丙-->丁</p>'
  const e = editor(body)
  const open = body.indexOf('<!--')
  const close = body.indexOf('-->')
  for (const [start, end] of [[open, open + '<!--'.length], [close, close + '-->'.length]]) {
    e.select(start)
    assert.equal(e.key('ArrowRight'), true)
    assert.deepEqual(e.selection(), [end, end])
    assert.equal(e.key('ArrowLeft'), true)
    assert.deepEqual(e.selection(), [start, start])
    e.select(start + 1)
    assert.equal(e.key('ArrowRight'), false)
    assert.equal(e.key('ArrowLeft'), false)
  }
  e.select(body.indexOf('乙') + 1)
  assert.equal(e.key('ArrowRight'), false)

  const empty = editor('<!---->', 0)
  for (const pos of [4, 7]) {
    assert.equal(empty.key('ArrowRight'), true)
    assert.deepEqual(empty.selection(), [pos, pos])
  }
  for (const pos of [4, 0]) {
    assert.equal(empty.key('ArrowLeft'), true)
    assert.deepEqual(empty.selection(), [pos, pos])
  }
})

test('unwrap peels the closest complete wrapper while preserving caret', () => {
  const body = '<strong><em>内容</em></strong>'
  const e = editor(body, body.indexOf('容'))
  assert.equal(e.key('Ctrl-Shift-Backspace'), true)
  assert.equal(e.text(), '<strong>内容</strong>')
  assert.deepEqual(e.selection(), [9, 9])
  assert.equal(e.key('Ctrl-Shift-Backspace'), true)
  assert.equal(e.text(), '内容')
  assert.deepEqual(e.selection(), [1, 1])
})

test('unwrap removes the comment around the caret before the enclosing private tag', () => {
  const body = '<good><!--机密--></good>'
  const caret = body.indexOf('密')
  const e = editor(body, caret)
  assert.equal(e.key('Ctrl-Shift-Backspace'), true)
  assert.equal(e.text(), '<good>机密</good>')
  assert.deepEqual(e.selection(), [caret - 4, caret - 4])
  assert.equal(undo(e.view), true)
  assert.equal(e.text(), body)

  const broken = editor(`${body}<strong>未闭合`, caret)
  assert.equal(broken.key('Ctrl-Shift-Backspace'), false)
  assert.equal(broken.text(), `${body}<strong>未闭合`)
})

test('Backspace and Delete unwrap exactly the pair whose delimiter was removed', () => {
  const before = '<p>前'
  const open = '<strong title="甲 > 乙">'
  const contents = '<em>内容</em>'
  const close = '</strong>'
  const after = '后</p>'
  const body = before + open + contents + close + after
  const closingFrom = before.length + open.length + contents.length
  const delimiters = [before.length, before.length + open.length - 1, closingFrom, closingFrom + 1, closingFrom + close.length - 1]
  for (const [key, offset] of [['Backspace', 1], ['Delete', 0]] as const) {
    for (const delimiter of delimiters) {
      const e = editor(body, delimiter + offset)
      assert.equal(e.key(key), true)
      assert.equal(e.text(), before + contents + after)
      const anchor = before.length + (delimiter >= closingFrom ? contents.length : 0)
      assert.deepEqual(e.selection(), [anchor, anchor])
      assert.equal(undo(e.view), true)
      assert.equal(e.text(), body)
      assert.deepEqual(e.selection(), [delimiter + offset, delimiter + offset])

      const selected = editor(body, delimiter, delimiter + 1)
      assert.equal(selected.key(key), true)
      assert.equal(selected.text(), before + contents + after)
      assert.deepEqual(selected.selection(), [anchor, anchor])
    }
  }
})

test('native single-character deletion shares the paired delimiter behavior', () => {
  const e = editor('<p>内容</p>', '<p>内容</'.length)
  const { view } = e
  const to = view.state.selection.main.head
  const from = to - 1
  const defaultDelete = () => view.state.update({ changes: { from, to }, selection: { anchor: from }, userEvent: 'input.type' })
  assert.ok(view.state.facet(EditorView.inputHandler).some(handle => handle(view, from, to, '', defaultDelete)))
  assert.equal(e.text(), '内容')
  assert.deepEqual(e.selection(), [2, 2])
})

test('Backspace, Delete and native input remove both comment delimiters while preserving the contents', () => {
  const prefix = '<p>前'
  const contents = ' 甲-\n 乙 '
  const closeFrom = prefix.length + '<!--'.length + contents.length
  const body = `${prefix}<!--${contents}-->后</p>`
  const revealed = `${prefix}${contents}后</p>`
  const delimiters = [0, 1, 2, 3].map(offset => prefix.length + offset)
  delimiters.push(... [0, 1, 2].map(offset => closeFrom + offset))
  for (const [key, offset] of [['Backspace', 1], ['Delete', 0]] as const) {
    for (const delimiter of delimiters) {
      const e = editor(body, delimiter + offset)
      const anchor = delimiter < closeFrom ? prefix.length : prefix.length + contents.length
      assert.equal(e.key(key), true)
      assert.equal(e.text(), revealed)
      assert.deepEqual(e.selection(), [anchor, anchor])
      assert.equal(undo(e.view), true)
      assert.equal(e.text(), body)
      assert.deepEqual(e.selection(), [delimiter + offset, delimiter + offset])
    }
  }

  const selected = editor(body, closeFrom + 1, closeFrom + 2)
  selected.type('')
  assert.equal(selected.text(), revealed)
  const anchor = prefix.length + contents.length
  assert.deepEqual(selected.selection(), [anchor, anchor])
  assert.equal(undo(selected.view), true)
  assert.equal(selected.text(), body)
  assert.deepEqual(selected.selection(), [closeFrom + 1, closeFrom + 2])

  for (const source of ['<!--不完整', `${body}<strong>不完整`]) {
    const e = editor(source, source.indexOf('<!--'))
    assert.equal(e.key('Delete'), false)
    assert.equal(e.text(), source)
  }
  const comment = editor(body, body.indexOf('甲') + 1)
  assert.equal(comment.key('Delete'), false)
})

test('removing a delimiter of an explicit self-closing tag deletes the entire tag', () => {
  const before = '<p>前 '
  const card = '<file-card src="att://计分表.txt" />'
  const after = ' 后</p>'
  const body = before + card + after
  for (const [key, offset] of [['Backspace', 1], ['Delete', 0]] as const) {
    for (const delimiter of [before.length, before.length + card.length - 2, before.length + card.length - 1]) {
      const e = editor(body, delimiter + offset)
      assert.equal(e.key(key), true)
      assert.equal(e.text(), before + after)
      assert.deepEqual(e.selection(), [before.length, before.length])
      assert.equal(undo(e.view), true)
      assert.equal(e.text(), body)
    }
  }
  assert.equal(editor(body, body.indexOf('att://') + 4).key('Delete'), false)
  assert.equal(editor(`${body}<b>未闭合`, before.length).key('Delete'), false)
})

test('paired delimiter deletion leaves larger selections, literal punctuation, self-closing tags and broken documents alone', () => {
  const literal = '<p title="甲 > 乙">内容</p>'
  assert.equal(editor(literal, literal.indexOf('>')).key('Delete'), false)
  assert.equal(editor(literal, 0, 2).key('Delete'), false)
  assert.equal(editor('<br>', 1).key('Backspace'), false)
  const broken = editor('<b>前</b><p>后', 0)
  assert.equal(readArchive(broken.view.state)?.structureValid, false)
  assert.equal(broken.key('Delete'), false)
})

test('typing > closes a pair and opens the caption slot in a file card', () => {
  const opener = editor('<good')
  opener.type('>')
  assert.equal(opener.text(), '<good></good>')
  assert.deepEqual(opener.selection(), [6, 6])
  assert.equal(undo(opener.view), true)
  assert.equal(opener.text(), '<good')
  const file = editor('<file-card src="att://档案.txt"')
  file.type('>')
  assert.equal(file.text(), '<file-card src="att://档案.txt"></file-card>')
  const voidTag = editor('<br')
  voidTag.type('>')
  assert.equal(voidTag.text(), '<br>')
  const existing = editor('<good</good>', 5)
  existing.type('>')
  assert.equal(existing.text(), '<good></good>')
  const nested = editor('<div><div</div>', 9)
  nested.type('>')
  assert.equal(nested.text(), '<div><div></div></div>')
})

test('Ctrl-Shift-Enter toggles the innermost empty card and leaves authored captions alone', () => {
  const prefix = '<p><link-card src="/目录"><file-card src="att://档案.txt"'
  const suffix = '</link-card></p>'
  const collapsed = `${prefix} />${suffix}`
  const expanded = `${prefix}></file-card>${suffix}`
  const view = editor(collapsed, prefix.length)
  assert.equal(view.key('Ctrl-Shift-Enter'), true)
  assert.equal(view.text(), expanded)
  assert.deepEqual(view.selection(), [prefix.length + 1, prefix.length + 1])
  assert.equal(view.key('Ctrl-Shift-Enter'), true)
  assert.equal(view.text(), collapsed)
  assert.equal(undo(view.view), true)
  assert.equal(view.text(), expanded)
  assert.equal(editorAtCaret('<image-card src="/图.png">图|注</image-card>').key('Ctrl-Shift-Enter'), false)
  assert.equal(editorAtCaret('<image-card src="/图.png"><!-- |保留 --></image-card>').key('Ctrl-Shift-Enter'), false)
})

test('saving compacts an empty card slot as one undoable editor change', () => {
  const body = '<p><image-card src="/图.png"></image-card></p>\n'
  const saved: string[] = []
  const view = editor(body, body.indexOf('</image-card>'), undefined, { save: { write: source => saved.push(source) } })
  assert.equal(view.key('Mod-s'), true)
  assert.deepEqual(saved, [`${header}<p><image-card src="/图.png" /></p>\n`])
  assert.equal(undo(view.view), true)
  assert.equal(view.text(), body)
})

test('typing the last dash completes a comment in one undoable edit', () => {
  const left = '<p>前<!-'
  const right = '后</p>'
  const e = editor(left + right, left.length)
  e.type('-')
  assert.equal(e.text(), `${left}-  -->${right}`)
  assert.deepEqual(e.selection(), [left.length + 2, left.length + 2])
  assert.equal(undo(e.view), true)
  assert.equal(e.text(), left + right)
  assert.deepEqual(e.selection(), [left.length, left.length])

  const existing = editor(`${left}保留-->${right}`, left.length)
  existing.type('-')
  assert.equal(existing.text(), `${left}-保留-->${right}`)
  assert.deepEqual(existing.selection(), [left.length + 1, left.length + 1])
})

test('comment completion preserves closers in later comments, attributes and element text', () => {
  for (const [left, right] of [
    ['<!-', '<!--另一条注释-->'],
    ['<!-', '<p title="-->">说明</p>'],
    ['<p><!-', '</p><p>另一段 -->文字</p>'],
  ]) {
    const e = editor(left + right, left.length)
    e.type('-')
    assert.equal(e.text(), `${left}-  -->${right}`)
    assert.deepEqual(e.selection(), [left.length + 2, left.length + 2])
    assert.equal(readArchive(e.view.state)?.structureValid, true)
  }
})

test('comment completion leaves YAML, attributes, existing comments and literal code alone', () => {
  for (const [left, right] of [
    ['<p title="<!-', '">正文</p>'],
    ['<!--注释<!-', '仍是外层注释-->'],
    ['<pre><code><!-', '</code></pre>'],
  ]) {
    const e = editor(left + right, left.length)
    e.type('-')
    assert.equal(e.text(), `${left}-${right}`)
  }

  const yaml = editor('')
  const left = '---\ntitle: 测试档案\ndescription: <!-'
  const right = '\n---\n正文'
  yaml.view.dispatch({ changes: { from: 0, to: header.length, insert: left + right }, selection: { anchor: left.length } })
  yaml.type('-')
  assert.equal(yaml.view.state.sliceDoc(), `${left}-${right}`)
})

test('second Enter inserts on a new line and undo leaves the first Enter', () => {
  const e = editor('<p>上一段</p>')
  assert.equal(e.key('Enter'), true)
  assert.equal(e.text(), '<p>上一段</p>\n')
  assert.equal(e.key('Enter'), true)
  assert.equal(e.text(), '<p>上一段</p>\n\n<p></p>\n')
  assert.deepEqual(e.selection(), [15, 15])
  assert.equal(undo(e.view), true)
  assert.equal(e.text(), '<p>上一段</p>\n')
  assert.equal(e.key('Enter'), true)
  assert.equal(e.text(), '<p>上一段</p>\n\n<p></p>\n')
  checkStructuredEnter('<p><image-card src="" /></p>\n|', '<p><image-card src="" /></p>\n\n<p>|</p>\n')
})

test('two blank lines wait before a same-level sibling and the third fills the middle', () => {
  const e = editorAtCaret('<p>甲</p>\n\n|<p>乙</p>')
  assert.equal(e.key('Enter'), true)
  assert.equal(e.text(), '<p>甲</p>\n\n\n<p>乙</p>')
  assert.equal(e.key('Enter'), true)
  const expected = '<p>甲</p>\n\n<p>|</p>\n\n<p>乙</p>'
  assert.equal(e.text(), expected.replace('|', ''))
  assert.deepEqual(e.selection(), [expected.indexOf('|'), expected.indexOf('|')])
  assert.equal(undo(e.view), true)
  assert.equal(e.text(), '<p>甲</p>\n\n\n<p>乙</p>')
})

test('counts only ordinary whitespace and treats a parent close as the end of its level', () => {
  checkStructuredEnter('<section>\n  <p>甲</p>\n|\n</section>', '<section>\n  <p>甲</p>\n\n  <p>|</p>\n</section>')
  checkStructuredEnter('<section>甲\n|\n</section>', '<section>甲\n\n<p>|</p>\n</section>')
  checkSourceOnlyEnter('<p>甲</p>\n\u00A0|')
  checkSourceOnlyEnter('<p>甲</p>\n|\n<!-- 在同一层 -->')
  checkSourceOnlyEnter('<p>甲</p>\n|\n    <p>乙</p>')
})

test('second Enter inside a paragraph splits at the original caret', () => {
  const left = '<p>甲'
  const right = '  乙<strong>丙</strong></p>\n'
  const e = editor(left + right, left.length)
  assert.equal(e.key('Enter'), true)
  assert.equal(e.text(), `${left}\n${right}`)
  assert.equal(e.key('Enter'), true)
  const prefix = `${left}</p>\n\n<p>`
  assert.equal(e.text(), prefix + right)
  assert.deepEqual(e.selection(), [prefix.length, prefix.length])
  assert.deepEqual(readArchive(e.view.state)?.diagnostics.map(issue => [issue.severity, issue.message]), [
    ['warning', '<p> 后有多余空白'],
    ['warning', '行内元素前应留空白（全角标点或 emoji 旁可省略）'],
  ])
  assert.equal(undo(e.view), true)
  assert.equal(e.text(), `${left}\n${right}`)
  assert.deepEqual(e.selection(), [left.length + 1, left.length + 1])
})

test('splitting preserves indentation, paragraph attributes and the enclosing private region', () => {
  const body = '<good>\n  <p id="note">甲</p>\n</good>'
  const e = editor(body, body.indexOf('</p>'))
  e.key('Enter')
  e.key('Enter')
  const prefix = '<good>\n  <p id="note">甲</p>\n\n  <p>'
  assert.equal(e.text(), `${prefix}</p>\n</good>`)
  assert.deepEqual(e.selection(), [prefix.length, prefix.length])
  const archive = readArchive(e.view.state)
  assert.ok(archive)
  assert.deepEqual(publicArchive(archive)?.nodes, [{ type: 'text', text: '\n' }, { type: 'redacted' }])
})

test('one Enter splits a list item and preserves the original attributes and tail', () => {
  checkStructuredEnter(
    '<ol>\n  <li id="first">甲|乙<strong>丙</strong></li>\n</ol>',
    '<ol>\n  <li id="first">甲</li>\n  <li>|乙<strong>丙</strong></li>\n</ol>',
  )
})

test('direct list gaps use the two and three blank line rules', () => {
  for (const tag of ['ul', 'ol']) {
    checkStructuredEnter(`<${tag}>|</${tag}>`, `<${tag}>\n  |\n</${tag}>`)
    checkStructuredEnter(`<${tag}>\n|\n</${tag}>`, `<${tag}>\n\n  <li>|</li>\n</${tag}>`)
    checkStructuredEnter(
      `<${tag}>\n  <li>甲</li>|\n  <li>乙</li>\n</${tag}>`,
      `<${tag}>\n  <li>甲</li>\n  |\n  <li>乙</li>\n</${tag}>`,
    )
    checkStructuredEnter(
      `<${tag}>\n  <li>甲</li>\n\n  |\n  <li>乙</li>\n</${tag}>`,
      `<${tag}>\n  <li>甲</li>\n\n  <li>|</li>\n\n  <li>乙</li>\n</${tag}>`,
    )
  }
})

test('Enter in an empty list item adds a sibling and keeps the original item', () => {
  for (const tag of ['ul', 'ol']) {
    checkStructuredEnter(`<${tag}><li>|</li></${tag}>`, `<${tag}><li></li>\n<li>|</li></${tag}>`)
    checkStructuredEnter(`<${tag}>\n  <li>|</li>\n</${tag}>`, `<${tag}>\n  <li></li>\n  <li>|</li>\n</${tag}>`)
  }
  checkStructuredEnter(
    '<ol>\n  <li>甲</li>\n  <li>|</li>\n</ol>\n<p>已有</p>',
    '<ol>\n  <li>甲</li>\n  <li></li>\n  <li>|</li>\n</ol>\n<p>已有</p>',
  )
  checkStructuredEnter('<ul><li>|</li><li>乙</li></ul>', '<ul><li></li>\n<li>|</li><li>乙</li></ul>')
  checkStructuredEnter('<ul><li id="note">|</li></ul>', '<ul><li id="note"></li>\n<li>|</li></ul>')
})

test('blank line insertion grows a table in section order', () => {
  checkStructuredEnter('<table>|</table>', '<table>\n  |\n</table>')
  checkStructuredEnter('<table>\n|\n</table>', '<table>\n\n  <thead>|</thead>\n</table>')
  checkStructuredEnter(
    '<table>\n  <thead></thead>\n|\n</table>',
    '<table>\n  <thead></thead>\n\n  <tbody>|</tbody>\n</table>',
  )
  checkStructuredEnter(
    '<table>\n  <caption>甲</caption>\n\n|\n  <tbody></tbody>\n</table>',
    '<table>\n  <caption>甲</caption>\n\n  <thead>|</thead>\n\n  <tbody></tbody>\n</table>',
  )
  checkStructuredEnter(
    '<table>\n  <thead></thead>\n\n|\n  <tfoot></tfoot>\n</table>',
    '<table>\n  <thead></thead>\n\n  <tbody>|</tbody>\n\n  <tfoot></tfoot>\n</table>',
  )
  checkStructuredEnter(
    '<table>\n\n|\n  <tr></tr>\n</table>',
    '<table>\n\n  <thead>|</thead>\n\n  <tr></tr>\n</table>',
  )
  checkSourceOnlyEnter('<table><thead></thead><tbody></tbody>|</table>')
  checkSourceOnlyEnter('<table><tbody></tbody>|</table>')
  checkSourceOnlyEnter('<table><thead></thead><tfoot></tfoot>|</table>')
  checkSourceOnlyEnter('<table><thead></thead><tr></tr>|</table>')
})

test('blank line insertion adds rows and chooses the cell tag for each row', () => {
  for (const [section, cell] of [['thead', 'th'], ['tbody', 'td'], ['tfoot', 'td']] as const) {
    checkStructuredEnter(
      `<table>\n  <${section}>\n|\n  </${section}>\n</table>`,
      `<table>\n  <${section}>\n\n    <tr>|</tr>\n  </${section}>\n</table>`,
    )
    checkStructuredEnter(
      `<table>\n  <${section}>\n    <tr>\n|\n    </tr>\n  </${section}>\n</table>`,
      `<table>\n  <${section}>\n    <tr>\n\n      <${cell}>|</${cell}>\n    </tr>\n  </${section}>\n</table>`,
    )
  }
  checkStructuredEnter(
    '<table>\n  <tr>\n|\n  </tr>\n</table>',
    '<table>\n  <tr>\n\n    <td>|</td>\n  </tr>\n</table>',
  )
  checkStructuredEnter(
    '<table>\n  <tbody>\n    <tr>\n      <td>甲</td>\n\n|\n      <td>乙</td>\n    </tr>\n  </tbody>\n</table>',
    '<table>\n  <tbody>\n    <tr>\n      <td>甲</td>\n\n      <td>|</td>\n\n      <td>乙</td>\n    </tr>\n  </tbody>\n</table>',
  )
})

test('Enter splits a cell with spans, keeping original attributes only on the left', () => {
  for (const [section, cell] of [['thead', 'th'], ['tbody', 'td']] as const) {
    const before = `<table>\n  <${section}>\n    <tr>\n      <${cell} id="first" colspan="2" rowspan="2">甲`
    const after = `乙<strong>丙</strong></${cell}>\n    </tr>\n    <tr><${cell}>丁</${cell}></tr>\n  </${section}>\n</table>`
    checkStructuredEnter(`${before}|${after}`, `${before}</${cell}>\n      <${cell}>|${after}`)
  }
})

test('a quote gap inserts a paragraph and quote paragraphs continue to split with two Enters', () => {
  checkStructuredEnter('<blockquote>\n|\n</blockquote>', '<blockquote>\n\n  <p>|</p>\n</blockquote>')
  const e = editorAtCaret('<blockquote>\n  <p>甲|乙</p>\n</blockquote>')
  assert.equal(e.key('Enter'), true)
  assert.equal(e.key('Enter'), true)
  assert.equal(e.text(), '<blockquote>\n  <p>甲</p>\n\n  <p>乙</p>\n</blockquote>')
})

test('Shift-Enter and literal, comment or attribute content use source-only newline', () => {
  checkSourceOnlyEnter('<ul>\n  <li>甲|乙</li>\n</ul>', 'Shift-Enter')
  checkSourceOnlyEnter('<table>\n  <tr>\n    <td>甲|乙</td>\n  </tr>\n</table>', 'Shift-Enter')
  checkSourceOnlyEnter('<ul><li><code>甲|乙</code></li></ul>')
  checkSourceOnlyEnter('<ul><li><!--甲|乙--></li></ul>')
  checkSourceOnlyEnter('<ul><li title="甲|乙">丙</li></ul>')

  const paragraph = editorAtCaret('<p>甲|乙</p>')
  assert.equal(paragraph.key('Shift-Enter'), true)
  assert.equal(paragraph.key('Enter'), true)
  assert.equal(paragraph.text(), '<p>甲\n\n乙</p>')
})

test('Enter expands empty block containers with the child and closing lines at the right depths', () => {
  for (const tag of ['pre', 'section', 'good', 'carousel']) {
    const first = `<div>\n  <${tag}>`
    const last = `</${tag}>\n</div>`
    const e = editor(first + last, first.length)
    assert.equal(e.key('Enter'), true)
    assert.equal(e.text(), `${first}\n    \n  ${last}`)
    assert.deepEqual(e.selection(), [first.length + 5, first.length + 5])
    assert.equal(undo(e.view), true)
    assert.equal(e.text(), first + last)
  }
})

test('new lines in code retain the content indentation before an aligned closing tag', () => {
  for (const indent of ['    ', '      ', '    \t']) {
    const first = `<section>\n  <pre><code>\n${indent}code`
    const last = '\n  </code></pre>\n</section>'
    checkStructuredEnter(`${first}|${last}`, `${first}\n${indent}|${last}`)
  }
})

test('Enter applies one indent per independent opener line, including joined code wrappers', () => {
  checkStructuredEnter('<pre><code>|</code></pre>', '<pre><code>\n  |\n</code></pre>')
  checkStructuredEnter('<div><pre><code>|</code></pre></div>', '<div><pre><code>\n  |\n</code></pre></div>')
  checkStructuredEnter('<pre>\n  <code>|</code>\n</pre>', '<pre>\n  <code>\n    |\n  </code>\n</pre>')
  checkStructuredEnter('<pre><code>|111</code></pre>', '<pre><code>\n  |111</code></pre>')
  checkStructuredEnter('<pre>\n    <code>|111</code>\n</pre>', '<pre>\n    <code>\n    |111</code>\n</pre>')
  checkStructuredEnter('<pre><code>111|222\n</code></pre>', '<pre><code>111\n|222\n</code></pre>')
  checkStructuredEnter('<div><p>甲|乙</p></div>', '<div><p>甲\n|乙</p></div>')
})

test('direct list continuation adds an indented item after two blank rows', () => {
  const left = '<good>\n  <ul>\n    <li>甲</li>'
  const right = '\n  </ul>\n</good>\n'
  const e = editor(left + right, left.length)
  assert.equal(e.key('Enter'), true)
  assert.equal(e.text(), `${left}\n    ${right}`)
  assert.equal(e.key('Enter'), true)
  const prefix = `${left}\n\n    <li>`
  assert.equal(e.text(), `${prefix}</li>${right}`)
  assert.deepEqual(e.selection(), [prefix.length, prefix.length])
  const archive = readArchive(e.view.state)
  assert.ok(archive)
  assert.deepEqual(archive.diagnostics, [])
  assert.deepEqual(publicArchive(archive)?.nodes, [{ type: 'text', text: '\n' }, { type: 'redacted' }, { type: 'text', text: '\n' }])
})

test('splitting a list item inside a private region leaves both parts redacted', () => {
  const e = editorAtCaret('<good>\n  <ul>\n    <li>甲|乙</li>\n  </ul>\n</good>')
  assert.equal(e.key('Enter'), true)
  assert.equal(e.text(), '<good>\n  <ul>\n    <li>甲</li>\n    <li>乙</li>\n  </ul>\n</good>')
  const archive = readArchive(e.view.state)
  assert.ok(archive)
  assert.deepEqual(publicArchive(archive)?.nodes, [{ type: 'text', text: '\n' }, { type: 'redacted' }])
})

test('splits the nearest paragraph within a list item and uses plain Enter inside inline markup', () => {
  const left = '<ul>\n  <li>\n    <p>甲'
  const right = '乙</p>\n  </li>\n</ul>\n'
  const e = editor(left + right, left.length)
  e.key('Enter')
  e.key('Enter')
  assert.equal(e.text(), `${left}</p>\n\n    <p>${right}`)
  assert.deepEqual(readArchive(e.view.state)?.diagnostics, [])

  const code = editor('<ul><li><code>甲乙</code></li></ul>', '<ul><li><code>甲'.length)
  code.key('Enter')
  code.key('Enter')
  assert.match(code.text(), /^<ul><li><code>甲\n[\t ]*\n[\t ]*乙<\/code><\/li><\/ul>$/u)
})

test('Enter counts pre-existing blanks and uses ordinary newline in phrasing contexts', () => {
  const existing = editor('<p>上一段</p>\n')
  existing.key('Enter')
  assert.equal(existing.text(), '<p>上一段</p>\n\n<p></p>\n')
  const body = '<p><good>机密\n</good></p>'
  const enclosed = editor(body, body.indexOf('\n'))
  enclosed.key('Enter')
  enclosed.key('Enter')
  assert.match(enclosed.text(), /^<p><good>机密\n\n[\t ]*\n<\/good><\/p>$/u)
  const block = editor('<good>\n  <p>机密</p>\n</good>', '<good>\n  <p>机密</p>'.length)
  block.key('Enter')
  block.key('Enter')
  assert.match(block.text(), /^<good>\n {2}<p>机密<\/p>\n\n[\t ]*<p><\/p>\n<\/good>$/u)
})

test('linked editing uses exact pairs and pauses when the full body is mismatched', () => {
  const opening = editor('<strong>甲</strong>', 1, 7)
  opening.type('em')
  assert.equal(opening.text(), '<em>甲</em>')
  assert.equal(undo(opening.view), true)
  assert.equal(opening.text(), '<strong>甲</strong>')
  const ending = editor('<strong>甲</strong>', 11, 17)
  ending.type('em')
  assert.equal(ending.text(), '<em>甲</em>')
  const broken = editor('<strong>甲</strong><good>机密', 1, 7)
  broken.type('em')
  assert.equal(broken.text(), '<em>甲</strong><good>机密')
})

test('front matter is parsed apart from the HTML body and diagnostics keep document offsets', () => {
  const state = createTestState({
    doc: '---\ntitle: 测试档案\n# <good>\ndescription: |-\n  练习记录\n  ---\nlabels:\n  - /置顶\n  - 夜间记录\n---\n<p>正文</p>',
    extensions: stmlEditor({ kind: 'story' }),
  })
  const archive = readArchive(state)
  assert.equal(archive?.structureValid, true)
  assert.deepEqual(archive?.meta?.labels, ['/置顶', '夜间记录'])
  assert.equal(archive?.meta?.description, '练习记录\n---')
  assert.equal(archive?.nodes.length, 1)
  assert.equal(archive?.nodes[0]?.from, state.sliceDoc().indexOf('<p>'))
})

function commentEditor(source: string, selection: EditorSelection) {
  let state = createTestState({
    doc: source,
    selection,
    extensions: [stmlEditor({ kind: 'story' }), EditorState.allowMultipleSelections.of(true)],
  })
  const view = {
    get state() { return state },
    dispatch(transaction: Transaction) { state = parsedState(transaction.state) },
  } as EditorViewType
  return {
    text: () => state.sliceDoc(),
    press: (key: string) => state.facet(keymap).flat().some(binding => binding.key === key && binding.run?.(view)),
  }
}

test('comment shortcut toggles YAML line comments and HTML block comments in their respective regions', () => {
  const source = '---\ntitle: 测试档案\nlabels:\n  - /置顶\n---\n<p>正文</p>'
  const yaml = commentEditor(source, EditorSelection.single(source.indexOf('/置顶')))
  assert.equal(yaml.press('Mod-/'), true)
  assert.equal(yaml.text(), source.replace('  - /置顶', '  # - /置顶'))
  assert.equal(yaml.press('Mod-/'), true)
  assert.equal(yaml.text(), source)

  const body = commentEditor(source, EditorSelection.single(source.indexOf('正文')))
  assert.equal(body.press('Mod-/'), true)
  assert.equal(body.text(), source.replace('<p>正文</p>', '<!-- <p>正文</p> -->'))
  assert.equal(body.press('Mod-/'), true)
  assert.equal(body.text(), source)
})

test('comment shortcuts leave fences and mixed YAML and HTML selections intact', () => {
  const source = `${header}<p>正文</p>`
  const yaml = source.indexOf('测试档案')
  const body = source.indexOf('正文')
  for (const selection of [
    EditorSelection.single(1),
    EditorSelection.single(header.lastIndexOf('---') + 1),
    EditorSelection.single(yaml, body),
    EditorSelection.create([EditorSelection.cursor(yaml), EditorSelection.cursor(body)]),
  ]) {
    const instance = commentEditor(source, selection)
    instance.press('Mod-/')
    assert.equal(instance.text(), source)
  }
})

test('retired Alt-Shift-A binding does not comment selected HTML', () => {
  const source = `${header}<p>正文</p>`
  const bodyFrom = source.indexOf('正文')
  const body = commentEditor(source, EditorSelection.single(bodyFrom, bodyFrom + '正文'.length))
  assert.equal(body.press('Alt-A'), false)
  assert.equal(body.text(), source)
})

test('YAML commenting treats a multiline scalar field as a unit', () => {
  for (const field of ['description: |-\n  练习记录\n  后续安排', 'description: "练习记录\n  后续安排"']) {
    const source = `---\ntitle: 测试档案\n${field}\n---\n<p>正文</p>`
    const start = source.indexOf(field)
    const lastLine = start + field.lastIndexOf('\n') + 1
    for (const selection of [
      EditorSelection.single(start),
      EditorSelection.single(source.indexOf('后续安排')),
      EditorSelection.single(start, lastLine),
    ]) {
      const partial = commentEditor(source, selection)
      partial.press('Mod-/')
      assert.equal(partial.text(), source)
    }

    const closingFence = start + field.length + 1
    const whole = commentEditor(source, EditorSelection.single(start, closingFence))
    const commented = field.split('\n').map(line => `# ${line}`).join('\n')
    assert.equal(whole.press('Mod-/'), true)
    assert.equal(whole.text(), source.replace(field, commented))
    assert.equal(whole.press('Mod-/'), true)
    assert.equal(whole.text(), source)
  }
})

test('Enter continues the YAML labels list without applying HTML structure edits', () => {
  const source = '---\ntitle: 测试档案\nlabels:\n  - /置顶 # 保留评论\n---\n<p>正文</p>'
  for (const line of ['labels:', '  - /置顶 # 保留评论']) {
    const pos = source.indexOf(line) + line.length
    let state = createTestState({ doc: source, selection: { anchor: pos }, extensions: stmlEditor({ kind: 'story' }) })
    const view = {
      get state() { return state },
      dispatch(transaction: Parameters<EditorState['update']>[0]) { state = parsedState(state.update(transaction).state) },
    } as EditorViewType
    assert.ok(state.facet(keymap).flat().some(binding => binding.key === 'Enter' && binding.run?.(view)))
    assert.equal(state.sliceDoc(), `${source.slice(0, pos)}\n  - ${source.slice(pos)}`)
    assert.equal(state.selection.main.head, pos + '\n  - '.length)
  }
})
