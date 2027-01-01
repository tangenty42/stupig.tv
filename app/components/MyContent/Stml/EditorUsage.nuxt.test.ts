import type { ContentStorySummary } from '@shared/types/content'
import type { ReferenceEditorLookup } from '@stupig/stml/reference-editor-types'
import { acceptCompletion, closeCompletion, completionStatus, currentCompletions, setSelectedCompletion, startCompletion } from '@codemirror/autocomplete'
import { history, redo, undo } from '@codemirror/commands'
import { EditorView } from '@codemirror/view'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { referenced_attachment_keys } from '@shared/content/references/attachment-usage'
import { parseArchive } from '@stupig/stml'
import { formatStmlForSave, stmlEditor } from '@stupig/stml/editor'
import { createReferenceEditor } from '@stupig/stml/reference-editor'
import { referenceOccurrences } from '@stupig/stml/reference-occurrences'
import { expect, it, onTestFinished, vi } from 'vitest'
import { defineComponent, h, nextTick, ref, Transition } from 'vue'
import { create_stml_completion } from '~/features/content/stml/editor/completions'
import Editor from './Editor.vue'

const toast = vi.hoisted(() => vi.fn())
mockNuxtImport('useMyToast', () => () => ({ warn: toast, error: toast }))

function entry_completion(refs: ReturnType<typeof createReferenceEditor>) {
  return create_stml_completion({
    stories: () => [], story_id: () => null, attachments: () => [], folders: () => [], search_entries: refs.searchEntries,
  }).completion
}

async function select_entry(view: EditorView, name: string) {
  startCompletion(view)
  await expect.poll(() => currentCompletions(view.state)[0]?.label).toBe(name)
  await expect.poll(() => acceptCompletion(view)).toBe(true)
}

async function focus_editor(view: EditorView) {
  // Happy DOM tracks activeElement but does not focus a native browser window.
  const has_focus = vi.spyOn(view.dom.ownerDocument, 'hasFocus').mockReturnValue(true)
  onTestFinished(() => has_focus.mockRestore())
  view.focus()
  expect(view.hasFocus).toBe(true)
  await expect.poll(() => view.dom.classList.contains('cm-focused')).toBe(true)
}

it('requires a second choice even for a single policy version in the legal editor', async () => {
  const kind = 'legal'
  const lookup: ReferenceEditorLookup = async ({ ids, names }) => ({
    ids: ids.map(id => ({ ... id, name: '隐私政策' })),
    names: names.map(request => [{ scheme: 'legal', id: '8', key: 'privacy', name: '隐私政策', version: request.search ? 3 : request.version }]),
  })
  const refs = createReferenceEditor({ kind, scope: () => '1', lookup, report: () => {} })
  const doc = '---\ntitle: Test\n---\n\n<link-card src="legal://privacy">协议</link-card>'
  const view = new EditorView({ extensions: [stmlEditor({ kind, completion: entry_completion(refs) }), refs.extension], parent: document.body })
  onTestFinished(() => view.destroy())
  refs.load(view, '')
  view.dispatch({ changes: { from: 0, insert: doc }, userEvent: 'input.type' })
  const read = () => refs.snapshot(view.state)
  expect(read().source).toBe(doc)
  expect(read().problem?.message).toContain('数字版号')
  const anchor = read().text.indexOf('legal') + 2
  view.dispatch({ selection: { anchor } })
  await select_entry(view, 'legal://')
  expect(read().text).toContain('legal://">协议</link-card>')
  await expect.poll(() => currentCompletions(view.state).map(item => item.label)).toEqual(['隐私政策'])
  await expect.poll(() => acceptCompletion(view)).toBe(true)
  await expect.poll(() => currentCompletions(view.state).map(item => item.detail)).toEqual(['最新版', '第 3 版'])
  expect(read().text).toContain('legal://privacy/">协议</link-card>')
  expect(read().source).toBe(doc.replace('legal://privacy', 'legal://privacy/'))
  expect(read().problem).not.toBeNull()
  await expect.poll(() => acceptCompletion(view)).toBe(true)
  await expect.poll(() => read().source).toContain('legal-id://8/latest">协议</link-card>')
  expect(read().text).toBe(read().source)
})

