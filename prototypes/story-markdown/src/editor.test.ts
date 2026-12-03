import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- The standalone package runs these tests with Node.
import { test as nodeTest } from 'node:test'
import { CompletionContext } from '@codemirror/autocomplete'
import { EditorState } from '@codemirror/state'
import { createMarkdown } from './core.ts'
import { demoCompletion, demoTargets } from './demo-completion.ts'
import { createMarkdownEditor, lintInlineSpacing, lintPrivateBoundary, lintReferences } from './editor.ts'

const markdown = createMarkdown()
const demoEditor = createMarkdownEditor(markdown, { completion: demoCompletion })

async function complete(doc: string, pos?: number, explicit = false) {
  const state = EditorState.create({ doc, extensions: demoEditor.extensions })
  const context = new CompletionContext(state, pos ?? state.doc.length, explicit)
  const syntax = demoEditor.completionContext(context)
  const results = await Promise.all(demoCompletion.sources.map(source => source(context, syntax)))
  return results.find(result => result?.options.length) ?? null
}

nodeTest('editor reuses the projected document and diagnostics for an unchanged syntax tree', () => {
  let runs = 0
  const editor = createMarkdownEditor(markdown, {
    rules: [() => {
      runs ++
      return []
    }],
  })
  const state = EditorState.create({ doc: '甲**词**乙', extensions: editor.extensions })
  const document = editor.read(state)!
  const selected = state.update({ selection: { anchor: 1 } }).state
  assert.equal(editor.read(selected), document)
  editor.diagnostics(document)
  editor.diagnostics(editor.read(selected)!)
  assert.equal(runs, 1)

  const updated = state.update({ changes: { from: 0, insert: '前 ' } }).state
  assert.equal(editor.read(updated)?.source, '前 甲**词**乙')
})

nodeTest('reference lint reports a caption link and ignores a list fence', () => {
  const source = [
    '- ```md',
    '  [示例](att://不检查.txt)',
    '  ```',
    '',
    '![<ul><li>[视频](iframe://example.com)</li></ul>](att://场地.png)',
    '[待补](att://待补.txt)',
  ].join('\n')
  const findings = lintReferences(markdown.parse(source), { knownDestinations: demoTargets.map(target => target.destination) })
  assert.deepEqual(findings.map(({ from, to }) => source.slice(from, to)), ['iframe://example.com', 'att://待补.txt'])
})

nodeTest('spacing lint uses rendered emphasis boundaries and ignores code and fullwidth punctuation', () => {
  const source = '甲**词**乙 的**『词』**后 甲`**词**`乙'
  const findings = lintInlineSpacing(markdown.parse(source))
  assert.deepEqual(findings.map(({ from, to }) => [from, to]), [[1, 2], [5, 6]])
})

nodeTest('an unresolved private boundary is an editor error', () => {
  const document = markdown.parse('<good>机密内容')
  assert.equal(lintPrivateBoundary(document)[0]?.severity, 'error')
  assert.deepEqual(lintPrivateBoundary(markdown.parse('`<good>`')), [])
})

nodeTest('the demo provides candidates based on the destination kind', async () => {
  const link = await complete('[打开]()', 5, true)
  assert.deepEqual(link?.options.map(({ label }) => label), demoTargets.filter(target => target.type !== 'video').map(target => target.destination))
  assert.equal(link?.from, 5)
  assert.equal(link?.to, 5)

  const caption = await complete('![说明](att://)', 12, true)
  assert.deepEqual(caption?.options.map(({ label }) => label), ['att://场地.png', 'att://复盘.png', 'iframe://player.bilibili.com/player.html'])
  assert.equal(caption?.from, 6)
  assert.equal(caption?.to, 12)

  assert.equal((await complete('![图](att:'))?.from, 5)
  const literal = '```md\n[打开](att://\n```'
  assert.equal(await complete(literal, literal.lastIndexOf('\n'), true), null)
  assert.deepEqual((await complete('@规'))?.options.map(({ label }) => label), ['@规则'])
  assert.ok((await complete('<go'))?.options.some(({ label }) => label === '<good>'))
})

nodeTest('live completion matches the prefix and replaces an existing destination suffix', async () => {
  const doc = '[打开](att://规旧地址.txt)'
  const result = await complete(doc, doc.indexOf('旧'))
  assert.deepEqual(result?.options.map(option => option.apply), ['att://规则.txt'])
  assert.equal(result?.from, doc.indexOf('att://'))
  assert.equal(result?.to, doc.indexOf(')'))
})

nodeTest('typing an open destination automatically offers context-aware replacements', async () => {
  assert.ok((await complete('[打开]('))?.options.some(option => option.apply === 'att://规则.txt)'))
  const doc = '![<ul><li>[规则](att://规则.txt)</li></ul>](att:'
  const result = await complete(doc)
  assert.equal(result?.from, doc.lastIndexOf('att:'))
  assert.equal(result?.to, doc.length)
  assert.deepEqual(result?.options.map(option => option.apply), ['att://场地.png)', 'att://复盘.png)'])

  assert.equal(await complete('![图\n注](att:'), null)
  assert.equal(await complete('![图注](\natt:'), null)
  assert.equal(await complete('[说\r\n明](att:'), null)
  assert.equal(await complete('普通正文'), null)
})

nodeTest('destination context is available independently of any menu or candidates', () => {
  const editor = createMarkdownEditor(markdown)
  const doc = '![说明](<att://旧.png> "原始标题")'
  const pos = doc.indexOf('旧')
  const state = EditorState.create({ doc, extensions: editor.extensions })
  assert.deepEqual(editor.completionContext(new CompletionContext(state, pos, false)), {
    kind: 'destination',
    referenceKind: 'image',
    from: doc.indexOf('att://'),
    to: doc.indexOf('>'),
    prefix: 'att://',
    missingAngle: false,
    missingParen: false,
  })
})
