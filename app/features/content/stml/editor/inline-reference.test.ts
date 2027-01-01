// @vitest-environment happy-dom
import type { ContentWorkspaceNode } from '@shared/types/content'
import type { ReferenceEditorLookup, ReferenceEditorTarget } from '@stupig/stml/reference-editor-types'
import { acceptCompletion, autocompletion, closeCompletion, completionStatus, currentCompletions, setSelectedCompletion, startCompletion } from '@codemirror/autocomplete'
import { history, isolateHistory, redo, redoDepth, undo, undoDepth } from '@codemirror/commands'
import { activateHover, EditorView } from '@codemirror/view'
import { readArchive, stmlEditor } from '@stupig/stml/editor'
import { createReferenceEditor, editorPosition } from '@stupig/stml/reference-editor'
import { expect, it, onTestFinished, vi } from 'vitest'
import { create_stml_completion } from './completions'

function mount(body: string, kind: 'legal' | 'story' = 'legal') {
  const catalog: ReferenceEditorTarget[] = [
    { scheme: 'att', id: '1', name: '资料', folder: true },
    { scheme: 'att', id: '2', name: '资料/说明.pdf' },
    { scheme: 'att', id: '3', name: '封面.png', image: true },
    { scheme: 'legal', id: '12345678901234567890', key: 'terms', name: '甲', version: 1 },
    { scheme: 'story', id: '7', name: '本文' },
    { scheme: 'story', id: '8', name: '另一篇' },
  ]
  let offline = false
  const lookup = vi.fn<ReferenceEditorLookup>(async ({ ids, names }) => {
    if (offline)
      throw new Error('offline')
    return { ids: ids.map(id => catalog.find(item => id.id === item.id) ?? null), names: names.map(query => catalog.filter(item => item.scheme === query.scheme
      && (query.search ? item.name.includes(query.name) : (item.key ?? item.name) === query.name)
      && (query.version === undefined || item.version === query.version))) }
  })
  const refs = createReferenceEditor({ kind, scope: () => '7', lookup, report: () => {} })
  const doc = body.startsWith('---') ? body : `---\ntitle: Test\n---\n${body}`
  const { completion } = create_stml_completion({
    search_entries: refs.searchEntries,
    stories: () => [], story_id: () => null, folders: () => [],
    attachments: () => catalog.filter(item => item.scheme === 'att' && ! item.folder).map(item => ({
      reference_id: item.id, file_name: item.name, mime_type: 'application/pdf', is_image: !! item.image, file_size: 1, url: '',
    })),
  })
  const view = new EditorView({ doc, parent: document.body, extensions: [history(), autocompletion({ interactionDelay: 0 }), stmlEditor({ kind, completion, lint: false }), refs.extension] })
  onTestFinished(() => view.destroy())
  refs.load(view, doc)
  return { view, catalog, refs, doc, lookup, read: () => refs.snapshot(view.state), literal: () => view.dom.querySelector('.cm-reference-att'), fail(value: boolean) {
    offline = value
    refs.refresh()
  } }
}

function typed(body: string, kind: 'legal' | 'story' = 'legal') {
  const fixture = mount('', kind)
  fixture.view.dispatch({ changes: { from: fixture.doc.length, insert: body }, userEvent: 'input.type' })
  return { ... fixture, doc: fixture.doc + body }
}

async function choose(view: EditorView, label: string) {
  await expect.poll(() => currentCompletions(view.state).map(item => item.label)).toContain(label)
  view.dispatch({ effects: setSelectedCompletion(currentCompletions(view.state).findIndex(item => item.label === label)) })
  expect(acceptCompletion(view)).toBe(true)
}

it.each([
  ['story', '<file-card src="att-id://2?download=1#part" />'],
  ['legal', '<link-card src="att-id://2?download=1#part">说明</link-card>'],
  ['story', '<content-card src="story-id://8?download=1#part" />'],
  ['legal', '<content-card src="legal-id://12345678901234567890/latest?download=1#part" />'],
  ['legal', '<link-card src="legal-id://12345678901234567890/1?download=1#part">说明</link-card>'],
  ['story', '---\ntitle: Test\ncover: "att-id://3?download=1#part"\n---\n'],
] as const)('keeps the %s draft editable and clears the query error when fixed in %s', async (kind, body) => {
  const { view, doc, read } = mount(body, kind)
  const issue = () => readArchive(view.state)?.diagnostics.find(item => item.code === 'E42')
  await expect.poll(issue).toMatchObject({ from: doc.indexOf('"') + 1, to: doc.indexOf('#part') + 5, severity: 'error' })
  expect(readArchive(view.state)?.diagnostics.some(item => item.code === 'W48')).toBe(false)
  expect(read().source).toBe(doc)
  view.dispatch({ changes: { from: doc.indexOf('?'), to: doc.indexOf('#part') }, userEvent: 'delete' })
  await expect.poll(read).toMatchObject({ source: doc.replace('?download=1', ''), problem: null })
  expect(readArchive(view.state)?.diagnostics.filter(item => item.code === 'E42')).toEqual([])
  expect(readArchive(view.state)?.diagnostics.some(item => item.code === 'W48')).toBe(doc.includes('/1?'))
  expect(undo(view)).toBe(true)
  await expect.poll(issue).toMatchObject({ severity: 'error' })
  expect(read().source).toBe(doc)
})

it.each(['input.paste', 'input.type'])('undoes a paste and subsequent %s without orphaning a delayed ID', async (userEvent) => {
  const { view, read, doc } = mount('', 'story')
  const card = '<content-card src="story://另一篇" />'
  const bound = card.replace('story://另一篇', 'story-id://8')
  view.dispatch({ changes: { from: doc.length, insert: card }, userEvent: 'input.paste' })
  const from = doc.indexOf('Test')
  view.dispatch({ changes: { from, insert: '新' }, selection: { anchor: from + 1 }, userEvent })
  const updated = doc.replace('Test', '新Test') + bound
  await expect.poll(read).toMatchObject({ source: updated, problem: null })
  expect(undo(view)).toBe(true)
  expect(read()).toMatchObject({ source: doc + card, problem: { message: expect.stringContaining('引用身份') } })
  expect(undo(view)).toBe(true)
  expect(view.state.sliceDoc()).toBe(doc)
  expect(redo(view)).toBe(true)
  expect(view.state.sliceDoc()).toBe(doc + card)
  expect(redo(view)).toBe(true)
  await expect.poll(read).toMatchObject({ source: updated, text: updated, problem: null })
})