it.each(['', 'legal-id://8', 'legal-id://8/latest', 'legal-id://8/3'])('opens the full policy list before choosing a version in src="%s"', async (original) => {
  const card = (src: string) => `---\ntitle: Test\n---\n\n<p><content-card src="${src}">aaa</content-card></p>`
  const doc = card(original)
  const lookupReferences = vi.fn<ReferenceEditorLookup>(async ({ ids, names }) => ({
    ids: ids.map(id => ({ ... id, name: '隐私政策' })),
    names: names.map(request => request.entryId === '8'
      ? [
          { scheme: 'legal', id: '8', key: 'privacy', name: '隐私政策', version: 10 },
          { scheme: 'legal', id: '8', key: 'privacy', name: '隐私政策', version: 3 },
          { scheme: 'legal', id: '8', key: 'privacy', name: '旧版隐私说明', version: 1 },
        ]
      : [
          { scheme: 'legal', id: '8', key: 'privacy', name: '隐私政策', version: 10 },
          { scheme: 'legal', id: '9', key: 'terms', name: '用户协议', version: 2 },
        ]),
  }))
  const wrapper = await mountSuspended(Editor, {
    attachTo: document.body,
    props: { kind: 'legal', entryId: '1', modelValue: doc, lookupReferences },
    global: { stubs: { MyIcon: true } },
  })
  onTestFinished(() => wrapper.unmount())
  await expect.poll(() => wrapper.find('.cm-editor').exists()).toBe(true)
  const view = EditorView.findFromDOM(wrapper.get<HTMLElement>('.cm-editor').element)!
  await focus_editor(view)
  view.dispatch({ selection: { anchor: doc.indexOf('">aaa') } })
  const rows = () => currentCompletions(view.state).map(({ label, detail }) => [label, detail])
  const entries = [['隐私政策', 'privacy'], ['用户协议', 'terms']]
  startCompletion(view)
  if (! original) {
    await expect.poll(rows).toEqual([['legal://', '协议与政策']])
    expect(lookupReferences.mock.calls.flatMap(([query]) => query.names)).toEqual([])
    await expect.poll(() => acceptCompletion(view)).toBe(true)
    expect(view.state.sliceDoc()).toBe(card('legal://'))
  }
  await expect.poll(rows).toEqual(entries)
  expect(lookupReferences.mock.calls.flatMap(([query]) => query.names)).toContainEqual(expect.objectContaining({ scheme: 'legal', name: '', search: true }))
  expect(lookupReferences.mock.calls.flatMap(([query]) => query.names).some(item => item.entryId)).toBe(false)
  await expect.poll(() => acceptCompletion(view)).toBe(true)
  await expect.poll(rows).toEqual([['隐私政策', '最新版'], ['隐私政策', '第 10 版'], ['隐私政策', '第 3 版'], ['旧版隐私说明', '第 1 版']])
  const prefix = card('legal://privacy/')
  expect(view.state.sliceDoc()).toBe(prefix)
  expect(view.state.selection.main.head).toBe(prefix.indexOf('/">aaa') + 1)
  closeCompletion(view)
  expect(view.state.sliceDoc()).toBe(prefix)
  startCompletion(view)
  await expect.poll(() => rows().length).toBe(4)
  view.dispatch({ effects: setSelectedCompletion(3) })
  await expect.poll(() => acceptCompletion(view)).toBe(true)
  expect(view.state.sliceDoc()).toBe(card('legal-id://8/1'))
  expect(undo(view)).toBe(true)
  expect(view.state.sliceDoc()).toBe(prefix)
  expect(undo(view)).toBe(true)
  if (! original) {
    expect(view.state.sliceDoc()).toBe(card('legal://'))
    expect(undo(view)).toBe(true)
  }
  expect(view.state.sliceDoc()).toBe(doc)
})

it.each(['story', 'legal'] as const)('keeps %s paste history when undo runs before the parent model renders', async (kind) => {
  const doc = '---\ntitle: Test\n---\n\n<p>XY</p>'
  const model = ref(doc)
  const host = defineComponent({
    setup: () => () => h(Editor, {
      'kind': kind,
      'entryId': '1',
      'modelValue': model.value,
      'onUpdate:modelValue': (value) => { model.value = value },
    }),
  })
  const wrapper = await mountSuspended(host, { attachTo: document.body, global: { stubs: { MyIcon: true } } })
  onTestFinished(() => wrapper.unmount())
  await expect.poll(() => wrapper.find('.cm-editor').exists()).toBe(true)
  const view = EditorView.findFromDOM(wrapper.get<HTMLElement>('.cm-editor').element)!
  view.dispatch({ selection: { anchor: doc.indexOf('Y') } })
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: { getData: (key: string) => key === 'text/plain' ? '粘贴' : '' } })
  view.contentDOM.dispatchEvent(event)
  expect(view.state.sliceDoc()).toBe(doc.replace('XY', 'X粘贴Y'))
  expect(undo(view)).toBe(true)
  await nextTick()
  expect(model.value).toBe(doc)
  expect(view.state.sliceDoc()).toBe(doc)
  expect(redo(view)).toBe(true)
  await nextTick()
  expect(view.state.sliceDoc()).toBe(doc.replace('XY', 'X粘贴Y'))
  expect(model.value).toBe(view.state.sliceDoc())
  expect(undo(view)).toBe(true)
  await nextTick()
  expect(view.state.sliceDoc()).toBe(doc)
})

