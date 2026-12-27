// @vitest-environment happy-dom
import { forceParsing } from '@codemirror/language'
import { Compartment } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { stmlEditor } from '@stupig/stml/editor'
import { expect, it, onTestFinished } from 'vitest'
import { theme_extensions } from './themes'

it('gives YAML and HTML comments the same highlighting when the editor theme changes', () => {
  const theme = new Compartment()
  const view = new EditorView({
    parent: document.body,
    doc: [
      '---',
      '# suppress: W28',
      'title: "字符串 # 字面" # 同行注释',
      'description: |- # 多行字段注释',
      '  # 多行字段内容',
      '---',
      '<!-- 正文注释 -->',
    ].join('\n'),
    extensions: [stmlEditor({ kind: 'story', lint: false }), theme.of(theme_extensions('light'))],
  })
  onTestFinished(() => view.destroy())
  // CodeMirror may defer the first parse when the test worker is busy.
  expect(forceParsing(view, view.state.doc.length, 1000)).toBe(true)

  function check_comments() {
    const spans = [... view.contentDOM.querySelectorAll('.cm-line span')]
    const html_comment = spans.find(span => span.textContent === '<!-- 正文注释 -->')
    expect(html_comment?.className).toBeTruthy()
    expect(spans.filter(span => span.className === html_comment?.className).map(span => span.textContent)).toEqual([
      '# suppress: W28',
      '# 同行注释',
      '# 多行字段注释',
      '<!-- 正文注释 -->',
    ])
    return html_comment?.className
  }

  const light_class = check_comments()
  view.dispatch({ effects: theme.reconfigure(theme_extensions('dark')) })
  expect(check_comments()).not.toBe(light_class)
})

it('colors YAML literals by their parsed type and matches strings to quoted HTML attributes', () => {
  const theme = new Compartment()
  const source = [
    '---',
    'title: "true"',
    'time: 2026/12',
    'description: >- # 块注释',
    '  false # 块字符串',
    'labels:',
    '  - 普通标签',
    'literals: [true, FALSE, null, ~, \'42\', 0x2a, -1.2e+3]',
    '---',
    '<p title="HTML 属性">true false 0x2a</p>',
  ].join('\n')
  const view = new EditorView({
    parent: document.body,
    doc: source,
    extensions: [stmlEditor({ kind: 'story', lint: false }), theme.of(theme_extensions('light'))],
  })
  onTestFinished(() => view.destroy())
  // CodeMirror may defer the first parse when the test worker is busy.
  expect(forceParsing(view, view.state.doc.length, 1000)).toBe(true)

  function class_for(text: string) {
    return [... view.contentDOM.querySelectorAll('.cm-line span')]
      .find(span => span.textContent?.trim() === text)?.className
  }

  function check_colors() {
    const string = class_for('"HTML 属性"')
    const number = class_for('0x2a')
    const literal = class_for('true')
    expect(new Set([string, number, literal]).size).toBe(3)
    expect(string && number && literal).toBeTruthy()
    for (const value of ['"true"', '\'42\'', '2026/12', '>-', 'false # 块字符串', '普通标签'])
      expect(class_for(value)).toBe(string)
    expect(class_for('-1.2e+3')).toBe(number)
    for (const value of ['FALSE', 'null', '~'])
      expect(class_for(value)).toBe(literal)
    expect(class_for('# 块注释')).toBeTruthy()
    expect(class_for('# 块注释')).not.toBe(string)
    expect(class_for('true false 0x2a')).toBeUndefined()
    return [string, number, literal]
  }

  const light = check_colors()
  view.dispatch({ effects: theme.reconfigure(theme_extensions('dark')) })
  expect(check_colors().every((className, index) => className !== light[index])).toBe(true)

  const from = source.indexOf('"true"')
  view.dispatch({ changes: { from, to: from + '"true"'.length, insert: '3.5' } })
  expect(class_for('3.5')).toBe(class_for('0x2a'))
})