it('retains both redo steps when the first paste only filled an empty address', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  const { view, read, doc, refs } = mount('<content-card src="" />', 'story')
  const address = 'story://另一篇'
  const first = doc.replace('""', `"${address}"`)
  const tail = '<p>tail</p>'
  const final = first.replace(address, 'story-id://8') + tail
  const depths = () => [undoDepth(view.state), redoDepth(view.state)]
  const refresh = async () => {
    refs.refresh()
    await vi.runOnlyPendingTimersAsync()
  }
  view.dispatch({ changes: { from: doc.indexOf('""') + 1, insert: address }, userEvent: 'input.paste' })
  view.dispatch({ changes: { from: view.state.doc.length, insert: tail }, userEvent: 'input.paste' })
  await refresh()
  expect(read()).toMatchObject({ source: final, text: final, problem: null })
  expect(depths()).toEqual([2, 0])
  expect(undo(view)).toBe(true)
  await refresh()
  expect(depths()).toEqual([1, 1])
  expect(undo(view)).toBe(true)
  expect(depths()).toEqual([0, 2])
  expect(view.state.sliceDoc()).toBe(doc)
  expect(redo(view)).toBe(true)
  await refresh()
  expect(depths()).toEqual([1, 1])
  expect(view.state.sliceDoc()).toBe(first)
  expect(redo(view)).toBe(true)
  await refresh()
  expect(depths()).toEqual([2, 0])
  expect(read()).toMatchObject({ source: final, text: final, problem: null })
})

it('resumes an unresolved pasted address after redoing the last edit', async () => {
  const { view, read, doc } = mount('', 'story')
  const card = '<content-card src="story://另一篇" />'
  view.dispatch({ changes: { from: doc.length, insert: card }, userEvent: 'input.paste' })
  expect(undo(view)).toBe(true)
  expect(redo(view)).toBe(true)
  await expect.poll(read).toMatchObject({ source: `${doc}<content-card src="story-id://8" />`, problem: null })
  expect(undo(view)).toBe(true)
  expect(view.state.sliceDoc()).toBe(doc)
})

it('keeps the restored name until the author edits the address, even on a new branch', async () => {
  const { view, read, doc, catalog } = mount('', 'story')
  const card = '<content-card src="story://另一篇" />'
  view.dispatch({ changes: { from: doc.length, insert: card }, userEvent: 'input.paste' })
  view.dispatch({ changes: { from: doc.indexOf('Test'), insert: '新' }, userEvent: 'input.paste' })
  expect(undo(view)).toBe(true)
  view.dispatch({ changes: { from: doc.indexOf('Test'), insert: '改' }, userEvent: 'input.type' })
  expect(read().problem?.message).toContain('引用身份')
  expect(redo(view)).toBe(false)
  catalog.push({ scheme: 'story', id: '9', name: '新目标' })
  const from = view.state.sliceDoc().indexOf('另一篇')
  view.dispatch({ changes: { from, to: from + 3, insert: '新目标' }, userEvent: 'input.type' })
  await expect.poll(read).toMatchObject({ source: doc.replace('Test', '改Test') + card.replace('story://另一篇', 'story-id://9'), problem: null })
})

it('keeps typing after a paste separate even if the pasted address just resolved', async () => {
  const { view, read, doc } = mount('<content-card src="" />', 'story')
  const from = doc.indexOf('""') + 1
  view.dispatch({ changes: { from, insert: 'story://另一篇' }, userEvent: 'input.paste' })
  const bound = doc.replace('""', '"story-id://8"')
  await expect.poll(read).toMatchObject({ source: bound, problem: null })
  view.dispatch({ changes: { from: from + 'story-id://8'.length, insert: '#节' }, userEvent: 'input.type' })
  expect(undo(view)).toBe(true)
  expect(view.state.sliceDoc()).toBe(bound)
  expect(undo(view)).toBe(true)
  expect(view.state.sliceDoc()).toBe(doc)
})

it('keeps both IDs when pasting a full document after undo', async () => {
  const { view, read, doc } = mount('<p><link-card src="att-id://2?download=1#part">label</link-card> <link-card src="att-id://1">folder</link-card></p>', 'story')
  await expect.poll(read).toMatchObject({ source: doc, problem: null })
  const from = read().text.indexOf('://2') + 3
  view.dispatch({ changes: { from, to: from + 1, insert: '1' }, userEvent: 'input.type' })
  await expect.poll(read).toMatchObject({ source: doc.replace('://2', '://1'), problem: null })
  expect(undo(view)).toBe(true)
  await expect.poll(read).toMatchObject({ source: doc, problem: null })
  const updated = doc.replace('<p>', '<p>draft survives ')
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: updated }, userEvent: 'input.type' })
  await expect.poll(read).toMatchObject({ source: updated, problem: null })
  expect(undo(view)).toBe(true)
  await expect.poll(read).toMatchObject({ source: doc, problem: null })
  expect(redo(view)).toBe(true)
  await expect.poll(read).toMatchObject({ source: updated, problem: null })
})

