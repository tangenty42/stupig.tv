import type { EditorState, Transaction, TransactionSpec } from '@codemirror/state'
import type { EditorViewConfig, ViewUpdate } from '@codemirror/view'
import type { ContentAttachment, ContentStorySummary, ContentWorkspaceNode } from '@shared/types/content'
import { completionStatus, startCompletion } from '@codemirror/autocomplete'
import { redo, undo } from '@codemirror/commands'
import { setDiagnostics } from '@codemirror/lint'
import { EditorView, keymap } from '@codemirror/view'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { computed, effectScope, nextTick, reactive, ref, watch } from 'vue'
import { editor_config } from '../editor/editor-config'
import { useStmlEditor } from './editor'

const boundary = vi.hoisted(() => ({ views: [] as unknown[], lifecycle: [] as string[] }))
// Only the DOM view is replaced. Transactions, history, extensions, search,
// lint, Vue watchers and the scroll-sync owner run their real implementations.
vi.mock('@codemirror/view', async (original) => {
  const actual = await original<typeof import('@codemirror/view')>()
  class TestView {
    state: EditorState
    contentDOM = new EventTarget()
    scrollDOM = Object.assign(new EventTarget(), { scrollTop: 0, scrollLeft: 0, scrollHeight: 3000, clientHeight: 400, scrollWidth: 800, clientWidth: 500 })
    focus = vi.fn()
    requestMeasure = vi.fn((request?: { read: (view: EditorView) => unknown, write?: (value: unknown, view: EditorView) => void }) => {
      if (request) {
        const self = this as unknown as EditorView
        request.write?.(request.read(self), self)
      }
    })

    destroy = vi.fn(() => boundary.lifecycle.push('destroy'))
    plugin = () => null
    posAtCoords = () => null
    readonly dispatchTransactions: EditorViewConfig['dispatchTransactions']
    constructor(options: EditorViewConfig & { state: EditorState }) {
      this.state = options.state
      this.dispatchTransactions = options.dispatchTransactions
      boundary.views.push(this)
    }

    dispatch = (spec: TransactionSpec | Transaction) => {
      const transaction = 'startState' in spec ? spec : this.state.update(spec)
      if (this.dispatchTransactions)
        this.dispatchTransactions([transaction], this as unknown as EditorView)
      else
        this.update([transaction])
    }

    update([transaction]: readonly [Transaction]) {
      const startState = this.state
      this.state = transaction.state
      const update = { view: this, startState, state: this.state, transactions: [transaction], changes: transaction.changes, docChanged: transaction.docChanged } as unknown as ViewUpdate
      for (const listener of this.state.facet(actual.EditorView.updateListener))
        listener(update)
    }
  }
  Object.setPrototypeOf(TestView, actual.EditorView)
  return { ... actual, EditorView: TestView }
})

const fixtures: ReturnType<typeof setup>[] = []
const baseline = '---\ntitle: 编辑器验收\ntime: 2026/10/18\n---\n\n<p>alpha alpha</p>\n'
let theme = ref<'light' | 'dark'>('light')
let window_target: EventTarget

beforeEach(() => {
  boundary.views.length = 0
  boundary.lifecycle.length = 0
  theme = ref('light')
  window_target = Object.assign(new EventTarget(), { scrollX: 0, scrollY: 0, scrollTo: vi.fn() })
  vi.stubGlobal('document', Object.assign(new EventTarget(), { activeElement: null, visibilityState: 'visible', hasFocus: () => true }))
  const remove = window_target.removeEventListener.bind(window_target)
  vi.spyOn(window_target, 'removeEventListener').mockImplementation((... args) => {
    if (args[0] === 'resize')
      boundary.lifecycle.push('detach')
    remove(... args)
  })
  for (const [name, value] of Object.entries({ ref, computed, reactive, watch, nextTick, window: window_target }))
    vi.stubGlobal(name, value)
  vi.stubGlobal('useMyColorMode', () => theme)
})

afterEach(() => {
  for (const fixture of fixtures.splice(0))
    fixture.unmount()
  vi.unstubAllGlobals()
})

function setup(source = baseline, legal_entry_id?: string) {
  const scope = effectScope()
  const mounts: (() => void)[] = []
  const unmounts: (() => void)[] = []
  vi.stubGlobal('onMounted', (fn: () => void) => mounts.push(fn))
  vi.stubGlobal('onBeforeUnmount', (fn: () => void) => unmounts.push(fn))
  const model = ref(source)
  const mode = ref<'edit' | 'preview'>('edit')
  const fullscreen = ref(false)
  const readonly = ref(false)
  const allow_write = ref(true)
  const write_guard = vi.fn(() => allow_write.value)
  const history_key = ref(0)
  const attachments = ref<ContentAttachment[]>([])
  const stories = ref<ContentStorySummary[]>([])
  const folders = ref<string[]>([])
  const on_lint = vi.fn()
  const warn_attachment = vi.fn()
  const preview = Object.assign(new EventTarget(), { querySelector: () => null }) as unknown as HTMLElement
  const api = scope.run(() => useStmlEditor({ model, host: ref(), preview_pane: ref(preview), fullscreen, mode, readonly: () => readonly.value,
    config: editor_config(legal_entry_id ? 'legal' : 'story'),
    entry_id: () => legal_entry_id ?? null,
    nodes: () => folders.value.map((path, index) => ({ id: index + 1, path, name: path, parent_id: 0, kind: 'folder', version: '1' })),
    allow_write: write_guard,
    history_key: () => history_key.value,
    sources: { attachments: () => attachments.value, stories: () => stories.value, story_id: () => null, folders: () => folders.value },
    on_lint, warn_attachment, on_files_pasted: vi.fn(), on_references: vi.fn(),
    lookup_references: async ({ ids, names }) => ({ ids: ids.map(() => null), names: names.map(() => []) }),
  }))!
  let live = true
  return {
    api, model, mode, fullscreen, preview, readonly, allow_write, write_guard, history_key, attachments, stories, folders, on_lint, warn_attachment,
    mount() {
      mounts.forEach(fn => fn())
      return boundary.views.at(- 1) as EditorView
    },
    unmount() {
      if (! live)
        return
      live = false
      unmounts.forEach(fn => fn())
      scope.stop()
    },
  }
}