it('copies exact attachment identities across editors in one workspace and keeps foreign references unresolved', async () => {
  const lookup: ReferenceEditorLookup = async ({ ids, names }) => ({
    ids: ids.map(id => ({ ... id, name: 'note.txt' })),
    names: names.map(() => []),
  })
  function editor(scope: string, body = '') {
    const refs = createReferenceEditor({ kind: 'story', scope: () => scope, lookup, report: () => {} })
    const source = `---\ntitle: Test\n---\n\n${body}`
    const view = new EditorView({ doc: source, extensions: [history(), stmlEditor({ kind: 'story', lint: false }), refs.extension], parent: document.body })
    onTestFinished(() => view.destroy())
    refs.load(view, source)
    return { view, read: () => refs.snapshot(view.state) }
  }

  const body = '<file-card src="att-id://21" />\n<p>说明</p>'
  const source = editor('1', body)
  await expect.poll(() => source.read().targets[0]?.name).toBe('note.txt')
  expect(source.view.dom.querySelector('.cm-reference-att')?.textContent).toBe('att-id://21')
  expect(source.read().text).toContain(body)
  source.view.dispatch({ selection: { anchor: source.view.state.doc.length - body.length, head: source.view.state.doc.length } })
  const clipboard = new Map<string, string>()
  function send(view: EditorView, type: 'copy' | 'paste') {
    const event = new Event(type, { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: { getData: (key: string) => clipboard.get(key) ?? '', setData: clipboard.set.bind(clipboard) } })
    view.contentDOM.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  }
  const main = source.view.state.selection.main
  const idFrom = source.read().text.indexOf('att-id://21')
  source.view.dispatch({ selection: { anchor: idFrom, head: idFrom + 'att-id://21'.length }, userEvent: 'select.pointer' })
  send(source.view, 'copy')
  expect(clipboard.get('text/plain')).toBe('att-id://21')
  source.view.dispatch({ selection: main })
  send(source.view, 'copy')
  expect(clipboard.get('text/plain')).toBe(body)
  clipboard.set('text/plain', body.replaceAll('\n', '\r\n'))

  const same = editor('1')
  same.view.dispatch({ selection: { anchor: same.view.state.doc.length } })
  send(same.view, 'paste')
  await expect.poll(() => same.read().source).toContain(body)

  const foreign = editor('2')
  foreign.view.dispatch({ selection: { anchor: foreign.view.state.doc.length } })
  send(foreign.view, 'paste')
  expect(foreign.read().text).toContain(body)
  expect(foreign.read().source).toBe(foreign.view.state.sliceDoc())
  expect(foreign.read().problem).not.toBeNull()
  foreign.view.dispatch({ ... foreign.view.state.replaceSelection('!'), userEvent: 'input.type' })
  expect(undo(foreign.view)).toBe(true)
  expect(foreign.read().text).toContain(body)
  expect(undo(foreign.view)).toBe(true)
  expect(foreign.read().text).not.toContain(body)
  expect(redo(foreign.view)).toBe(true)
  expect(foreign.read().text).toContain(body)
  expect(foreign.read().problem).not.toBeNull()
})

it.each(['/latest', '/3'])('keeps a story ID with %s invalid until the author removes the version', async (version) => {
  const lookup: ReferenceEditorLookup = async ({ ids }) => ({
    ids: ids.map(id => ({ ... id, name: '档案' })), names: [],
  })
  const references = createReferenceEditor({ kind: 'story', scope: () => '1', lookup, report: () => {} })
  const doc = `---\ntitle: Test\n---\n\n<content-card src="story-id://21${version}?view=all#section" />`
  const view = new EditorView({ doc, extensions: references.extension, parent: document.body })
  onTestFinished(() => view.destroy())
  references.load(view, doc)
  const read = () => references.snapshot(view.state)
  expect(read()).toMatchObject({ source: doc, problem: { from: doc.indexOf('story-id://') } })
  expect(read().problem?.pending).not.toBe(true)
  const from = doc.indexOf(version)
  view.dispatch({ changes: { from, to: from + version.length }, userEvent: 'delete.selection' })
  await expect.poll(() => read().source).toBe(doc.replace(version, ''))
})