it('navigates legal version roots from @ and from an editable path without binding a system folder', async () => {
  const roots: ContentWorkspaceNode[] = [null, 10, 2].map((version, index) => {
    const path = version ? `v${version}` : 'current'
    return { name: path, path, kind: 'folder', parent_id: 0, id: - 1 - index, version: '', frozen_at_version: version, system_folder: version ? 'version' : 'current' }
  })
  const file = { scheme: 'att' as const, id: '5', name: 'current/说明.pdf' }
  const create_refs = () => createReferenceEditor({
    kind: 'legal', scope: () => '7', isNavigationFolder: path => roots.some(root => root.path === path),
    lookup: async ({ ids, names }) => ({
      ids: ids.map(() => file), names: names.map(query => query.name === file.name ? [file] : []),
    }),
    report: () => {},
  })
  const refs = create_refs()
  const { completion } = create_stml_completion({
    stories: () => [], story_id: () => null, folders: () => [], system_folders: () => roots, referenced_paths: () => new Set(),
    attachments: () => [{ file_name: file.name, mime_type: 'application/pdf', is_image: false, file_size: 1, url: '' }],
  })
  const doc = '---\ntitle: Test\nsummary: Test\n---\n\n'
  const view = new EditorView({ doc, parent: document.body, extensions: [
    autocompletion({ interactionDelay: 0 }), stmlEditor({ kind: 'legal', completion, lint: false }), refs.extension,
  ] })
  onTestFinished(() => view.destroy())
  refs.load(view, doc)
  view.focus()
  view.dispatch({ selection: { anchor: doc.length } })
  view.dispatch({ changes: { from: doc.length, insert: '@' }, selection: { anchor: doc.length + 1 }, userEvent: 'input.type' })
  startCompletion(view)
  await choose(view, 'att://')
  await expect.poll(() => currentCompletions(view.state).map(item => item.label)).toEqual(['v2', 'v10', 'current'])
  await expect.poll(() => [... view.dom.querySelectorAll('[role="option"]')].map(node => node.textContent)).toEqual(['v2已冻结', 'v10已冻结', 'current可编辑'])
  expect(view.dom.querySelector('[data-attachment-usage-key]')).toBeNull()
  await choose(view, 'current')
  expect(view.state.sliceDoc()).toBe(`${doc}@att://current/`)
  await choose(view, '说明.pdf')
  await expect.poll(() => refs.snapshot(view.state).source).toContain('att-id://5')
  const saved = refs.snapshot(view.state).source
  const loaded = create_refs()
  const reopened = new EditorView({ doc: saved, parent: document.body, extensions: [
    autocompletion({ interactionDelay: 0 }), stmlEditor({ kind: 'legal', completion, lint: false }), loaded.extension,
  ] })
  onTestFinished(() => reopened.destroy())
  loaded.load(reopened, saved)
  await expect.poll(() => loaded.snapshot(reopened.state).targets[0]?.name).toBe(file.name)
  reopened.focus()
  const from = saved.indexOf('att-id://5')
  const path = 'att://current/'
  reopened.dispatch({ changes: { from, to: from + 'att-id://5'.length, insert: path }, selection: { anchor: from + path.length }, userEvent: 'input.type' })
  const pending = loaded.snapshot(reopened.state)
  expect(pending.source).toBe(saved.replace('att-id://5', path))
  expect(reopened.dom.querySelector('.cm-reference-att.cm-reference-issue')).not.toBeNull()
  expect(pending.problem?.message).toContain('版本目录不能直接引用')
  expect(pending.text.slice(pending.problem!.from)).toMatch(/^att:\/\/current/u)
  startCompletion(reopened)
  await choose(reopened, '说明.pdf')
  await expect.poll(() => loaded.snapshot(reopened.state).source).toContain('att-id://5')
})

it('resolves a directory only when navigation ends, preserving the suffix and rejecting file paths with a trailing slash', async () => {
  const { view, read, doc } = typed('<file-card src="att://资料/?download=1#part" />', 'story')
  view.focus()
  view.dispatch({ selection: { anchor: doc.indexOf('?download') } })
  startCompletion(view)
  await expect.poll(() => currentCompletions(view.state).map(item => item.label)).toEqual(['说明.pdf'])
  expect(read().text).toBe(doc)
  closeCompletion(view)
  view.dispatch({ selection: { anchor: 0 } })
  await expect.poll(read).toMatchObject({ source: doc.replace('att://资料/', 'att-id://1'), problem: null })

  const invalid = typed('<file-card src="att://资料/说明.pdf/" />', 'story')
  await expect.poll(() => invalid.read().problem?.message).toContain('无效')
  expect(invalid.read().source).toBe(invalid.doc)
})

it.each([
  ['story', 'story://另一篇'],
  ['legal', 'legal://terms/latest'],
  ['story', 'att://资料/'],
] as const)('preserves %s draft input %s on reload even if the name now matches', async (kind, address) => {
  const { read, doc, view, lookup, refs } = mount(`<link-card src="${address}">说明</link-card><file-card src="att-id://2" />`, kind)
  await expect.poll(() => read().targets.map(target => target.id)).toEqual(['2'])
  expect(read()).toMatchObject({ source: doc, problem: { from: doc.indexOf(address) } })
  const next = `${doc}<p>继续编辑</p>`
  view.dispatch({ changes: { from: doc.length, insert: '<p>继续编辑</p>' }, userEvent: 'input.type' })
  expect(read().source).toBe(next)
  expect(refs.load(view, next)).toBe(false)
  lookup.mockClear()
  refs.refresh()
  await expect.poll(() => lookup.mock.calls.length).toBeGreaterThan(0)
  expect(lookup.mock.calls.flatMap(([request]) => request.names)).toEqual([])
  expect(read().source).toBe(next)
})

it('keeps an unresolved reference in the draft after the cursor leaves it', async () => {
  const { view, read, doc } = typed('<file-card src="att://不存在" />')
  await expect.poll(() => read().problem?.message).toContain('无效')
  view.focus()
  view.dispatch({ selection: { anchor: read().text.indexOf('不存在') } })
  view.dispatch({ selection: { anchor: 0 } })
  view.contentDOM.blur()
  expect(read()).toMatchObject({ source: doc, problem: { from: doc.indexOf('att://') } })
})