function create(source?: string, legal_entry_id?: string) {
  const fixture = setup(source, legal_entry_id)
  fixtures.push(fixture)
  return fixture
}

it.each([
  ['Backspace', ''],
  ['Delete', ''],
  ['Delete', '<p>正文</p>'],
])('%s joins lines at a point diagnostic before "%s" and supports undo', (key, body) => {
  const prefix = '---\ntitle: 协议\n---'
  const source = `${prefix}\n${body}\n`
  const { mount } = create(source, '17')
  const view = mount()
  const from = prefix.length + Number(key === 'Backspace')
  view.dispatch(setDiagnostics(view.state, [{ from, to: from, severity: 'error', message: 'LE05' }]))
  view.dispatch({ selection: { anchor: from } })
  const bindings = view.state.facet(keymap).flat().filter(binding => binding.key === key)
  expect(bindings.some(binding => binding.run?.(view))).toBe(true)
  expect(view.state.doc.toString()).toBe(`${prefix}${body}\n`)
  expect(view.state.selection.main.head).toBe(prefix.length)
  expect(undo(view)).toBe(true)
  expect(view.state.doc.toString()).toBe(source)
})

it.each([
  ['Backspace', '甲丙丁'],
  ['Delete', '甲乙丁'],
])('%s removes the adjacent character at a mid-line diagnostic', (key, expected) => {
  const view = create('甲乙丙丁', '17').mount()
  view.dispatch(setDiagnostics(view.state, [{ from: 2, to: 2, severity: 'error', message: 'LE05' }]))
  view.dispatch({ selection: { anchor: 2 } })
  const bindings = view.state.facet(keymap).flat().filter(binding => binding.key === key)
  expect(bindings.some(binding => binding.run?.(view))).toBe(true)
  expect(view.state.doc.toString()).toBe(expected)
  expect(undo(view)).toBe(true)
  expect(view.state.doc.toString()).toBe('甲乙丙丁')
})

it.each([
  ['story', 'att://'],
  ['legal', 'legal-id://6'],
  ['story', 'att-id://999'],
])('updates the %s draft model with %s and unrelated edits even before lookup completes', async (kind, address) => {
  const source = '---\ntitle: 示例\n---\n<content-card src="" />'
  const { api, model, mount } = create(source, kind === 'legal' ? '7' : undefined)
  const view = mount()
  view.dispatch({ changes: { from: source.indexOf('""') + 1, insert: address }, userEvent: 'input.type' })
  const incomplete = source.replace('""', `"${address}"`)
  expect(model.value).toBe(incomplete)
  await nextTick()
  const paragraph = '\n<p>另一个段落</p>'
  view.dispatch({ changes: { from: view.state.doc.length, insert: paragraph }, userEvent: 'input.type' })
  expect(model.value).toBe(incomplete + paragraph)
  expect(api.format_for_save()).toBe(incomplete + paragraph)
  expect(undo(view)).toBe(true)
  expect(model.value).toBe(incomplete)
})

it('validates legal front matter without requiring story dates before and after mount', () => {
  const source = '---\ntitle: 协议\ndescription: 说明\n---\n\n<p>正文</p>\n'
  const { api, mount } = create(source, '17')
  expect(api.validate(source).filter(issue => issue.severity === 'error')).toEqual([])
  mount()
  expect(api.validate().filter(issue => issue.severity === 'error')).toEqual([])
})

it('keeps the story directory warning and suppresses only explicitly marked policy formatting warnings', async () => {
  const archive = create(`${baseline}<link-card src="att-id://1">打开</link-card>`)
  archive.folders.value = ['资料']
  archive.mount()
  await nextTick()
  expect(archive.api.validate().find(item => item.code === 'W44')?.severity).toBe('warning')
  expect(archive.api.validate(`${baseline}<link-card src="att-id://1">打开</link-card>`).some(item => item.code === 'W44')).toBe(true)
  const policy = create('---\ntitle: 文档\n---\n\n<p>测试</p> <!-- suppress: W18 -->  \n\n<p>第二行</p>  \n', '17')
  policy.mount()
  expect(policy.api.validate().filter(item => item.code === 'W18').map(item => item.line)).toEqual([7])
})

it('normalizes a recovered two-part reference before locating subsequent errors', () => {
  const body = '---\ntitle: 协议\n---\n\n<image-card src="att-id://64" />\n\n<good>正文错误</good>'
  const display = body.replace('att-id://64', 'att-id://64\u2002att://current/')
  const { api, mount } = create(display, '17')
  const errors = (issues: ReturnType<typeof api.validate>) => issues.filter(issue => issue.severity === 'error')
  const original = errors(api.validate(body))
  expect(original.length).toBeGreaterThan(0)
  const view = mount()
  expect(view.state.sliceDoc()).toBe(body)
  expect(errors(api.validate())).toEqual(original)
})

const cover_image: ContentWorkspaceNode = {
  id: 42, path: '封面.png', name: '封面.png', kind: 'file', parent_id: 1, version: 'v',
  attachment: { file_name: '封面.png', is_image: true, mime_type: 'image/png', file_size: 1, url: null },
}

it('allows dropping on the cover while the editor is still parsing a long body', () => {
  const source = baseline.replace('time:', 'cover: \ntime:') + '<p>正文</p>\n'.repeat(5000)
  const { api, mount, warn_attachment } = create(source)
  const view = mount()
  api.handle_attachment_drop(source.indexOf('cover: ') + 'cover: '.length, [cover_image])
  expect(view.state.sliceDoc()).toBe(source.replace('cover: ', 'cover: att-id://42'))
  expect(warn_attachment).not.toHaveBeenCalled()
})