it('keeps the original identity when a temporary name lookup finishes after the author restores the name', async () => {
  type LookupResult = Awaited<ReturnType<ReferenceEditorLookup>>
  let finish_temporary: ((result: LookupResult) => void) | undefined
  let current_title = '原档案'
  const lookup: ReferenceEditorLookup = ({ ids, names }) => names.length
    ? new Promise((resolve) => { finish_temporary = resolve })
    : Promise.resolve({ ids: ids.map(id => ({ ... id, name: current_title })), names: [] })
  const references = createReferenceEditor({ kind: 'story', scope: () => '1', lookup, report: () => {} })
  const source = '---\ntitle: Test\n---\n\n<content-card src="story-id://21" />'
  const view = new EditorView({ doc: source, extensions: references.extension, parent: document.body })
  onTestFinished(() => view.destroy())
  references.load(view, source)
  const read = () => references.snapshot(view.state)
  await expect.poll(() => read().targets[0]?.name).toBe('原档案')
  const from = source.indexOf('story-id://21')
  const temp = 'story://编辑到一半'
  view.dispatch({ changes: { from, to: from + 'story-id://21'.length, insert: temp }, userEvent: 'input.type' })
  expect(read()).toMatchObject({ source: source.replace('story-id://21', temp), problem: { pending: true } })
  await expect.poll(() => !! finish_temporary).toBe(true)
  current_title = '已改名'
  view.dispatch({ changes: { from, to: from + temp.length, insert: 'story-id://21' }, userEvent: 'input.type' })
  await expect.poll(() => read().targets[0]?.name).toBe('已改名')
  expect(read().text).toBe(source)
  expect(read().source).toBe(source)

  finish_temporary!({ ids: [], names: [[{ scheme: 'story', id: '38', name: '编辑到一半' }]] })
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(read().source).toBe(source)
})

it.each([
  ['story', 'src', 'sr'],
  ['legal', 'src', 'sr'],
  ['story', 'link-card', 'lin-card'],
  ['legal', '"legal-id://10/1"', '"legal-id://10/1'],
] as const)('keeps %s reference identity while repairing %s', async (kind, valid, broken) => {
  let deleted = false
  const address = (id: number) => kind === 'legal' ? `legal-id://${id}/1` : `story-id://${id}`
  const by_name = kind === 'legal' ? 'legal://target/1' : 'story://Target'
  const lookup = vi.fn<ReferenceEditorLookup>(async ({ ids, names }) => ({
    ids: ids.map(id => deleted && id.id === '10' ? null : { ... id, name: 'Target' }),
    names: names.map(query => [{ scheme: kind, id: '38', name: 'Target', version: query.version }]),
  }))
  const references = createReferenceEditor({ kind, scope: () => '1', lookup, report: () => {} })
  const source = `---\ntitle: Test\n---\n\n<link-card src="${address(10)}">Target</link-card>\n<p>间隔</p>\n<link-card src="${address(20)}">Target</link-card>`
  const view = new EditorView({ doc: source, extensions: [history(), references.extension], parent: document.body })
  onTestFinished(() => view.destroy())
  references.load(view, source)
  const read = () => references.snapshot(view.state)
  function edit(before: string, after: string, offset = 0, length = before.length) {
    const start = read().text.indexOf(before)
    expect(start).toBeGreaterThanOrEqual(0)
    const from = start + offset
    view.dispatch({ changes: { from, to: from + length, insert: after }, userEvent: 'input.type' })
  }
  await expect.poll(read).toMatchObject({ source, problem: null })
  deleted = true
  lookup.mockClear()
  const quote = valid.startsWith('"')
  if (quote)
    edit(valid, '', valid.length - 1, 1)
  else
    edit(valid, broken)
  const unavailable = view.state.sliceDoc()
  expect(read()).toMatchObject({ source: unavailable, problem: expect.any(Object) })
  view.dispatch({ changes: { from: 0, insert: '\n' } })
  view.dispatch({ changes: { from: 0, to: 1 } })
  if (quote)
    edit(broken, '"', broken.length, 0)
  else
    edit(broken, valid)
  await expect.poll(() => lookup.mock.calls.length).toBeGreaterThan(0)
  expect(lookup.mock.calls.flatMap(([request]) => request.names)).toEqual([])
  expect(read()).toMatchObject({ source, problem: expect.any(Object) })
  expect(undo(view)).toBe(true)
  expect(read()).toMatchObject({ source: unavailable, problem: expect.any(Object) })
  expect(redo(view)).toBe(true)
  await expect.poll(read).toMatchObject({ source, problem: expect.any(Object) })

  const from = read().text.indexOf('<link-card')
  view.dispatch({ changes: { from, to: read().text.indexOf('\n<p>') }, userEvent: 'delete.selection' })
  await expect.poll(() => read().source).toBe(source.replace(/<link-card[^\n]+\n/u, '\n'))
  view.dispatch({ changes: { from, insert: `<link-card src="${by_name}">新引用</link-card>` }, userEvent: 'input.paste' })
  await expect.poll(() => read().source).toBe(source.replace(`${address(10)}">Target`, `${address(38)}">新引用`))
})