it('keeps a reopened name under review through caption, confidentiality and tag repairs until the address changes', async () => {
  const card = '<link-card src="story://另一篇"></link-card>'
  const { view, read, doc, refs, lookup, catalog } = mount(`${card}<file-card src="att-id://2" />`, 'story')
  const from = doc.indexOf(card)
  const caption = doc.indexOf('</link-card>')
  view.dispatch({ changes: { from: caption, insert: '说明' }, userEvent: 'input.type' })
  expect(read().problem?.message).toContain('引用身份')
  view.dispatch({ changes: [{ from, insert: '<good>' }, { from: from + card.length + 2, insert: '</good>' }] })
  expect(read().problem?.message).toContain('引用身份')
  const attribute = read().text.indexOf('src=')
  view.dispatch({ changes: { from: attribute, to: attribute + 1 } })
  view.dispatch({ changes: { from: attribute, insert: 's' } })
  const repaired = doc.replace(card, `<good>${card.replace('></', '>说明</')}</good>`)
  expect(read()).toMatchObject({ source: repaired, problem: { from: repaired.indexOf('story://') } })
  refs.refresh()
  await expect.poll(() => read().targets.map(target => target.id)).toEqual(['2'])
  expect(lookup.mock.calls.flatMap(([query]) => query.names)).toEqual([])
  catalog.push({ scheme: 'story', id: '9', name: '新目标' })
  const name = repaired.indexOf('另一篇')
  view.dispatch({ changes: { from: name, to: name + 3, insert: '新目标' }, userEvent: 'input.type' })
  await expect.poll(read).toMatchObject({ source: repaired.replace('story://另一篇', 'story-id://9'), problem: null })
  expect(undo(view)).toBe(true)
  expect(read()).toMatchObject({ source: repaired, problem: { message: expect.stringContaining('引用身份') } })
})

it('accepts a deliberate menu selection of the same name and restores review on undo', async () => {
  const { view, doc, read } = mount('<link-card src="story://另一篇">说明</link-card>', 'story')
  expect(read().problem?.message).toContain('引用身份')
  view.focus()
  view.dispatch({ selection: { anchor: doc.indexOf('另一篇') + 3 } })
  startCompletion(view)
  await choose(view, '另一篇')
  await expect.poll(read).toMatchObject({ source: doc.replace('story://另一篇', 'story-id://8'), problem: null })
  expect(undo(view)).toBe(true)
  expect(read()).toMatchObject({ source: doc, problem: { message: expect.stringContaining('引用身份') } })
})

it('does not block publication on a commented ID and checks it again after undo or structural repair', async () => {
  const card = '<file-card src="att-id://2" />'
  const { view, read, doc, catalog } = mount(card, 'story')
  await expect.poll(read).toMatchObject({ source: doc, problem: null })
  const from = doc.indexOf(card)
  view.dispatch({ changes: [{ from, insert: '<!-- ' }, { from: doc.length, insert: ' -->' }] })
  const commented = doc.replace(card, `<!-- ${card} -->`)
  expect(read()).toMatchObject({ source: commented, targets: [], problem: null })
  expect(undo(view)).toBe(true)
  await expect.poll(read).toMatchObject({ source: doc, targets: [{ id: '2' }], problem: null })
  expect(redo(view)).toBe(true)
  expect(read()).toMatchObject({ source: commented, targets: [], problem: null })
  expect(undo(view)).toBe(true)
  const attribute = doc.indexOf('src=')
  view.dispatch({ changes: { from: attribute, to: attribute + 1 } })
  expect(read().problem?.message).toContain('引用身份')
  catalog[1]!.id = '4'
  view.dispatch({ changes: { from: attribute, insert: 's' } })
  await expect.poll(() => read().problem?.message).toContain('不可用')
  expect(read()).toMatchObject({ source: doc, targets: [] })
})

it.each([['src', 'sr'], ['link-card', 'lin-card']])('keeps the review diagnostic while repairing a broken %s around an ID', async (valid, broken) => {
  const { view, read, doc } = mount('<link-card src="story-id://8">说明</link-card>', 'story')
  await expect.poll(() => read().problem).toBeNull()
  const from = doc.indexOf(valid)
  view.dispatch({ changes: { from, to: from + valid.length, insert: broken } })
  expect(read().problem?.message).toContain('引用身份')
  view.dispatch({ changes: { from, to: from + broken.length, insert: valid }, annotations: isolateHistory.of('before') })
  await expect.poll(read).toMatchObject({ source: doc, targets: [{ id: '8' }], problem: null })
  expect(undo(view)).toBe(true)
  expect(read().source).toBe(doc.replace(valid, broken))
  expect(read().problem?.message).toContain('引用身份')
  expect(redo(view)).toBe(true)
  await expect.poll(() => read().problem).toBeNull()
})

it('ignores a commented YAML cover even if another reference is broken', async () => {
  const { view, read, doc } = mount('---\ntitle: Test\ncover: "att-id://3"\n---\n<file-card src="att-id://2" />', 'story')
  await expect.poll(() => read().problem).toBeNull()
  view.dispatch({ changes: [{ from: doc.indexOf('cover:'), insert: '# ' }, { from: doc.indexOf('src='), to: doc.indexOf('src=') + 1 }] })
  expect(read().problem?.from).toBe(read().text.indexOf('att-id://2'))
  expect(read().targets).toEqual([])
  expect(undo(view)).toBe(true)
  await expect.poll(read).toMatchObject({ source: doc, problem: null })
})

it('batches distinct identities without suffixes and reapplies each match at its original position', async () => {
  const { view, read, lookup, catalog, doc } = mount('', 'story')
  const suffix = `?q=${'x'.repeat(18_000)}#part`
  const targets = Array.from({ length: 257 }, (_, i) => ({ scheme: 'story' as const, name: `标题${i}`, id: String(1000 + i) }))
  catalog.push(... targets)
  const card = (address: string) => `<link-card src="${address}" />`
  const ids = targets.map(target => card(`story-id://${target.id}`)).join('')
  const names = targets.slice(0, 129).reverse()
  const input = ids + card(`story-id://1000${suffix}`) + names.map(target => card(`story://${target.name}`)).join('') + card('story://标题0#重复')
  const expected = ids + card(`story-id://1000${suffix}`) + names.map(target => card(`story-id://${target.id}`)).join('') + card('story-id://1000#重复')
  view.dispatch({ changes: { from: doc.length, insert: input }, userEvent: 'input.paste' })
  await expect.poll(() => read().problem).toBeNull()
  expect(read().source).toBe(doc + expected)
  const calls = lookup.mock.calls.map(([query]) => query)
  expect(calls.map(query => [query.ids.length, query.names.length])).toEqual([[256, 128], [1, 1]])
  expect(calls.flatMap(query => query.ids)).toEqual(targets.map(({ scheme, id }) => ({ scheme, id })))
  expect(calls.flatMap(query => query.names)).toEqual(names.map(({ scheme, name }) => ({ scheme, name })))
})