it.each([
  ['cover:', 'cover: att-id://42'],
  ['cover: ', 'cover: att-id://42'],
  ['cover: # 留下', 'cover: att-id://42 # 留下'],
  ['cover: "att-id://1" # 留下', 'cover: "att-id://42" # 留下'],
  ['cover: \'https://example.org/old\'', 'cover: \'att-id://42\''],
  ['cover: |- # 留下\n  att-id://1', 'cover: |- # 留下\n  att-id://42'],
  ['cover: |- # 留下', 'cover: |- # 留下\n  att-id://42'],
])('replaces only the cover value in %j, in one undo step', (before, after) => {
  const source = baseline.replace('time:', `${before}\ntime:`)
  const { api, mount, warn_attachment } = create(source)
  const view = mount()
  expect(api.handle_attachment_drop(source.indexOf(before) + (before.includes(' #') ? before.indexOf(' #') : before.length), [cover_image])).toBe(true)
  expect(view.state.sliceDoc()).toBe(source.replace(before, after))
  expect(warn_attachment).not.toHaveBeenCalled()
  expect(undo(view)).toBe(true)
  expect(view.state.sliceDoc()).toBe(source)
})

it.each([
  ['multiple files', [cover_image, { ... cover_image, id: 43 }]],
  ['a folder', [{ ... cover_image, kind: 'folder', attachment: undefined }]],
  ['a non-image', [{ ... cover_image, attachment: { ... cover_image.attachment!, is_image: false } }]],
  ['a private image', [{ ... cover_image, attachment: { ... cover_image.attachment!, is_private: true } }]],
  ['an invalid ID', [{ ... cover_image, id: 0 }]],
] as const)('rejects %s as a cover without changing the editor', (_reason, nodes) => {
  const source = baseline.replace('time:', 'cover: https://example.org/old\ntime:')
  const { api, mount, warn_attachment } = create(source)
  const view = mount()
  const state = view.state
  expect(api.handle_attachment_drop(source.indexOf('cover:'), nodes)).toBe(true)
  expect(warn_attachment).toHaveBeenCalledOnce()
  expect(view.state).toBe(state)
  expect(undo(view)).toBe(false)
})

it('recognizes only the story header field, ignoring lookalikes in text and legal documents', () => {
  const source = '---\ntitle: Test\ndescription: |\n  cover: abc\n---\n\n<p>cover: xyz</p>\n'
  const story = create(source)
  story.mount()
  expect(story.api.handle_attachment_drop(source.indexOf('abc'), [cover_image])).toBe(true)
  expect(story.warn_attachment).toHaveBeenCalledOnce()
  expect(story.api.handle_attachment_drop(source.indexOf('xyz'), [cover_image])).toBe(false)
  const legal = create(source.replace('description: |\n  ', ''), '17')
  legal.mount()
  expect(legal.api.handle_attachment_drop(legal.model.value.indexOf('abc'), [cover_image])).toBe(true)
  expect(legal.warn_attachment).toHaveBeenCalledOnce()
})

const folder: ContentWorkspaceNode = { ... cover_image, kind: 'folder', attachment: undefined }
const text_file = { ... cover_image, id: 43, attachment: { ... cover_image.attachment!, is_image: false } }

it.each([
  ['<image-card src="old?x=1#fragment" alt="留着" />', 'old?x=1#fragment', cover_image],
  ['<file-card src=\'\' alt="留着">描述</file-card>', '', text_file],
  ['<link-card src="https://example.org">跳转</link-card>', 'https://example.org', text_file],
  ['<file-card src=old />', 'old', folder],
  ['<link-card src="old" />', 'old', folder],
] as const)('replaces just the address in %s', (card, value, node) => {
  const source = baseline + card
  const { api, mount, warn_attachment } = create(source)
  const view = mount()
  const from = value ? source.indexOf(value) : source.indexOf('\'\'') + 1
  expect(api.handle_attachment_drop(from + Math.floor(value.length / 2), [node])).toBe(true)
  expect(view.state.sliceDoc()).toBe(`${source.slice(0, from)}att-id://${node.id}${source.slice(from + value.length)}`)
  expect(warn_attachment).not.toHaveBeenCalled()
  expect(undo(view)).toBe(true)
  expect(view.state.sliceDoc()).toBe(source)
})

it.each([
  ['<file-card src="o|ld" />', [cover_image, text_file]],
  ['<link-card src="|" />', [folder, cover_image]],
  ['<image-card src="|" />', [text_file]],
  ['<image-card src="|" />', [folder]],
  ['<link-card src="o|ld">说明</link-card>', [folder]],
  ['<content-card src="o|ld" />', [cover_image]],
  ['<iframe-card src="o|ld" />', [cover_image]],
  ['<img src="o|ld">', [cover_image]],
  ['<file-card src="o|ld" src="another" />', [cover_image]],
  ['<file-card src="o|ld />', [cover_image]],
  ['<file-card src= |/>', [cover_image]],
  ['<file-card src=old|/>', [cover_image]],
  ['<file-card src="old" alt="|">正文</file-card>', [cover_image]],
  ['<file-card s|rc="old" />', [cover_image]],
  ['<pre><file-card src="o|ld" /></pre>', [cover_image]],
  ['<ul>|</ul>', [cover_image]],
  ['<table><tr>|</tr></table>', [cover_image]],
  ['<p>one &am|p; two</p>', [cover_image]],
  ['<p>one</|p>', [cover_image]],
  ['<code>te|xt</code>', [cover_image]],
  ['<!-- he|re -->', [cover_image]],
  ['<!-- here|', [cover_image]],
  ['<file-card alt="here|', [cover_image]],
  ['<p>|</p>', []],
  ['<p>|</p>', [{ ... folder, system_folder: 'current' }]],
  ['---\ntitle: Te|st\n---\n', [cover_image]],
  ['---\ntitle: T\ncover: # 留|下\n---\n', [cover_image]],
  ['---\ntitle: T\ncover: [a, |b]\n---\n', [cover_image]],
  ['---\ntitle: T\ncover: |\n', [cover_image]],
] as const)('rejects the whole drop in %s before asking about folders', (marked, nodes) => {
  const source = (marked.startsWith('---') ? '' : baseline) + marked
  const { api, mount, warn_attachment } = create(source.replace('|', ''))
  const view = mount()
  const state = view.state
  expect(api.handle_attachment_drop(source.indexOf('|'), nodes)).toBe(true)
  expect(warn_attachment).toHaveBeenCalledOnce()
  expect(view.state).toBe(state)
  expect(undo(view)).toBe(false)
})

