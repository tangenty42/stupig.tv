// @vitest-environment happy-dom
import { lintGutter, setDiagnostics } from '@codemirror/lint'
import { EditorView } from '@codemirror/view'
import { expect, it, onTestFinished } from 'vitest'
import { create_stml_lint } from './diagnostics'

it('keeps diagnostic widgets out of the IME text while retaining gutter and range markers', () => {
  const view = new EditorView({
    doc: '中文\n\n正文',
    parent: document.body,
    extensions: [create_stml_lint(() => [], () => {}), lintGutter()],
  })
  onTestFinished(() => view.destroy())
  view.dispatch(setDiagnostics(view.state, [
    { from: 2, to: 2, severity: 'error', message: '行末' },
    { from: 3, to: 4, severity: 'warning', message: '换行' },
    { from: 4, to: 6, severity: 'error', message: '正文' },
  ]))
  expect(view.contentDOM.querySelector('.cm-lintPoint')).toBeNull()
  expect(view.contentDOM.querySelector('.cm-lintRange')?.textContent).toBe('正文')
  expect(view.dom.querySelectorAll('.cm-lint-marker')).toHaveLength(3)
})