it('keeps overlong names out of the lookup without losing valid neighbours or truncating a match', async () => {
  const name = 'a'.repeat(512)
  const tooLong = `${name}b`
  const body = `<link-card src="story://${tooLong}" /><file-card src="att://${tooLong}" />`
    + `<link-card src="story-id://${'1'.repeat(21)}" /><link-card src="story-id://8" /><link-card src="story://${'%61'.repeat(512)}" />`
  const { read, doc, lookup, catalog, refs } = typed(body, 'story')
  catalog.push({ scheme: 'story', id: '9', name })
  await expect.poll(() => read().targets.map(target => target.id)).toEqual(['8', '9'])
  expect(read()).toMatchObject({ source: doc.replace(`story://${'%61'.repeat(512)}`, 'story-id://9'), problem: { from: doc.indexOf('story://') } })
  await expect(refs.searchEntries({ scheme: 'story', name: tooLong })).resolves.toEqual([])
  expect(lookup.mock.calls.map(([query]) => query)).toEqual([{
    scope: '7', kind: 'story', ids: [{ scheme: 'story', id: '8' }], names: [{ scheme: 'story', name }],
  }])
})

it('rejects a folder with an image extension as a cover and image even if the lookup flags it as an image', async () => {
  const { view, read, doc, catalog } = mount('---\ntitle: Test\ncover: att-id://1\n---\n', 'story')
  catalog[0] = { scheme: 'att', id: '1', name: '目录.png', folder: true, image: true }
  const body = '<image-card src="att://目录.png" /><file-card src="att://目录.png" />'
  view.dispatch({ changes: { from: doc.length, insert: body }, userEvent: 'input.type' })
  await expect.poll(() => read().source).toBe(`${doc}<image-card src="att://目录.png" /><file-card src="att-id://1" />`)
  expect(read().problem).toMatchObject({ from: doc.indexOf('att-id://1') })
})

it('checks each card context separately even when the name lookup is shared', async () => {
  const { read, doc, lookup } = typed('<image-card src="att://资料/说明.pdf" /><file-card src="att://资料/说明.pdf#页" />', 'story')
  await expect.poll(() => read().targets.map(target => target.id)).toEqual(['2'])
  expect(read()).toMatchObject({ source: doc.replace('att://资料/说明.pdf#', 'att-id://2#'), problem: { from: doc.indexOf('att://') } })
  expect(lookup.mock.calls.flatMap(([request]) => request.names)).toEqual([{ scheme: 'att', name: '资料/说明.pdf' }])
})

it('inserts the same compact ID card from @ without moving adjacent text', async () => {
  const { view, read, doc } = mount('<p>前后</p>', 'story')
  const from = doc.indexOf('后')
  view.focus()
  view.dispatch({ selection: { anchor: from } })
  view.dispatch({ changes: { from, insert: '@' }, selection: { anchor: from + 1 }, userEvent: 'input.type' })
  startCompletion(view)
  await expect.poll(() => currentCompletions(view.state).map(item => item.label).sort()).toEqual(['att://', 'story://'])
  await choose(view, 'att://')
  expect(view.state.sliceDoc()).toBe(doc.replace('前后', '前@att://后'))
  await choose(view, '封面.png')
  const expected = doc.replace('前后', '前<image-card src="att-id://3" />后')
  expect(view.state.sliceDoc()).toBe(expected)
  await expect.poll(read).toMatchObject({ source: expected, problem: null })
  expect(undo(view)).toBe(true)
  expect(view.state.sliceDoc()).toBe(doc.replace('前后', '前@att://后'))
  expect(undo(view)).toBe(true)
  expect(view.state.sliceDoc()).toBe(doc.replace('前后', '前@后'))
})

it('keeps @ as text until a policy edition is selected without moving adjacent text', async () => {
  const { view, read, doc } = mount('<p>前后</p>', 'legal')
  const from = doc.indexOf('后')
  view.focus()
  view.dispatch({ selection: { anchor: from } })
  view.dispatch({ changes: { from, insert: '@' }, selection: { anchor: from + 1 }, userEvent: 'input.type' })
  startCompletion(view)
  await expect.poll(() => currentCompletions(view.state).map(item => item.label).sort()).toEqual(['att://', 'legal://'])
  await choose(view, 'legal://')
  expect(view.state.sliceDoc()).toBe(doc.replace('前后', '前@legal://后'))
  await choose(view, '甲')
  await expect.poll(() => currentCompletions(view.state).map(item => item.detail)).toEqual(['最新版', '第 1 版'])
  const prefix = doc.replace('前后', '前@legal://terms/后')
  expect(view.state.sliceDoc()).toBe(prefix)
  expect(read().targets).toEqual([])
  await choose(view, '甲')
  await expect.poll(read).toMatchObject({ source: doc.replace('前后', '前<content-card src="legal-id://12345678901234567890/latest"></content-card>后'), problem: null })
  expect(undo(view)).toBe(true)
  expect(view.state.sliceDoc()).toBe(prefix)
  expect(undo(view)).toBe(true)
  expect(view.state.sliceDoc()).toBe(doc.replace('前后', '前@legal://后'))
  expect(undo(view)).toBe(true)
  expect(view.state.sliceDoc()).toBe(doc.replace('前后', '前@后'))
})

it('carries the fragment through @ policy selection and keeps it inside the resulting src', async () => {
  const { view, doc, read } = mount('<p>前@legal://#范围?说明 后</p>', 'legal')
  view.focus()
  view.dispatch({ selection: { anchor: doc.indexOf(' 后') } })
  startCompletion(view)
  await choose(view, '甲')
  expect(view.state.sliceDoc()).toBe(doc.replace('legal://', 'legal://terms/'))
  await choose(view, '甲')
  const source = doc.replace('@legal://#范围?说明', '<content-card src="legal-id://12345678901234567890/latest#范围?说明"></content-card>')
  await expect.poll(read).toMatchObject({ source, problem: null })
  expect(readArchive(view.state)?.diagnostics.some(issue => issue.code === 'E42')).toBe(false)
})