it('inserts legal attachments as separate cards and returns to the visible editor for diagnostics', async () => {
  const fixture = create('---\ntitle: 协议\n---\n\n<p>正文</p>\n', '17')
  const view = fixture.mount()
  const cards = ['<file-card src="att-id://1" />', '<file-card src="att-id://2" />']
  fixture.api.track_attachment_insertion(view.state.doc.length)(cards)
  expect(view.state.doc.toString()).toBe(`---\ntitle: 协议\n---\n\n<p>正文</p>\n${cards.join('')}`)
  expect(view.state.doc.toString()).not.toContain('<carousel>')
  fixture.mode.value = 'preview'
  fixture.api.jump_to_line(3)
  await nextTick()
  expect(fixture.mode.value).toBe('edit')
  expect(view.state.selection.main.head).toBe(3)
  fixture.api.jump_to_line(view.state.doc.length + 20)
  expect(view.state.selection.main.head).toBe(3)
})

it('keeps the open editor when the lease changes and isolates undo from earlier writers', async () => {
  const { api, model, history_key, mount } = create()
  const view = mount()
  api.insert_at_position('before release', model.value.length)
  api.search.open_search()
  api.search.query = 'alpha'
  history_key.value ++
  await nextTick()
  expect(api.search.open).toBe(true)
  expect(api.search.query).toBe('alpha')
  expect(undo(view)).toBe(false)
  model.value = 'other editor'
  await nextTick()
  expect(undo(view)).toBe(false)
  api.insert_at_position('after acquiring', model.value.length)
  expect(undo(view)).toBe(true)
  expect(model.value).toBe('other editor')
})

it('locks editing immediately without remounting', async () => {
  const { api, model, readonly, mount } = create()
  const view = mount()
  api.insert_at_position('typed', model.value.length)
  api.search.open_search()
  api.search.query = 'alpha'
  api.search.replace = 'LOST'
  await nextTick()
  api.search.find_next()
  const snapshot = model.value
  readonly.value = true
  expect(view.state.readOnly).toBe(true)
  expect(view.state.facet(EditorView.editable)).toBe(false)
  expect(undo(view)).toBe(false)
  api.search.replace_current()
  api.search.replace_all()
  expect(model.value).toBe(snapshot)
  readonly.value = false
  expect(view.state.readOnly).toBe(false)
  expect(view.state.facet(EditorView.editable)).toBe(true)
  api.search.replace_all()
  expect(model.value).toContain('LOST LOST')
  expect(boundary.views).toHaveLength(1)
})

it('blocks undo and redo without consuming the paste when the write permit expires before the read-only state changes', () => {
  const { model, allow_write, mount } = create()
  const view = mount()
  view.dispatch({ changes: { from: baseline.length, insert: 'paste' }, userEvent: 'input.paste' })
  allow_write.value = false
  undo(view)
  expect(view.state.sliceDoc()).toBe(`${baseline}paste`)
  expect(model.value).toBe(view.state.sliceDoc())
  allow_write.value = true
  expect(undo(view)).toBe(true)
  expect(model.value).toBe(baseline)
  allow_write.value = false
  redo(view)
  expect(view.state.sliceDoc()).toBe(baseline)
  expect(model.value).toBe(baseline)
  allow_write.value = true
  expect(redo(view)).toBe(true)
  expect(model.value).toBe(`${baseline}paste`)
})

it('restores the original selection on undo and the paste cursor on redo even after moving away', () => {
  const { mount } = create()
  const view = mount()
  const from = baseline.indexOf('alpha')
  const original = { anchor: from + 5, head: from }
  view.dispatch({ selection: original })
  view.dispatch({ ... view.state.replaceSelection('新内容'), userEvent: 'input.paste' })
  for (let round = 0; round < 3; round ++) {
    if (round === 1)
      view.dispatch({ selection: { anchor: 0 } })
    expect(undo(view)).toBe(true)
    expect(view.state.sliceDoc()).toBe(baseline)
    expect(view.state.selection.main).toMatchObject(original)
    expect(redo(view)).toBe(true)
    expect(view.state.sliceDoc()).toBe(baseline.replace('alpha', '新内容'))
    expect(view.state.selection.main).toMatchObject({ anchor: from + 3, head: from + 3 })
  }
  view.dispatch({ ... view.state.replaceSelection('！'), userEvent: 'input.type' })
  expect(view.state.sliceDoc()).toBe(baseline.replace('alpha', '新内容！'))
})

it('mounts read-only if reference reconciliation began before the editor was ready', () => {
  const { readonly, mount } = create()
  readonly.value = true
  const view = mount()
  expect(view.state.readOnly).toBe(true)
  expect(view.state.facet(EditorView.editable)).toBe(false)
})

it('keeps pre-mount diagnostics and reference changes, then mounts the latest model', () => {
  const { api, model, mount } = create()
  expect(api.editor_ready.value).toBe(false)
  expect(api.issues.value).toEqual([])
  expect(api.validate()).toEqual([])
  model.value = model.value.replace('alpha', 'beta')
  const view = mount()
  expect(view.state.doc.toString()).toBe(model.value)
  expect(view.state.doc.toString()).toContain('beta alpha')
  expect(api.editor_ready.value).toBe(true)
})

it('reports blank-line and tag spelling warnings before mounting and on save validation', () => {
  const { api, model, mount } = create()
  model.value = '---\ntitle: 样例\n---\n<p TITLE="保留">甲</p>\n<p>乙</p>'
  const issues = api.validate(model.value)
  expect(issues).toEqual(expect.arrayContaining([
    expect.objectContaining({ line: 4, severity: 'warning', source: 'format', message: expect.stringContaining('小写') }),
    expect.objectContaining({ line: expect.any(Number), severity: 'warning', source: 'format', message: expect.stringContaining('空行') }),
    expect.objectContaining({ line: 5, code: 'W46', severity: 'warning' }),
  ]))
  expect(issues.every(issue => issue.severity === 'warning')).toBe(true)
  mount()
  expect(api.validate()).toEqual(issues)
})