it('retains same-name identities through formatting and requires a selection after replacing their whole paragraph', async () => {
  const lookup = vi.fn<ReferenceEditorLookup>(async ({ ids, names }) => ({
    ids: ids.map(id => ({ ... id, name: 'Target' })),
    names: names.map(() => [{ scheme: 'story', id: '38', name: 'Target' }]),
  }))
  const references = createReferenceEditor({ kind: 'story', scope: () => '1', lookup, report: () => {} })
  const source = '---\ntitle: Test\n---\n\n<link-card src="story-id://10">第一处</link-card><link-card src="story-id://20">第二处</link-card>'
  const view = new EditorView({ doc: source, extensions: [stmlEditor({ kind: 'story', completion: entry_completion(references) }), references.extension], parent: document.body })
  onTestFinished(() => view.destroy())
  references.load(view, source)
  const read = () => references.snapshot(view.state)
  await expect.poll(read).toMatchObject({ source, problem: null })
  const formatted = formatStmlForSave(view)
  expect(formatted?.fixes).toBeGreaterThan(0)
  const serial = read().source
  expect(serial.match(/story-id:\/\/\d+(?=")/gu)).toEqual(['story-id://10', 'story-id://20'])

  const from = read().text.indexOf('<link-card')
  const to = read().text.indexOf('</link-card>', from) + '</link-card>'.length
  const replacement = '<link-card src="story://Target">替换整段</link-card>'
  view.dispatch({ changes: { from, to, insert: replacement }, userEvent: 'input.paste' })
  expect(read().source).toBe(serial.slice(0, from) + replacement + serial.slice(to))
  expect(read().problem?.message).toContain('引用身份需要核对')
  expect(read().source).toContain('story-id://20')
  const anchor = from + replacement.indexOf('Target') + 1
  view.dispatch({ selection: { anchor } })
  await select_entry(view, 'Target')
  expect(read().text).toContain('story-id://38">替换整段')
  await expect.poll(() => read().source.match(/story-id:\/\/\d+(?=")/gu)).toEqual(['story-id://38', 'story-id://20'])
  expect(lookup.mock.calls.flatMap(([request]) => request.names).every(request => request.search)).toBe(true)

  // An explicit ID remains unambiguous even if its whole paragraph moves.
  const moved = read().text.slice(from, read().text.indexOf('</link-card>', from) + '</link-card>'.length)
  view.dispatch({ changes: [{ from, to: from + moved.length }, { from: view.state.doc.length, insert: `\n\n${moved}` }], userEvent: 'move.drop' })
  await expect.poll(() => read().source.match(/story-id:\/\/\d+(?=")/gu)).toEqual(['story-id://20', 'story-id://38'])
})

it.each(['', '#section'])('checks the original ID after swapping two nonempty paragraphs in one transaction (suffix: %j)', async (suffix) => {
  let deleted = false
  const lookup = vi.fn<ReferenceEditorLookup>(async ({ ids, names }) => ({
    ids: ids.map(id => deleted ? null : { ... id, name: 'Target' }),
    names: names.map(() => [{ scheme: 'story', id: '38', name: 'Target' }]),
  }))
  const references = createReferenceEditor({ kind: 'story', scope: () => '1', lookup, report: () => {} })
  const header = '---\ntitle: Test\n---\n\n'
  const card = '<link-card src="story-id://10">Target</link-card>'
  const middle = '<p>middle</p>'
  const end = '<p>end</p>'
  const source = `${header}${card}\n\n${middle}\n\n${end}`
  const view = new EditorView({ doc: source, extensions: [history(), references.extension], parent: document.body })
  onTestFinished(() => view.destroy())
  references.load(view, source)
  const read = () => references.snapshot(view.state)
  await expect.poll(read).toMatchObject({ source, problem: null })
  deleted = true
  lookup.mockClear()

  const before = read().text
  const moved = before.slice(header.length, before.indexOf('\n\n<p>middle')).replace('story-id://10', `story-id://10${suffix}`)
  view.dispatch({ changes: [
    { from: header.length, to: before.indexOf('\n\n<p>middle'), insert: end },
    { from: before.lastIndexOf(end), to: before.length, insert: moved },
  ], userEvent: 'input' })
  const prefix = `${header}${end}\n\n${middle}\n\n`
  await expect.poll(() => read().problem?.message).toContain('不可用')
  expect(read()).toMatchObject({ source: prefix + moved, problem: { from: prefix.length + moved.indexOf('story-id://') } })
  expect(lookup.mock.calls.flatMap(([request]) => request.names)).toEqual([])

  expect(undo(view)).toBe(true)
  expect(read().source).toBe(source)
  expect(redo(view)).toBe(true)
  expect(read().source).toBe(prefix + moved)
  await expect.poll(() => read().problem?.message).toContain('不可用')

  view.dispatch({ changes: { from: prefix.length, to: view.state.doc.length }, userEvent: 'delete.selection' })
  expect(read().source).toBe(prefix)
  view.dispatch({ changes: { from: prefix.length, insert: moved.replace('story-id://10', 'story://Target') }, userEvent: 'input.paste' })
  await expect.poll(() => read().source).toBe(prefix + card.replace('story-id://10', `story-id://38${suffix}`))
})

it('releases CodeMirror but leaves a non-interactive frame in the outgoing page', async () => {
  const visible = ref(true)
  let finish!: () => void
  const page = defineComponent({
    setup: () => () => h(Transition, { css: false, onLeave: (_el, done) => { finish = done } }, {
      default: () => visible.value ? h('main', [h(Editor, { kind: 'story', entryId: null, modelValue: '---\ntitle: Test\n---\n\n<p>正文</p>' })]) : null,
    }),
  })
  const wrapper = await mountSuspended(page, {
    attachTo: document.body,
    global: { stubs: { MyIcon: true, transition: false } },
  })
  onTestFinished(() => wrapper.unmount())
  await expect.poll(() => wrapper.find('.cm-editor').exists()).toBe(true)
  const original = wrapper.get<HTMLElement>('.cm-editor').element
  const host = original.parentElement!
  const destroy = vi.spyOn(EditorView.findFromDOM(original)!, 'destroy')
  const content = original.querySelector('.cm-content')!.textContent
  visible.value = false
  await nextTick()
  expect(destroy).toHaveBeenCalledOnce()
  expect(host.isConnected).toBe(true)
  expect(host.contains(original)).toBe(false)
  const frame = host.querySelector('.cm-editor[inert][aria-hidden="true"]')
  expect(frame?.querySelector('.cm-content[contenteditable="false"]')?.textContent).toBe(content)
  finish()
  expect(host.isConnected).toBe(false)
})

it.each([
  { protocol: 'story://', resource: '已读档案', message: '档案列表更新失败', address: 'story-id://2' },
  { protocol: 'att://', resource: 'note.txt', message: '附件列表更新失败', address: 'att-id://21' },
])('limits refresh failures to the selected source after choosing @$protocol', async ({ protocol, resource, message, address }) => {
  const doc = '---\ntitle: Test\n---\n\n@'
  const wrapper = await mountSuspended(Editor, {
    attachTo: document.body,
    props: {
      kind: 'story',
      entryId: null,
      modelValue: doc,
      storiesFailure: 'refresh',
      attachmentsFailure: 'refresh',
      stories: [{
        id: 2, title: '已读档案', labels: [], event_precision: 'day', event_dates: [],
        created_at: '', updated_at: '', desc: null, cover: null, cover_version: null, cover_url: null,
      } satisfies ContentStorySummary],
      attachments: [{ id: 21, file_name: 'note.txt', mime_type: 'text/plain', file_size: 1, url: '/note.txt', is_image: false }],
    },
    global: { stubs: { MyIcon: true } },
  })
  onTestFinished(() => wrapper.unmount())
  await expect.poll(() => wrapper.find('.cm-editor').exists()).toBe(true)
  const view = EditorView.findFromDOM(wrapper.get<HTMLElement>('.cm-editor').element)!
  await focus_editor(view)
  view.dispatch({ selection: { anchor: doc.length } })
  startCompletion(view)
  const status = () => view.dom.querySelector('.cm-completion-source-status')
  const list = () => view.dom.querySelector('[role="listbox"]')
  const labels = () => currentCompletions(view.state).map(item => item.label)
  await expect.poll(() => labels().toSorted()).toEqual(['att://', 'story://'])
  expect(status()).toBeNull()
  view.dispatch({ effects: setSelectedCompletion(labels().indexOf(protocol)) })
  await expect.poll(() => acceptCompletion(view)).toBe(true)
  expect(view.state.sliceDoc()).toBe(doc + protocol)
  await expect.poll(labels).toEqual([resource])
  await expect.poll(() => status()?.textContent).toBe(message)
  expect(status()?.getAttribute('role')).toBe('status')
  await expect.poll(() => list()?.textContent).toContain(resource)
  expect(list()?.textContent).not.toContain('列表更新失败')

  view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
  expect(status()).toBeNull()
  expect(list()).toBeNull()
  view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: '/', code: 'Slash', altKey: true, bubbles: true, cancelable: true }))
  await expect.poll(() => status()?.textContent).toBe(message)
  await expect.poll(() => list()?.textContent).toContain(resource)

  await wrapper.setProps(protocol === 'story://' ? { storiesFailure: undefined } : { attachmentsFailure: undefined })
  await expect.poll(status).toBeNull()
  expect(list()?.textContent).toContain(resource)
  expect(view.state.sliceDoc()).toBe(doc + protocol)
  await expect.poll(() => acceptCompletion(view)).toBe(true)
  expect(view.state.sliceDoc()).toContain(`src="${address}"`)
  expect(view.state.sliceDoc()).not.toContain('@')
})

it('keeps successful no-match completion closed and separately identifies a failed source', async () => {
  const doc = '---\ntitle: Test\n---\n\n@att://missing'
  const wrapper = await mountSuspended(Editor, {
    attachTo: document.body,
    props: { kind: 'story', entryId: null, modelValue: doc },
    global: { stubs: { MyIcon: true } },
  })
  onTestFinished(() => wrapper.unmount())
  await expect.poll(() => wrapper.find('.cm-editor').exists()).toBe(true)
  const view = EditorView.findFromDOM(wrapper.get<HTMLElement>('.cm-editor').element)!
  await focus_editor(view)
  view.dispatch({ selection: { anchor: doc.length } })
  startCompletion(view)
  await expect.poll(() => completionStatus(view.state)).toBeNull()
  expect(view.dom.querySelector('[role="listbox"]')).toBeNull()
  expect(view.dom.querySelector('.cm-completion-source-status')).toBeNull()
  await wrapper.setProps({ attachmentsFailure: 'load' })
  await expect.poll(() => view.dom.querySelector('.cm-completion-source-status')?.textContent).toBe('附件来源暂不可用')
  expect(view.dom.querySelector('[role="listbox"]')).toBeNull()
})

it.each([
  ['legal', '---\ntitle: Test\n---\n\n<file-card src="" />', 'att://不存在'],
  ['story', '---\ntitle: Test\ncover: ""\n---\n\n<p>正文</p>', 'att-id://oops'],
] as const)('keeps invalid %s references marked without a toast when leaving the value', async (kind, doc, address) => {
  const wrapper = await mountSuspended(Editor, {
    attachTo: document.body,
    props: { kind, entryId: '1', modelValue: doc },
    global: { stubs: { MyIcon: true } },
  })
  onTestFinished(() => wrapper.unmount())
  await expect.poll(() => wrapper.find('.cm-editor').exists()).toBe(true)
  const view = EditorView.findFromDOM(wrapper.get<HTMLElement>('.cm-editor').element)!
  await focus_editor(view)
  toast.mockClear()
  const from = doc.indexOf('""') + 1
  view.dispatch({ changes: { from, insert: address }, selection: { anchor: from + 2 }, userEvent: 'input.type' })
  const marked = () => view.dom.querySelector('.cm-reference-issue')?.textContent
  await expect.poll(marked).toBe(address)
  view.dispatch({ selection: { anchor: 0 } })
  view.contentDOM.blur()
  await nextTick()
  expect(marked()).toBe(address)
  expect(toast).not.toHaveBeenCalled()
})

it.each([
  ['story', 'cover: "att-id://7"\n', '<p>记录</p>', '封面不能使用需要原图权限的图片'],
  ['legal', '', '<file-card src="att-id://7" />', '原目标已不可用'],
] as const)('explains unresolved %s references at their exact value without a toast', async (kind, metadata, body, reason) => {
  const doc = `---\ntitle: 记录\n${metadata}---\n\n${body}`
  const lookupReferences: ReferenceEditorLookup = async ({ ids }) => ({
    ids: ids.map(id => kind === 'legal' ? null : { ... id, name: '动图.gif', image: true, originalOnly: true }),
    names: [],
  })
  toast.mockClear()
  const wrapper = await mountSuspended(Editor, {
    attachTo: document.body,
    props: { kind, entryId: '1', modelValue: doc, lookupReferences },
    global: { stubs: { MyIcon: true } },
  })
  onTestFinished(() => wrapper.unmount())
  const rows = () => wrapper.findAll('.editor-issues button').filter(row => row.text().includes(reason))
  await expect.poll(() => rows().length).toBe(1)
  const view = EditorView.findFromDOM(wrapper.get<HTMLElement>('.cm-editor').element)!
  await rows()[0]!.trigger('click')
  const from = doc.indexOf('att-id://')
  expect(view.state.selection.main.head).toBe(from)
  expect(view.state.doc.toString()).toBe(doc)
  view.dispatch({ changes: { from, to: from + 'att-id://7'.length, insert: 'https://example.com/photo.png' } })
  await expect.poll(() => rows().length).toBe(0)
  expect(toast).not.toHaveBeenCalled()
})

it('updates visible reference warnings when catalogs arrive and recover from a failed refresh', async () => {
  const modelValue = [
    '---',
    'title: 示例',
    '---',
    '<p><image-card src="att://封面.png" /></p>',
    '<p><image-card src="att://图注.pdf" /><!-- suppress: W43 --></p>',
    '<p><link-card src="story://其他档案">档案</link-card></p>',
  ].join('\n')
  const wrapper = await mountSuspended(Editor, {
    attachTo: document.body,
    props: { kind: 'story', entryId: null, modelValue, attachments: null, stories: null, attachmentsFailure: 'load', storiesFailure: 'load' },
    global: { stubs: { MyIcon: true, MyContentHtmlDraftPreview: true } },
  })
  onTestFinished(() => wrapper.unmount())
  await expect.poll(() => wrapper.find('.cm-editor').exists()).toBe(true)
  const visible_warnings = () => wrapper.findAll('[aria-label="档案诊断"] .editor-diagnostic-code')
    .map(code => code.text()).filter(code => ['W11', 'W12', 'W43'].includes(code))
  const save_warnings = () => wrapper.vm.validate()?.filter(issue => issue.source === 'reference').map(({ code, line }) => [code, line])
  expect(save_warnings()).toEqual([])

  await wrapper.setProps({ attachmentsFailure: undefined, storiesFailure: undefined })
  expect(save_warnings()).toEqual([])
  expect(visible_warnings()).toEqual([])

  const pdf = { file_name: '图注.pdf', mime_type: 'application/pdf', file_size: 123, is_image: false, url: null }
  await wrapper.setProps({ attachments: [{ ... pdf, file_name: '封面.png' }, pdf], stories: [] })
  await expect.poll(visible_warnings).toEqual(['W43', 'W11'])
  expect(save_warnings()).toEqual([['W43', 4], ['W11', 6]])

  await wrapper.setProps({ attachmentsFailure: 'refresh' })
  expect(save_warnings()).toEqual([['W43', 4], ['W11', 6]])
  expect(visible_warnings()).toEqual(['W43', 'W11'])

  const cover = { ... pdf, file_name: '封面.png', mime_type: 'image/png', is_image: true }
  await wrapper.setProps({ attachments: [cover, pdf], attachmentsFailure: undefined })
  await expect.poll(visible_warnings).toEqual(['W11'])
  expect(save_warnings()).toEqual([['W11', 6]])
})

it('reopens a dismissed completion with Alt+/', async () => {
  const doc = '---\ntitle: Test\ntime: 2026/11/22\n---\n\n@att'
  const wrapper = await mountSuspended(Editor, {
    attachTo: document.body,
    props: {
      kind: 'story',
      entryId: null,
      modelValue: doc,
      attachments: [{ file_name: 'note.txt', mime_type: 'text/plain', file_size: 1, url: '/note.txt', is_image: false }],
    },
    global: { stubs: { MyIcon: true } },
  })
  onTestFinished(() => wrapper.unmount())
  await expect.poll(() => wrapper.find('.cm-editor').exists()).toBe(true)
  const view = EditorView.findFromDOM(wrapper.get<HTMLElement>('.cm-editor').element)!
  view.focus()
  view.dispatch({ selection: { anchor: doc.length } })
  const list = () => view.dom.querySelector('[role="listbox"]')
  startCompletion(view)
  await expect.poll(() => currentCompletions(view.state).map(item => item.label)).toEqual(['att://'])
  await expect.poll(() => acceptCompletion(view)).toBe(true)
  expect(view.state.sliceDoc()).toBe(`${doc}://`)
  await expect.poll(() => list()?.textContent).toContain('note.txt')
  closeCompletion(view)
  expect(list()).toBeNull()
  view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: '/', code: 'Slash', altKey: true, bubbles: true, cancelable: true }))
  await expect.poll(() => list()?.textContent).toContain('note.txt')
})

it('refreshes the unused hints for the full version and redaction in an open completion list', async () => {
  const redaction = { reference_id: '11', file_name: 'photo.png', mime_type: 'image/png', file_size: 1, url: '/photo.png', is_image: true, is_redaction: true }
  const full = { ... redaction, reference_id: '12', file_name: 'photo.png.good', url: '/photo.png.good', is_redaction: false, is_private: true, has_redacted: true }
  const attachments = [redaction, full]
  const lookupReferences: ReferenceEditorLookup = async ({ ids, names }) => ({
    ids: ids.map(ref => ref.scheme === 'att' && ref.id === full.reference_id ? { ... ref, name: full.file_name, image: true, private: true } : null),
    names: names.map(() => []),
  })
  const reference = '<image-card src="att-id://12" />'
  const doc = `---\ntitle: Test\n---\n\n${reference}\n\n@att://`
  const host = defineComponent({
    setup() {
      const model = ref(doc)
      return () => h(Editor, {
        'kind': 'story',
        'entryId': '1',
        'lookupReferences': lookupReferences,
        'modelValue': model.value,
        'onUpdate:modelValue': (value) => { model.value = value },
        'attachments': attachments,
        'referencedPaths': referenced_attachment_keys(referenceOccurrences(model.value, parseArchive(model.value)), attachments, []),
      })
    },
  })
  const wrapper = await mountSuspended(host, { attachTo: document.body, global: { stubs: { MyIcon: true } } })
  onTestFinished(() => wrapper.unmount())
  await expect.poll(() => wrapper.find('.cm-editor').exists()).toBe(true)
  const view = EditorView.findFromDOM(wrapper.get<HTMLElement>('.cm-editor').element)!
  view.dispatch({ selection: { anchor: doc.length } })
  startCompletion(view)
  const list = () => view.dom.querySelector('[role="listbox"]')
  const markers = () => [redaction, full].map(({ file_name }) => list()?.querySelector<HTMLElement>(`[data-attachment-usage-key="${file_name}"]`)?.hidden)
  await expect.poll(markers).toEqual([true, true])
  const list_id = list()?.id
  view.dispatch({ changes: { from: doc.indexOf(reference), to: doc.indexOf(reference) + reference.length } })
  await expect.poll(markers).toEqual([false, false])
  expect(list()?.id).toBe(list_id)
})