it.each([
  ['story-id://', '示例档案', 'story-id://123'],
  ['att-id://', '封面.png', 'att-id://3'],
  ['legal-id://', '甲', 'legal-id://12345678901234567890/latest'],
])('opens resource suggestions automatically after typing %s in a link card', async (prefix, label, address) => {
  const { view, read, catalog, doc } = mount('<link-card src="">链接</link-card>', prefix === 'legal-id://' ? 'legal' : 'story')
  catalog.push({ scheme: 'story', id: '123', name: '示例档案' })
  view.focus()
  const from = doc.indexOf('""') + 1
  view.dispatch({ selection: { anchor: from } })
  view.dispatch({ changes: { from, insert: prefix }, selection: { anchor: from + prefix.length }, userEvent: 'input.type' })
  await choose(view, label)
  if (prefix === 'legal-id://') {
    await expect.poll(() => currentCompletions(view.state)[0]?.detail).toBe('最新版')
    await choose(view, label)
  }
  await expect.poll(read).toMatchObject({ source: doc.replace('""', `"${address}"`), problem: null })
})

it.each([
  ['story', 'legal-id://12345678901234567890/1', 'input.type'],
  ['story', 'legal://甲/1', 'input.paste'],
  ['story', '  legal-id://8/latest', 'input.paste'],
  ['legal', 'story://另一篇', 'input.type'],
  ['legal', 'story-id://8', 'input.paste'],
] as const)('blocks a foreign entry in the %s editor without looking up %s on %s', async (kind, address, userEvent) => {
  const { view, read, doc, lookup } = mount('<link-card src="">链接</link-card><file-card src="att-id://2" />', kind)
  const from = doc.indexOf('""') + 1
  view.focus()
  view.dispatch({ changes: { from, insert: address }, selection: { anchor: from + address.length }, userEvent })
  startCompletion(view)
  await expect.poll(() => completionStatus(view.state)).not.toBe('pending')
  await expect.poll(() => read().targets.map(target => target.id)).toEqual(['2'])
  expect(read()).toMatchObject({
    source: doc.replace('""', `"${address}"`),
    problem: { from, message: kind === 'story' ? '档案不能引用协议' : '协议不能引用档案' },
  })
  expect(read().problem?.pending).not.toBe(true)
  expect(view.dom.querySelector('.cm-reference-issue')?.textContent).toBe(address)
  const queried = lookup.mock.calls.flatMap(([query]) => [... query.ids, ... query.names])
  expect(new Set(queried.map(ref => ref.scheme))).toEqual(new Set(['att']))
})

it.each([
  ['story', 'legal://'],
  ['legal', 'story://'],
] as const)('never searches the other catalog when entering @ in the %s editor', async (kind, protocol) => {
  const { view, doc, lookup } = mount(`<p>@${protocol}</p>`, kind)
  view.focus()
  view.dispatch({ selection: { anchor: doc.indexOf('</p>') } })
  startCompletion(view)
  await expect.poll(() => completionStatus(view.state)).toBeNull()
  expect(lookup).not.toHaveBeenCalled()
  expect(view.state.sliceDoc()).toBe(doc)
})

it('binds a numeric title to the selected ID without another menu', async () => {
  const { view, read, doc, catalog } = mount('<content-card src="story://"></content-card>', 'story')
  catalog.push({ scheme: 'story', id: '999', name: '123' })
  view.focus()
  view.dispatch({ selection: { anchor: doc.indexOf('://') + 3 } })
  startCompletion(view)
  await choose(view, '123')
  expect(read().text).toContain('story-id://999"')
  catalog.push({ scheme: 'story', id: '123', name: '123' })
  await expect.poll(read).toMatchObject({ source: doc.replace('story://', 'story-id://999'), problem: null })
})

it('opens only images after selecting the attachment protocol for a cover', async () => {
  const { view, read, doc } = mount('---\ntitle: Test\ncover: ""\n---\n<p>正文</p>', 'story')
  view.focus()
  view.dispatch({ selection: { anchor: doc.indexOf('""') + 1 } })
  startCompletion(view)
  await expect.poll(() => currentCompletions(view.state).map(item => item.label)).toEqual(['att://'])
  await choose(view, 'att://')
  await expect.poll(() => currentCompletions(view.state).map(item => item.label)).toEqual(['封面.png'])
  await choose(view, '封面.png')
  await expect.poll(read).toMatchObject({ source: doc.replace('""', '"att-id://3"'), problem: null })
})

it.each(['/latest', '/1', '/'])('rejects a story selector %s and lets the author repair it from the root', async (version) => {
  const { view, read, catalog, doc } = mount(`<content-card src="story-id://123${version}#章节">图注</content-card>`, 'story')
  catalog.push({ scheme: 'story', id: '456', name: '示例档案' })
  expect(read()).toMatchObject({ source: doc, problem: { from: doc.indexOf('story-id://') } })
  view.focus()
  view.dispatch({ selection: { anchor: doc.indexOf('#章节') } })
  startCompletion(view)
  await choose(view, '示例档案')
  const expected = doc.replace(`123${version}`, '456')
  await expect.poll(read).toMatchObject({ source: expected, problem: null })
  expect(read().text).toBe(expected)
  activateHover(view, doc.indexOf('story-id://') + 2, 1)
  await expect.poll(() => view.dom.querySelector('.cm-reference-path')?.textContent).toBe('story://示例档案#章节')
  expect(undo(view)).toBe(true)
  expect(view.state.sliceDoc()).toBe(doc)
})

it('keeps query and fragment when completing in the middle of an attachment path', async () => {
  const { view, read, doc } = mount('<file-card src="att://资料/说明.pdf?download=1#part" />')
  view.focus()
  view.dispatch({ selection: { anchor: doc.indexOf('说明.pdf') } })
  startCompletion(view)
  await choose(view, '说明.pdf')
  await expect.poll(read).toMatchObject({ source: doc.replace('att://资料/说明.pdf', 'att-id://2'), problem: null })
  expect(read().text).toBe(read().source)
})

it('edits IDs directly without introducing extra undo steps', async () => {
  const { view, doc, read } = mount('<file-card src="att-id://2" />')
  await expect.poll(read).toMatchObject({ source: doc, problem: null })
  const from = doc.indexOf('://2') + 3
  view.dispatch({ changes: { from, to: from + 1, insert: '3' }, userEvent: 'input.type' })
  const updated = doc.replace('://2', '://3')
  await expect.poll(read).toMatchObject({ source: updated, problem: null })
  expect(read().text).toBe(updated)
  expect(undo(view)).toBe(true)
  await expect.poll(read).toMatchObject({ source: doc, problem: null })
  expect(undo(view)).toBe(false)
  expect(redo(view)).toBe(true)
  await expect.poll(read).toMatchObject({ source: updated, problem: null })
})