it('counts the visible end-of-file row in the consecutive blank-line warning', () => {
  const source = `${baseline}\n`
  const { api, mount } = create(source)
  const warning = expect.objectContaining({ line: 8, from: source.length, code: 'W17' })
  expect(api.issues.value).toEqual([warning])
  mount()
  expect(api.validate()).toEqual([warning])
  expect(api.format_for_save()).toBe(baseline)
})

it('validates identical block captions the same way inside a paragraph and at the document root', () => {
  const card = [
    '<image-card src="att-id://20">',
    '  <p>每人记有『德育分』：</p>',
    '',
    '  <ul>',
    '    <li>迟到、自习吵闹、不交作业扣分❌；</li>',
    '    <li>早到打卡、成绩排名靠前加分✅；</li>',
    '  </ul>',
    '</image-card>',
  ]
  const nested = card.map(line => line && `    ${line}`).join('\n')
  const bare = card.join('\n')
  const source = `${baseline}\n<div>\n  <p>\n${nested}\n  </p>\n</div>\n\n${bare}\n`
  const { api, mount } = create(source)
  const from = source.lastIndexOf('<image-card')
  const expected = [expect.objectContaining({ from, code: 'W30', severity: 'warning' })]
  expect(api.issues.value).toEqual(expected)
  const view = mount()
  expect(api.validate()).toEqual(expected)
  const wrapped = `<p>\n${card.map(line => line && `  ${line}`).join('\n')}\n</p>`
  view.dispatch({ changes: { from, to: from + bare.length, insert: wrapped }, userEvent: 'input.paste' })
  expect(api.validate()).toEqual([])
  expect(undo(view)).toBe(true)
  expect(api.validate()).toEqual(expected)
})

it('reports a single nesting error for an explicitly closed table cell before and after mounting', () => {
  const source = '---\ntitle: 样例\n---\n<table><tbody><tr><td>外<td>内</td></td></tr></tbody></table>'
  const { api, mount } = create(source)
  const errors = (issues: ReturnType<typeof api.validate>) => issues.filter(issue => issue.severity === 'error')
  const expected = [expect.objectContaining({ code: 'E35', line: 4, from: source.lastIndexOf('<td>') })]
  expect(errors(api.issues.value)).toEqual(expected)
  expect(errors(api.validate(source))).toEqual(expected)
  mount()
  expect(errors(api.validate())).toEqual(expected)
})

it('keeps a single instance across external updates and inserts at a position within a line', async () => {
  const { api, model, mount } = create()
  const view = mount()
  model.value = 'left right'
  await nextTick()
  expect(view.state.doc.toString()).toBe('left right')
  api.insert_at_position('[a](att://a.txt)', 4)
  expect(model.value).toBe('left[a](att://a.txt) right')
  expect(view.state.selection.main.from).toBe(model.value.indexOf(' right'))
  expect(api.position_at_coords({ x: 0, y: 0 })).toBeNull()
  expect(view.focus).toHaveBeenCalledOnce()
  await nextTick()
  expect(boundary.views).toHaveLength(1)
})

it.each(['undo', 'redo'])('does not append fragments of a previous document on %s after an external replacement', async (command) => {
  const { model, mount } = create()
  const view = mount()
  const from = baseline.indexOf('alpha')
  view.dispatch({ selection: { anchor: from, head: from + 5 } })
  view.dispatch({ ... view.state.replaceSelection('paste'), userEvent: 'input.paste' })
  if (command === 'redo')
    expect(undo(view)).toBe(true)
  await nextTick()
  const replacement = baseline.replace('alpha alpha', '恢复的正文')
  model.value = replacement
  await nextTick()
  const applied = command === 'redo' ? redo(view) : undo(view)
  expect(view.state.sliceDoc()).toBe(replacement)
  expect(applied).toBe(false)
  expect(model.value).toBe(replacement)
})

it.each(['prefix ', 'prefix\t', '---\ncover: '])('inserts directly after existing whitespace in %j', (initial) => {
  const { api, model, mount } = create()
  model.value = `${initial}\nnext line`
  const view = mount()
  const text = '![](att://封面.jpg)'
  api.insert_at_position(text, initial.length)
  expect(model.value).toBe(`${initial}${text}\nnext line`)
  expect(view.state.selection.main.head).toBe(initial.length + text.length)
})

const image_card = '<image-card src="att-id://42" />'
const file_card = '<file-card src="att-id://43" />'

it('undoes a quick attachment replacement separately from the drop that inserted its carousel', () => {
  const { api, mount } = create(baseline)
  const view = mount()
  const at = baseline.indexOf('<p>')
  expect(api.track_attachment_insertion(at)([image_card, file_card])).toBe(true)
  const inserted = view.state.sliceDoc()
  expect(inserted).toContain(`<carousel>${image_card}${file_card}</carousel>`)
  expect(api.handle_attachment_drop(inserted.indexOf('att-id://43') + 5, [cover_image])).toBe(true)
  expect(view.state.sliceDoc()).toBe(inserted.replace('att-id://43', 'att-id://42'))
  expect(undo(view)).toBe(true)
  expect(view.state.sliceDoc()).toBe(inserted)
  expect(undo(view)).toBe(true)
  expect(view.state.sliceDoc()).toBe(baseline)
})

it.each([
  '|<p>后</p>', '<p>前</p>\n|\n<p>后</p>', '<p>前</p>\n|', '<p>图|。</p>', '<p>🎨|图片</p>',
  '<p>|</p>', '<p>前|后</p>', `<p><carousel>${image_card}|${image_card}</carousel></p>`,
  '<blockquote>\n  <p>前</p>\n  |\n  <p>后</p>\n</blockquote>', `<carousel>\n  ${image_card}\n  |\n</carousel>`,
  '<ul><li>|</li></ul>', '<table><tr><td>|</td></tr></table>',
])('inserts at the exact pointer without reformatting %s', (marked) => {
  const source = `---\ntitle: 示例\n---\n\n${marked}\n`
  const { api, mount } = create(source.replace('|', ''))
  const view = mount()
  const at = source.indexOf('|')
  for (const cards of [[image_card], [image_card, file_card]]) {
    expect(api.handle_attachment_drop(at, [cover_image])).toBe(false)
    expect(api.track_attachment_insertion(at)(cards)).toBe(true)
    const inserted = cards.length === 1 || marked.includes('<carousel>') ? cards.join('') : `<carousel>${cards.join('')}</carousel>`
    expect(view.state.sliceDoc()).toBe(source.replace('|', inserted))
    expect(undo(view)).toBe(true)
    expect(view.state.sliceDoc()).toBe(source.replace('|', ''))
  }
})