it('keeps stable IDs through rename, outage, removal and explicit repair', async () => {
  const { refs, view, catalog, read, literal, fail, doc } = mount('<file-card src="att-id://3" /><code>att-id://3</code>')
  await expect.poll(read).toMatchObject({ source: doc, problem: null })
  expect(literal()?.textContent).toBe('att-id://3')
  expect(view.dom.querySelectorAll('.cm-reference-att')).toHaveLength(1)
  catalog[2]!.name = '新图.png'
  refs.refresh()
  await expect.poll(() => read().targets[0]?.name).toBe('新图.png')
  expect(read().text).toBe(doc)
  fail(true)
  await expect.poll(() => read().problem?.message).toContain('查询失败')
  catalog[2]!.id = '4'
  fail(false)
  await expect.poll(() => read().problem?.message).toContain('不可用')
  expect(read().source).toBe(doc)
  const from = read().text.indexOf('att-id://3')
  view.focus()
  view.dispatch({ changes: { from, to: from + 'att-id://3'.length }, selection: { anchor: from }, userEvent: 'delete.backward' })
  await expect.poll(() => currentCompletions(view.state).map(item => item.label)).toEqual(['att://'])
  await choose(view, 'att://')
  await choose(view, '新图.png')
  await expect.poll(read).toMatchObject({ source: doc.replace('://3', '://4').replace('file-card', 'image-card'), problem: null })
})

it('keeps the quoted cover unchanged and rejects a non-image ID', async () => {
  const { view, read, doc } = mount('---\ntitle: Test\ncover: "att-id://3"\n---\n\n<p>说明</p>', 'story')
  await expect.poll(read).toMatchObject({ source: doc, problem: null })
  expect(read().text).toBe(doc)
  expect(readArchive(view.state)?.meta?.cover).toBe('att-id://3')
  expect(readArchive(view.state)?.diagnostics.some(item => item.code === 'SE08')).toBe(false)
  const from = doc.indexOf('://3') + 3
  view.dispatch({ changes: { from, to: from + 1, insert: '2' } })
  await expect.poll(() => read().problem?.message).toContain('不可用')
  expect(read().problem).toMatchObject({ line: 3, from: doc.indexOf('att-id://') })
  expect(read().text).toContain('att-id://2')
  expect(read().source).toBe(doc.replace('att-id://3', 'att-id://2'))
})

it.each(['latest', '1'])('resolves a typed policy key with /%s and a fragment even when another title equals the key', async (edition) => {
  const address = `legal://terms/${edition}#scope`
  const { view, read, doc, lookup, catalog } = typed(`<link-card src="${address}">详情</link-card>`)
  catalog.push({ scheme: 'legal', id: '333', name: 'terms', key: 'unrelated', version: 1 })
  const expected = doc.replace(address, `legal-id://12345678901234567890/${edition}#scope`)
  await expect.poll(read).toMatchObject({ source: expected, problem: null })
  expect(lookup.mock.calls[0]![0].names).toMatchObject([{ name: 'terms', ... (edition === 'latest' ? { latest: true } : { version: 1 }) }])
  expect(view.state.sliceDoc()).toBe(expected)
  expect(readArchive(view.state)?.diagnostics.some(issue => issue.code === 'W48')).toBe(edition === '1')
})

it.each(['#范围', '#范围?说明', '?q=1#范围'])('retains %s through both levels when reselecting a policy ID', async (suffix) => {
  const original = `legal-id://6/2${suffix}`
  const { view, doc, read } = mount(`<content-card src="${original}">图注</content-card>`)
  view.focus()
  view.dispatch({ selection: { anchor: doc.indexOf(suffix) } })
  startCompletion(view)
  await choose(view, '甲')
  const entry = doc.replace(original, `legal://terms/${suffix}`)
  expect(view.state.sliceDoc()).toBe(entry)
  expect(view.state.selection.main.head).toBe(entry.indexOf(suffix))
  await expect.poll(() => currentCompletions(view.state)[0]?.detail).toBe('最新版')
  await choose(view, '甲')
  const expected = doc.replace(original, `legal-id://12345678901234567890/latest${suffix}`)
  await expect.poll(read).toMatchObject({ source: expected, problem: null })
  expect(readArchive(view.state)?.diagnostics.some(issue => issue.code === 'E42')).toBe(suffix.startsWith('?'))
  expect(undo(view)).toBe(true)
  expect(view.state.sliceDoc()).toBe(entry)
  expect(undo(view)).toBe(true)
  expect(view.state.sliceDoc()).toBe(doc)
})

it.each(['terms', 'terms/', 'terms/2', '甲/latest', 'Terms/1'])('keeps incomplete or unknown policy path %s editable without silently choosing a version', async (path) => {
  const { read, doc } = typed(`<content-card src="legal://${path}" />`)
  await expect.poll(() => !! read().problem?.pending).toBe(false)
  expect(read()).toMatchObject({ source: doc, text: doc, problem: expect.any(Object) })
})

it('leaves a typed policy query alone until completion closes, then binds the same latest ID as a pick', async () => {
  const { view, read, doc, lookup } = mount('<content-card src="" />')
  const from = doc.indexOf('""') + 1
  const address = 'legal://terms/latest'
  view.focus()
  view.dispatch({ changes: { from, insert: address }, selection: { anchor: from + address.length }, userEvent: 'input.type' })
  startCompletion(view)
  await expect.poll(() => currentCompletions(view.state).map(item => item.detail)).toEqual(['最新版'])
  expect(lookup.mock.calls.flatMap(([request]) => request.names)).toContainEqual(expect.objectContaining({ name: 'terms', latest: true }))
  expect(read().text).toContain(address)
  closeCompletion(view)
  await expect.poll(read).toMatchObject({ source: doc.replace('""', '"legal-id://12345678901234567890/latest"'), problem: null })
  expect(undo(view)).toBe(true)
  expect(view.state.sliceDoc()).toBe(doc)
})

it('maps strict source positions without a spurious warning', async () => {
  const { view, read, doc } = mount('<link-card src="legal-id://12345678901234567890/1">详情</link-card><good>甲</good>')
  await expect.poll(read).toMatchObject({ source: doc, problem: null })
  expect(editorPosition(read(), doc.indexOf('<good>'))).toBe(read().text.indexOf('<good>'))
  expect(readArchive(view.state)?.diagnostics.some(item => item.code === 'W07')).toBe(false)
})

it('tracks loading cards separately from the first invalid reference', async () => {
  const { read } = mount('<file-card src="" /><content-card src="legal-id://12345678901234567890/1" />')
  expect(read().pendingCards).toEqual(['legal/12345678901234567890/1'])
  await expect.poll(() => read().targets.length).toBe(1)
  expect(read().pendingCards ?? []).toEqual([])
})

it('rejects a self reference and a captioned policy directory link separately', async () => {
  const story = mount('<content-card src="story-id://7" />', 'story')
  const legal = mount('<link-card src="att-id://1">详情</link-card>')
  await expect.poll(() => story.read().problem?.message).toContain('自身')
  await expect.poll(() => legal.read().problem?.message).toContain('目录')
})

it('returns to plain text for web URLs and restores the reference on undo', async () => {
  const { view, literal, doc, read } = mount('<link-card src="att-id://3">外链</link-card>')
  await expect.poll(read).toMatchObject({ source: doc, problem: null })
  const from = read().text.indexOf('att-id://3')
  view.dispatch({ changes: { from, to: read().text.indexOf('"', from), insert: 'https://example.org/' } })
  expect(read().source).toBe(doc.replace('att-id://3', 'https://example.org/'))
  expect(literal()).toBeNull()
  expect(undo(view)).toBe(true)
  await expect.poll(read).toMatchObject({ source: doc, problem: null })
})

it.each([
  ['<file-card src="att-id://2?download=1#part" />', 'att-id://2', 'att://资料/说明.pdf?download=1#part'],
  ['<link-card src="story-id://8">档案</link-card>', 'story-id://8', 'story://另一篇'],
  ['<content-card src="legal-id://12345678901234567890/1" />', 'legal-id://', 'legal://terms/1'],
  ['<content-card src="legal-id://12345678901234567890/latest" />', 'legal-id://', 'legal://terms/latest'],
  ['<content-card src="legal-id://12345678901234567890/latest#正文" />', 'legal-id://', 'legal://terms/latest#正文'],
  ['<link-card src="legal-id://12345678901234567890/1#正文" />', 'legal-id://', 'legal://terms/1#正文'],
  ['---\ntitle: Test\ncover: "att-id://3"\n---\n', 'att-id://3', 'att://封面.png'],
])('shows a path only on hover over %s', async (source, id, path) => {
  const { view, doc, read } = mount(source, source.startsWith('---') || id.startsWith('story-id://') ? 'story' : 'legal')
  await expect.poll(read).toMatchObject({ source: doc, problem: null })
  expect(view.dom.querySelector('.cm-reference-path')).toBeNull()
  activateHover(view, doc.indexOf(id) + 1, 1)
  await expect.poll(() => view.dom.querySelector('.cm-reference-path')?.textContent).toBe(path)
  expect(view.state.sliceDoc()).toBe(doc)
  expect(undo(view)).toBe(false)
})

it.each(['<file-card src="att-id://66" />', '<file-card src="att://不存在" />', '<link-card src="https://example.org" />', '<p>att-id://2</p>', '<!-- att-id://2 -->'])('has no path tooltip for %s', async (body) => {
  const { view, read } = mount(body)
  await expect.poll(() => !! read().problem?.pending).toBe(false)
  activateHover(view, read().text.indexOf('://'), 1)
  await Promise.resolve()
  expect(view.dom.querySelector('.cm-reference-path')).toBeNull()
})

it('converts a recovered legacy pair to the original ID without inserting the name again', async () => {
  const { read, doc } = mount('<file-card src="att-id://2\u2002att://旧路径" />')
  expect(read().text).toBe(doc.replace('\u2002att://旧路径', ''))
  await expect.poll(read).toMatchObject({ source: read().text, problem: null })
  expect(read().targets).toHaveLength(1)
})

it('recovers only matching legacy addresses on load, even if lookup fails', async () => {
  const other = 'att-id://2\u2002story://原样'
  const example = 'att-id://2\u2002att://旧路径'
  const source = `---\r\ntitle: Test\r\ncover: "att-id://3\u2002att://旧图.png" # 注释\r\n---\r\n<p>${example}</p><file-card src="att-id://2#part\u2002att://旧路径#part" /><file-card src="${other}" />`
  const { read, view, fail } = mount(source, 'story')
  fail(true)
  const expected = source.replace('\u2002att://旧图.png', '').replace('\u2002att://旧路径#part', '').replaceAll('\r\n', '\n')
  expect(read()).toMatchObject({ source: expected, text: expected, problem: expect.any(Object) })
  await expect.poll(() => read().problem?.message).toContain('查询失败')
  expect(undo(view)).toBe(false)
  const from = expected.indexOf('att-id://2#part')
  view.dispatch({ changes: { from, to: from + 'att-id://2#part'.length, insert: example }, userEvent: 'input.paste' })
  expect(read().text).toBe(expected.replace('att-id://2#part', example))
})

it('offers only legal front matter and legal tags', async () => {
  const { view } = mount('<')
  view.focus()
  view.dispatch({ changes: { from: 4, insert: '\n' }, selection: { anchor: 4 } })
  startCompletion(view)
  await expect.poll(() => currentCompletions(view.state).map(item => item.label).sort()).toEqual(['description', 'scope', 'summary', 'title'])
  closeCompletion(view)
  view.dispatch({ selection: { anchor: view.state.doc.length } })
  startCompletion(view)
  const labels = () => currentCompletions(view.state).map(item => item.label)
  await expect.poll(labels).toContain('file-card')
  expect(labels()).not.toContain('carousel')
  expect(labels()).not.toContain('good')
  expect(labels()).toContain('content-card')
})