it('checks uploads before starting and again when the file lands', () => {
  const source = `${baseline}<image-card src="old" />`
  const { api, mount, warn_attachment } = create(source)
  const view = mount()
  const at = source.indexOf('old')
  const pick = { file_name: 'a.png', file: new File([], 'a.png') }
  expect(api.accept_upload(at, [pick, pick])).toBe(false)
  expect(api.accept_upload(at, [{ ... pick, file_name: 'a.txt' }])).toBe(false)
  expect(api.accept_upload(at, [pick])).toBe(true)
  expect(warn_attachment).toHaveBeenCalledTimes(2)
  const insert = api.track_upload_insertion(at)
  const file = { ... cover_image.attachment!, id: 42 }
  view.dispatch({ changes: { from: at, to: at + 3, insert: 'changed' } })
  expect(insert(image_card, file)).toBe(false)
  expect(view.state.sliceDoc()).toBe(source.replace('old', 'changed'))
  expect(api.track_upload_insertion(at)(image_card, file)).toBe(true)
  expect(view.state.sliceDoc()).toBe(source.replace('old', 'att-id://42'))
  expect(view.focus).not.toHaveBeenCalled()
})

it('maps a pending folder drop through intervening edits before inserting', () => {
  const { api, model, mount } = create()
  model.value = 'before\ncover: '
  const view = mount()
  const insert = api.track_attachment_insertion(model.value.length)
  view.dispatch({ changes: { from: 0, insert: 'new line\n' } })
  insert(['![](att://images/photo.png)'])
  expect(model.value).toBe('new line\nbefore\ncover: ![](att://images/photo.png)')
  expect(view.state.selection.main.head).toBe(model.value.length)
})

it('checks the mapped position again when a folder dialog finishes', () => {
  const { api, mount, warn_attachment } = create()
  const view = mount()
  const at = baseline.indexOf('alpha') + 2
  const insert = api.track_attachment_insertion(at)
  view.dispatch({ changes: { from: at - 1, insert: '<code>' } })
  const before = view.state
  expect(insert([image_card])).toBe(false)
  expect(view.state).toBe(before)
  expect(warn_attachment).toHaveBeenCalledOnce()
})

it('inserts a landed upload at its mapped paste position and leaves continued typing focused at the current caret', () => {
  const { api, model, mount } = create()
  model.value = 'before\nafter'
  const view = mount()
  const insert = api.track_upload_insertion(model.value.indexOf('after'))
  view.dispatch({ changes: { from: 0, insert: 'prefix ' } })
  const at = model.value.indexOf('after')
  view.dispatch({ changes: { from: at, insert: 'typed ' }, selection: { anchor: at + 6 } })
  expect(insert('[](att://final.txt)')).toBe(true)
  expect(model.value).toBe('prefix before\n[](att://final.txt)typed after')
  expect(view.state.selection.main.head).toBe(model.value.indexOf('after'))
  expect(view.focus).not.toHaveBeenCalled()
  expect(insert('[](att://second.txt)')).toBe(true)
  expect(model.value).toBe('prefix before\n[](att://final.txt)[](att://second.txt)typed after')
  expect(view.state.selection.main.head).toBe(model.value.indexOf('after'))
})

it('restores the exact upload position after undoing a paste that replaced the surrounding text', () => {
  const { api, mount } = create()
  const view = mount()
  const from = baseline.indexOf('alpha')
  const at = from + 2
  const insert = api.track_upload_insertion(at)
  view.dispatch({ changes: { from, to: from + 5, insert: 'beta' }, userEvent: 'input.paste' })
  expect(undo(view)).toBe(true)
  expect(view.state.sliceDoc()).toBe(baseline)
  expect(insert(image_card)).toBe(true)
  expect(view.state.sliceDoc()).toBe(baseline.slice(0, at) + image_card + baseline.slice(at))
  expect(undo(view)).toBe(true)
  expect(view.state.sliceDoc()).toBe(baseline)
})

it('restores a pending upload point inside redone text', () => {
  const { api, mount } = create()
  const view = mount()
  const from = baseline.indexOf('alpha')
  view.dispatch({ changes: { from, insert: 'beforeafter' }, userEvent: 'input.paste' })
  const insert = api.track_upload_insertion(from + 6)
  expect(undo(view)).toBe(true)
  expect(redo(view)).toBe(true)
  expect(insert(image_card)).toBe(true)
  expect(view.state.sliceDoc()).toBe(baseline.replace('alpha', `before${image_card}afteralpha`))
})

it('maps a pending upload through new typing on a different undo branch', () => {
  const { api, mount } = create()
  const view = mount()
  const from = baseline.indexOf('alpha')
  const insert = api.track_upload_insertion(from + 2)
  view.dispatch({ changes: { from, to: from + 5, insert: 'beta' }, userEvent: 'input.paste' })
  expect(undo(view)).toBe(true)
  view.dispatch({ changes: { from, insert: 'new ' }, userEvent: 'input.type' })
  expect(insert(image_card)).toBe(true)
  expect(view.state.sliceDoc()).toBe(baseline.replace('alpha', `new al${image_card}pha`))
})

it('reports missing and disposed upload insertion targets without changing the document', () => {
  const fixture = create()
  fixture.model.value = 'before\nafter'
  const insert = fixture.api.track_upload_insertion(fixture.model.value.indexOf('after'))
  expect(insert('[](att://not-ready.txt)')).toBe(false)
  expect(fixture.model.value).toBe('before\nafter')
  fixture.mount()
  expect(insert('[](att://ready.txt)')).toBe(true)
  const saved = fixture.model.value
  fixture.unmount()
  expect(insert('[](att://disposed.txt)')).toBe(false)
  expect(fixture.model.value).toBe(saved)
})

it('reports read-only and blocked uploads without losing the tracked insertion position', () => {
  const { api, model, readonly, allow_write, mount } = create()
  model.value = 'before\nafter'
  const view = mount()
  const insert = api.track_upload_insertion(model.value.indexOf('after'))
  readonly.value = true
  expect(insert('[](att://readonly.txt)')).toBe(false)
  readonly.value = false
  allow_write.value = false
  expect(insert('[](att://blocked.txt)')).toBe(false)
  expect(model.value).toBe('before\nafter')
  allow_write.value = true
  view.dispatch({ changes: { from: 0, insert: 'prefix\n' } })
  expect(insert('[](att://ready.txt)')).toBe(true)
  expect(model.value).toBe('prefix\nbefore\n[](att://ready.txt)after')
})

it('reports an upload rejected at dispatch instead of claiming an insertion', () => {
  const { api, model, write_guard, mount } = create()
  model.value = 'before\nafter'
  mount()
  const insert = api.track_upload_insertion(model.value.indexOf('after'))
  write_guard.mockReturnValueOnce(true).mockReturnValue(false)
  expect(insert('[](att://expired.txt)')).toBe(false)
  expect(model.value).toBe('before\nafter')
  write_guard.mockReturnValue(true)
  expect(insert('[](att://ready.txt)')).toBe(true)
  expect(model.value).toBe('before\n[](att://ready.txt)after')
})

it('keeps cursor and both viewport offsets after an external document replacement', async () => {
  const fixture = create()
  fixture.model.value = 'long line\n'.repeat(300)
  const view = fixture.mount()
  view.dispatch({ selection: { anchor: 45, head: 55 } })
  view.scrollDOM.scrollTop = 1400
  view.scrollDOM.scrollLeft = 40
  const saved = fixture.api.capture_position()!
  saved.preview.top = 1100
  fixture.api.restore_position(saved)
  await nextTick()
  fixture.model.value = 'replacement line\n'.repeat(300)
  await nextTick()
  await nextTick()
  expect(view.state.selection.main.anchor).toBe(45)
  expect(view.state.selection.main.head).toBe(55)
  expect(view.scrollDOM.scrollTop).toBe(1400)
  expect(view.scrollDOM.scrollLeft).toBe(40)
  expect(fixture.api.capture_position()?.preview.top).toBe(1100)
})

it('restores the editor position without replaying the old preview height in fullscreen', async () => {
  const fixture = create()
  fixture.model.value = 'long line\n'.repeat(300)
  fixture.fullscreen.value = true
  const view = fixture.mount()
  const saved = fixture.api.capture_position()!
  saved.editor.top = 1400
  saved.preview = { top: 1100, left: 30 }
  fixture.preview.scrollTop = 600

  fixture.api.restore_position(saved)
  await nextTick()

  expect(view.scrollDOM.scrollTop).toBe(1400)
  expect(fixture.preview.scrollTop).toBe(600)
  expect(fixture.preview.scrollLeft).toBe(30)
})

it('clamps a shortened replacement to the new document and scroll edge', async () => {
  const fixture = create()
  fixture.model.value = 'long line\n'.repeat(300)
  const view = fixture.mount()
  view.dispatch({ selection: { anchor: 1000 } })
  view.scrollDOM.scrollTop = 1400
  Object.assign(view.scrollDOM, { scrollHeight: 500 })
  fixture.model.value = 'short'
  await nextTick()
  await nextTick()
  expect(view.state.selection.main.head).toBe(5)
  expect(view.scrollDOM.scrollTop).toBe(100)
})

it('cancels pending focus when the user clicks elsewhere while waiting for write access', async () => {
  const { readonly, mount } = create()
  const view = mount()
  Object.assign(document, { activeElement: view.contentDOM })
  readonly.value = true
  Object.assign(document, { activeElement: null })
  document.dispatchEvent(new Event('pointerdown'))
  readonly.value = false
  await nextTick()
  expect(view.focus).not.toHaveBeenCalled()
})

it('lets user input cancel a pending restore and ignores measurements after disposal', async () => {
  const fixture = create()
  const view = fixture.mount()
  const position = fixture.api.capture_position()!
  position.editor.top = 1500
  fixture.api.restore_position(position)
  window_target.dispatchEvent(new Event('wheel'))
  view.scrollDOM.scrollTop = 300
  await nextTick()
  expect(view.scrollDOM.scrollTop).toBe(300)
  fixture.api.restore_position(position)
  fixture.unmount()
  await nextTick()
  expect(view.scrollDOM.scrollTop).toBe(300)
})

it('uses current reference sources for synchronous save diagnostics', async () => {
  const fixture = create()
  fixture.model.value += '\n<file-card src="att://资料" />\n'
  fixture.mount()
  const before = fixture.api.validate()
  expect(before.some(item => item.message.includes('资料'))).toBe(true)
  fixture.folders.value = ['资料']
  await nextTick()
  expect(fixture.api.validate().some(item => item.message.includes('资料'))).toBe(false)
  const visible = fixture.model.value
  const invalid = fixture.api.validate('not a Front Matter document')
  expect(invalid.some(item => item.severity === 'error')).toBe(true)
  expect(fixture.model.value).toBe(visible)
  expect(fixture.api.validate(visible).some(item => item.severity === 'error')).toBe(false)
})

it.each([{ ending: 'LF', separator: '\n' }, { ending: 'CRLF', separator: '\r\n' }])('formats $ending HTML for publish in one editor history entry', ({ separator }) => {
  const original = '---\ntitle: 示例\n---\n\n<p>文字</p>  \n'
  const source = original.replaceAll('\n', separator)
  const { api, model, mount } = create(source)
  const view = mount()
  expect(model.value).toBe(source)
  expect(view.state.doc.toString()).toBe(original)
  expect(api.format_for_save()).toBe('---\ntitle: 示例\n---\n\n<p>文字</p>\n')
  expect(model.value).toBe(api.format_for_save())
  expect(undo(view)).toBe(true)
  expect(model.value).toBe(original)
})

it.each(['story', 'legal'] as const)('repairs empty cards and surrounding layout in a %s draft in one undo step', (kind) => {
  const source = `---\ntitle: 示例\n${kind === 'legal' ? 'summary: 说明' : 'time: 2026/10/18'}\n---\n<p><link-card src="https://example.com"></link-card></p>`
  const { api, model, mount } = create(source, kind === 'legal' ? '7' : undefined)
  const view = mount()
  expect(api.validate().map(issue => issue.code)).toEqual(expect.arrayContaining(['W32', 'W45', 'W46']))
  expect(api.format_for_save()).toContain('<link-card src="https://example.com" />')
  expect(api.validate(model.value)).toEqual([])
  const formatted = model.value
  expect(undo(view)).toBe(true)
  expect(model.value).toBe(source)
  expect(redo(view)).toBe(true)
  expect(model.value).toBe(formatted)
})

it('writes LF back when publishing a CRLF draft that needs no other format fixes', () => {
  const expected = '---\ntitle: 示例\n---\n\n<p>文字</p>\n'
  const source = expected.replaceAll('\n', '\r\n')
  const { api, model, mount } = create(source)
  const view = mount()
  expect(model.value).toBe(source)
  expect(view.state.doc.toString()).toBe(expected)
  expect(api.format_for_save()).toBe(expected)
  expect(model.value).toBe(expected)
  expect(undo(view)).toBe(false)
})

it('hides named warnings only on the directive line while keeping errors visible and blocking', () => {
  const source = [
    '---',
    'title: 示例',
    'labels:',
    '  - 重复',
    '  - 重复 # suppress: SW01',
    '  - 重复',
    '---',
    '',
    '<p><file-card src="att://本行缺失.txt" /></p>   <!-- suppress: W12 -->',
    '',
    '<!-- suppress: W12 -->',
    '',
    '<p><file-card src="att://其他行缺失.txt" /></p>',
    '',
    '<p><link-card src="story://示例">当前档案</link-card><!-- suppress: SE16 --></p>  ',
    '',
  ].join('\n')
  const { api, mount } = create(source)
  mount()

  const expected = [[6, 'SW01'], [9, 'W29'], [13, 'W12'], [15, 'SE16'], [15, 'W18']]
  expect(api.issues.value.map(({ line, code }) => [line, code])).toEqual(expected)
  expect(api.validate().map(({ line, code }) => [line, code])).toEqual(expected)
  expect(api.format_for_save()).toBe(source)
})

it('preserves search shortcuts, results and mode-switch closing without replacing the view', async () => {
  const { api, mode, mount } = create()
  const view = mount()
  const shortcut = view.state.facet(keymap).flat().find(binding => binding.key === 'Mod-f')!
  expect(shortcut.run!(view)).toBe(true)
  api.search.query = 'alpha'
  await nextTick()
  expect(api.search.match_count).toBe(2)
  const navigation = view.state.facet(keymap).flat().find(binding => binding.key === 'Mod-g')!
  expect(navigation.run!(view)).toBe(true)
  const first_match = view.state.doc.toString().indexOf('alpha')
  expect(view.state.selection.main.from).toBe(first_match)
  expect(navigation.run!(view)).toBe(true)
  expect(view.state.selection.main.from).toBe(first_match + 'alpha '.length)
  expect(navigation.shift!(view)).toBe(true)
  expect(view.state.selection.main.from).toBe(first_match)
  api.search.replace = 'beta'
  api.search.replace_all()
  expect(view.state.doc.toString()).toContain('beta beta')
  startCompletion(view)
  expect(completionStatus(view.state)).toBe('pending')
  const escape = view.state.facet(keymap).flat().find(binding => binding.key === 'Escape')!
  expect(escape.run!(view)).toBe(true)
  expect(api.search.open).toBe(false)
  expect(completionStatus(view.state)).toBe('pending')
  expect(shortcut.run!(view)).toBe(true)
  mode.value = 'preview'
  await nextTick()
  expect(api.search.open).toBe(false)
  expect(boundary.views).toHaveLength(1)
})

it('searches for zero-width matches ahead of an emoji', async () => {
  const { api, model, mount } = create()
  model.value = '---\ntitle: 示例\n---\n<p>🚀</p>'
  const view = mount()
  api.search.open_search()
  api.search.match_regexp = true
  api.search.query = '(?=🚀)'
  await nextTick()
  expect(api.search.match_count).toBe(1)
  api.search.find_next()
  expect(view.state.selection.main.from).toBe(model.value.indexOf('🚀'))
})

it('reconfigures the theme in place and detaches scrolling before destroying the view', async () => {
  const fixture = create()
  const view = fixture.mount()
  expect(view.state.facet(EditorView.darkTheme)).toBe(false)
  theme.value = 'dark'
  fixture.fullscreen.value = true
  await nextTick()
  await nextTick()
  expect(view.state.facet(EditorView.darkTheme)).toBe(true)
  const spy = vi.spyOn(window_target, 'addEventListener')
  fixture.unmount()
  expect(boundary.lifecycle).toEqual(['detach', 'destroy'])
  expect(fixture.api.editor_ready.value).toBe(false)
  await nextTick()
  expect(spy).not.toHaveBeenCalled()
})

it.each(['unmount', 'leave-fullscreen'] as const)('does not reattach a pending fullscreen continuation after %s', async (action) => {
  const fixture = create()
  fixture.mount()
  await nextTick()
  const pending: (() => void)[] = []
  vi.stubGlobal('nextTick', () => new Promise<void>(resolve => pending.push(resolve)))
  const add = vi.spyOn(window_target, 'addEventListener')
  fixture.fullscreen.value = true
  await nextTick()
  expect(pending).toHaveLength(1)
  if (action === 'unmount')
    fixture.unmount()
  else
    fixture.fullscreen.value = false
  await nextTick()
  pending.forEach(resolve => resolve())
  await nextTick()
  expect(add).not.toHaveBeenCalled()
})
