// @vitest-environment happy-dom
import type { ContentStorySummary } from '@shared/types/content'
import { acceptCompletion, autocompletion, completionStatus, currentCompletions, setSelectedCompletion, startCompletion } from '@codemirror/autocomplete'
import { history, undo } from '@codemirror/commands'
import { EditorSelection, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { parse_story_html } from '@shared/content-story-html'
import { settings } from '@shared/settings'
import { readArchive, stmlEditor, stmlReferenceCompletionContext } from '@stupig/stml/editor'
import { expect, it, onTestFinished } from 'vitest'
import { story_lint_config } from '../../kinds/story/diagnostics'
import { create_stml_completion } from './completions'

const header = '---\ntitle: 编辑器验收\n---\n\n'

function editor(body: string, front_matter = header, stories: ContentStorySummary[] = []) {
  const sources = {
    stories: () => stories,
    story_id: () => null,
    folders: () => ['整活', '整活/子目录'],
    attachments: () => [
      { file_name: '根.txt', mime_type: 'text/plain', is_image: false },
      { file_name: '整活/2.png', reference_id: '42', mime_type: 'image/png', is_image: true },
      { file_name: '整活/子目录/规则.txt', reference_id: '52', mime_type: 'text/plain', is_image: false },
    ].map(file => ({ ... file, file_size: 1, url: '' })),
  }
  const { completion } = create_stml_completion(sources)
  const config = story_lint_config(settings.app.content.kinds.story, sources.stories(), sources.story_id(), sources.attachments(), sources.folders())
  const diagnostics = (state: EditorState) => parse_story_html(state.doc.toString(), config, readArchive(state)).issues
  const source = front_matter + body
  const point = source.indexOf('|')
  const view = new EditorView({
    parent: document.body,
    doc: source.replace('|', ''),
    selection: { anchor: point },
    extensions: [EditorState.allowMultipleSelections.of(true), history(), autocompletion({ interactionDelay: 0 }), stmlEditor({ kind: 'story', completion: { ... completion, diagnostics }, lint: false })],
  })
  onTestFinished(() => view.destroy())
  view.focus()
  return view
}

function labels(view: EditorView) {
  return Array.from(view.dom.querySelectorAll('.cm-completionLabel'), label => label.textContent)
}

function with_caret(view: EditorView) {
  const point = view.state.selection.main.head
  return `${view.state.sliceDoc(header.length, point)}|${view.state.sliceDoc(point)}`
}

async function pick(view: EditorView, label: string) {
  await expect.poll(() => labels(view)).toContain(label)
  const option = currentCompletions(view.state).findIndex(option => option.label === label)
  expect(option).toBeGreaterThanOrEqual(0)
  view.dispatch({ effects: setSelectedCompletion(option) })
  expect(acceptCompletion(view)).toBe(true)
}

it.each(['<section>\n  |\n</section>', '<p><image-card src="att-id://20">\n  |\n</image-card></p>'])('offers the current heading level as hashes are typed inside %s', async (body) => {
  const view = editor(body)
  for (const marker of ['#', '##']) {
    view.dispatch({ ... view.state.replaceSelection('#'), userEvent: 'input.type' })
    await expect.poll(() => labels(view)).toEqual([marker])
  }
  await pick(view, '##')
  expect(with_caret(view)).toBe(body.replace('|', '<h2>|</h2>'))
  expect(undo(view)).toBe(true)
  expect(with_caret(view)).toBe(body.replace('|', '##|'))
})

it('inserts a bare quote and offers its two optional attributes when requested', async () => {
  const inserted = editor('> |')
  expect(startCompletion(inserted)).toBe(true)
  await pick(inserted, '> ')
  expect(with_caret(inserted)).toBe('<blockquote>\n  <p>|</p>\n</blockquote>')

  const quote = editor('<blockquote |><p>正文</p></blockquote>')
  expect(startCompletion(quote)).toBe(true)
  await expect.poll(() => labels(quote).toSorted()).toEqual(['title', 'var'])
  expect(quote.dom.querySelectorAll('.cm-tooltip-autocomplete .i-lucide\\:sliders-horizontal')).toHaveLength(2)
  await pick(quote, 'var')
  expect(with_caret(quote)).toBe('<blockquote var="|"><p>正文</p></blockquote>')
  await expect.poll(() => labels(quote).toSorted()).toEqual(['error', 'info', 'tip', 'warning'])
  await pick(quote, 'warning')
  expect(with_caret(quote)).toBe('<blockquote var="warning|"><p>正文</p></blockquote>')
})

it('replaces the whole quote variant using the prefix before the caret', async () => {
  const view = editor('<blockquote var="ti|old" title="标题"><p>正文</p></blockquote>')
  expect(startCompletion(view)).toBe(true)
  await expect.poll(() => labels(view)).toEqual(['tip'])
  await pick(view, 'tip')
  expect(with_caret(view)).toBe('<blockquote var="tip|" title="标题"><p>正文</p></blockquote>')
})

it('shows a property icon for each YAML field completion', async () => {
  const view = editor('<p>正文</p>', '---\n|\n---\n')
  expect(startCompletion(view)).toBe(true)
  await expect.poll(() => labels(view).toSorted()).toEqual(['cover', 'description', 'labels', 'time', 'title'])
  expect(view.dom.querySelectorAll('.cm-tooltip-autocomplete .i-lucide\\:sliders-horizontal')).toHaveLength(5)
})

it.each([
  { field: 'src', body: '<link-card src="a|">链接</link-card>', front_matter: header, protocols: ['att://', 'story://'] },
  { field: 'cover', body: '<p>正文</p>', front_matter: '---\ntitle: 编辑器验收\ncover: a|\n---\n', protocols: ['att://'] },
])('shows only supported protocols after deleting the last character in $field', async ({ body, front_matter, protocols }) => {
  const view = editor(body, front_matter)
  const { head } = view.state.selection.main
  view.dispatch({ changes: { from: head - 1, to: head }, selection: { anchor: head - 1 }, userEvent: 'delete.backward' })
  await expect.poll(() => labels(view).toSorted()).toEqual(protocols)
})

it('keeps cover navigation inside the YAML quotes and filters out text files', async () => {
  const view = editor('<p>正文</p>', '---\ntitle: 编辑器验收\ncover: "|" # 注释\n---\n')
  startCompletion(view)
  await expect.poll(() => labels(view)).toEqual(['att://'])
  await pick(view, 'att://')
  expect(view.state.sliceDoc()).toContain('cover: "att://" # 注释')
  await expect.poll(() => labels(view)).toEqual(['整活'])
  await pick(view, '整活')
  expect(view.state.sliceDoc()).toContain('cover: "att://整活/" # 注释')
  await pick(view, '2.png')
  expect(view.state.sliceDoc()).toContain('cover: "att-id://42" # 注释')
})

it('keeps the card type when picking the protocol and adapts it to the selected folder and image', async () => {
  const view = editor('<image-card src="|" />')
  startCompletion(view)
  await expect.poll(() => labels(view)).toEqual(['att://'])
  await pick(view, 'att://')
  expect(with_caret(view)).toBe('<image-card src="att://|" />')
  await expect.poll(() => labels(view)).toEqual(['整活', '根.txt'])
  await pick(view, '整活')
  expect(with_caret(view)).toBe('<file-card src="att://整活/|" />')
  await expect.poll(() => labels(view)).toEqual(['子目录', '2.png'])
  await pick(view, '2.png')
  expect(with_caret(view)).toBe('<image-card src="att-id://42|" />')
})

it.each(['att://', 'att-id://'])('continues by name from %s and keeps the suffix until a nested file supplies its ID', async (prefix) => {
  const view = editor(`<file-card src="${prefix}|?x=1&amp;y=2#part" />`)
  startCompletion(view)
  await pick(view, '整活')
  expect(with_caret(view)).toBe('<file-card src="att://整活/|?x=1&amp;y=2#part" />')
  await pick(view, '子目录')
  expect(with_caret(view)).toBe('<file-card src="att://整活/子目录/|?x=1&amp;y=2#part" />')
  await pick(view, '规则.txt')
  expect(with_caret(view)).toBe('<file-card src="att-id://52?x=1&amp;y=2#part|" />')
})

it.each(['|att-id://52', 'att-i|d://52', 'att-id://5|2', 'att-id://52|', 'att-id://52/extra|'])('reopens the attachment root at %s', async (address) => {
  const view = editor(`<file-card src="${address}" />`)
  startCompletion(view)
  await expect.poll(() => labels(view)).toEqual(['整活', '根.txt'])
  await pick(view, '整活')
  expect(with_caret(view)).toBe('<file-card src="att://整活/|" />')
  await pick(view, '2.png')
  expect(with_caret(view)).toBe('<image-card src="att-id://42|" />')
})

it.each(['src', 'cover'])('opens the attachment root after typing att-id:// in %s and continues inside a directory', async (field) => {
  const view = field === 'src'
    ? editor('<link-card src="|">链接</link-card>')
    : editor('<p>正文</p>', '---\ntitle: 编辑器验收\ncover: "|" # 注释\n---\n')
  for (const insert of 'att-id://') {
    const from = view.state.selection.main.head
    view.dispatch({ changes: { from, insert }, selection: { anchor: from + 1 }, userEvent: 'input.type' })
  }
  await expect.poll(() => labels(view)).toEqual(field === 'src' ? ['整活', '根.txt'] : ['整活'])
  await pick(view, '整活')
  expect(view.state.sliceDoc()).toContain('"att://整活/"')
  await pick(view, '2.png')
  expect(view.state.sliceDoc()).toContain(field === 'src' ? '<link-card src="att-id://42">链接</link-card>' : 'cover: "att-id://42" # 注释')
  expect(completionStatus(view.state)).toBeNull()
})

it('keeps @ as text through nested folders until a file is chosen', async () => {
  const view = editor('<p>|原文</p>')
  const point = view.state.selection.main.head
  view.dispatch({ changes: { from: point, insert: '@' }, selection: { anchor: point + 1 }, userEvent: 'input.type' })
  await expect.poll(() => labels(view)).toEqual(['story://', 'att://'])
  await pick(view, 'att://')
  expect(with_caret(view)).toBe('<p>@att://|原文</p>')
  await expect.poll(() => labels(view)).toEqual(['整活', '根.txt'])
  await pick(view, '整活')
  expect(with_caret(view)).toBe('<p>@att://整活/|原文</p>')
  await expect.poll(() => labels(view)).toEqual(['子目录', '2.png'])
  await pick(view, '子目录')
  expect(with_caret(view)).toBe('<p>@att://整活/子目录/|原文</p>')
  await expect.poll(() => labels(view)).toEqual(['规则.txt'])
  await pick(view, '规则.txt')
  expect(with_caret(view)).toBe('<p><file-card src="att-id://52|" />原文</p>')
  expect(undo(view)).toBe(true)
  expect(with_caret(view)).toBe('<p>@att://整活/子目录/|原文</p>')
})

it('places each completed src caret before the quote and keeps nonmatching carets', async () => {
  const view = editor('<p><file-card src="att://根|旧.txt" /> <file-card src="att://根旧.txt" /> <file-card src="att://根另.txt" /> <img src="att://根旧.txt"></p>')
  const source = view.state.sliceDoc()
  const prefix = 'att://根'
  view.dispatch({ selection: EditorSelection.create([
    view.state.selection.main,
    EditorSelection.cursor(source.indexOf('att://根旧.txt', view.state.selection.main.head) + prefix.length),
    EditorSelection.cursor(source.indexOf('att://根另.txt') + prefix.length),
    EditorSelection.cursor(source.lastIndexOf('att://根旧.txt') + prefix.length),
  ]) })
  expect(startCompletion(view)).toBe(true)
  await pick(view, '根.txt')
  const url = 'att://根.txt'
  const expected = source.replaceAll('<file-card src="att://根旧.txt"', `<file-card src="${url}"`)
  expect(view.state.sliceDoc()).toBe(expected)
  expect(view.state.selection.ranges.map(({ head }) => head)).toEqual([
    expected.indexOf(url) + url.length,
    expected.lastIndexOf(url) + url.length,
    expected.indexOf('att://根另.txt') + prefix.length,
    expected.lastIndexOf('att://根旧.txt') + prefix.length,
  ])
})

it.each(['<a href="att://|">链接</a>', '<img src="att://|">', '<audio src="att://|"></audio>', '<video poster="att://|"></video>'])('skips archive completion in %s', async (body) => {
  const view = editor(body)
  expect(startCompletion(view)).toBe(true)
  await expect.poll(() => completionStatus(view.state)).toBeNull()
})

it.each([
  '<ul>|</ul>', '<table><tbody><tr>|</tr></tbody></table>', '<pre>|</pre>', '<code>|</code>',
  '<!-- | -->', '<file-card src="|" />', '<p title="|">正文</p>', '<p>实体 &am|p;</p>',
])('does not summon resources when typing @ outside a card slot at %s', (body) => {
  const view = editor(body)
  const from = view.state.selection.main.head
  view.dispatch({ changes: { from, insert: '@' }, selection: { anchor: from + 1 }, userEvent: 'input.type' })
  expect(stmlReferenceCompletionContext(view.state)).toBeUndefined()
})

it('keeps the caret in src when @ inserts an image card directly', async () => {
  const view = editor('<p>@att://整活/2|</p>')
  expect(startCompletion(view)).toBe(true)
  await pick(view, '2.png')
  expect(with_caret(view)).toBe('<p><image-card src="att-id://42|" /></p>')
})

const linked_story: ContentStorySummary = {
  id: 2,
  title: '相关档案',
  labels: [],
  event_precision: 'day',
  event_dates: [],
  created_at: '2026-12-01',
  updated_at: '2026-12-01',
  desc: null,
  cover: null,
  cover_version: null,
  cover_url: null,
}

it('keeps @ as text through the title search and inserts an unversioned story once selected', async () => {
  const view = editor('<p>@st|</p>', header, [linked_story])
  expect(startCompletion(view)).toBe(true)
  await expect.poll(() => labels(view)).toEqual(['story://'])
  await pick(view, 'story://')
  expect(with_caret(view)).toBe('<p>@story://|</p>')
  const from = view.state.selection.main.head
  view.dispatch({ changes: { from, insert: '相关' }, selection: { anchor: from + 2 }, userEvent: 'input.type' })
  expect(with_caret(view)).toBe('<p>@story://相关|</p>')
  await pick(view, '相关档案')
  expect(with_caret(view)).toBe('<p><content-card src="story-id://2|"></content-card></p>')
  expect(completionStatus(view.state)).toBeNull()
})

it.each(['|', 'stor|y://'])('starts story completion with just the protocol at %s', async (src) => {
  const view = editor(`<content-card src="${src}">图注</content-card>`, header, [linked_story])
  startCompletion(view)
  await expect.poll(() => labels(view)).toEqual(['story://'])
  await pick(view, 'story://')
  expect(with_caret(view)).toBe('<content-card src="story://|">图注</content-card>')
  await pick(view, '相关档案')
  expect(with_caret(view)).toBe('<content-card src="story-id://2|">图注</content-card>')
  expect(completionStatus(view.state)).toBeNull()
})

it.each(['story://相关|', '|story-id://2', 'stor|y-id://2', 'story-id://7|89', 'story-id://789/latest|'])('picks a story in one step and keeps the suffix at %s', async (address) => {
  const view = editor(`<link-card src="${address}?a=1#part">链接文字</link-card>`, header, [linked_story])
  startCompletion(view)
  await pick(view, '相关档案')
  expect(with_caret(view)).toBe('<link-card src="story-id://2?a=1#part|">链接文字</link-card>')
})

it.each([
  ['<file-card src="att://整活/2|" alt="说明"><em>图注</em></file-card>', '2.png', '<image-card src="att-id://42|" alt="说明"><em>图注</em></image-card>'],
  ['<image-card src="att://根|" alt="说明">图注</image-card>', '根.txt', '<file-card src="att://根.txt|" alt="说明">图注</file-card>'],
  ['<image-card src="att://根|" />', '根.txt', '<file-card src="att://根.txt|" />'],
])('switches the attachment tag on completion without rewriting its slot in %s', async (before, label, after) => {
  const view = editor(before)
  expect(startCompletion(view)).toBe(true)
  await pick(view, label)
  expect(with_caret(view)).toBe(after)
  expect(undo(view)).toBe(true)
  expect(with_caret(view)).toBe(before)
})

it('keeps linked renaming paused if another tag is unclosed', async () => {
  const view = editor('<p><|em>正文</em></p><good>')
  expect(startCompletion(view)).toBe(true)
  await pick(view, 'strong')
  expect(with_caret(view)).toBe('<p><strong|>正文</em></p><good>')
})

it.each([
  ['<p><|em>正文</em></p>', '<p><strong|>正文</strong></p>'],
  ['<p><em>正文</|em></p>', '<p><strong>正文</strong|></p>'],
])('completes the pair in %s with a tag icon and one undo', async (before, after) => {
  const view = editor(before)
  expect(startCompletion(view)).toBe(true)
  await expect.poll(() => view.dom.querySelector('.cm-tooltip-autocomplete .i-lucide\\:code-xml')).not.toBeNull()
  expect(labels(view)).toContain('file-card')
  await pick(view, 'strong')
  expect(with_caret(view)).toBe(after)
  expect(undo(view)).toBe(true)
  expect(with_caret(view)).toBe(before)
})

it('suggests only unique warnings from the directive line while typing an HTML comment', async () => {
  const view = editor([
    '<p><file-card src="att://缺失.txt" /> <file-card src="att://另一个.txt" /> <link-card src="story://编辑器验收">当前档案</link-card><!-- suppress| --></p>',
    '',
    '<p><link-card src="story://缺失" /></p>',
  ].join('\n'))
  const { head } = view.state.selection.main
  view.dispatch({ changes: { from: head, insert: ':' }, selection: { anchor: head + 1 }, userEvent: 'input.type' })
  await expect.poll(() => labels(view)).toEqual(['W12'])
  expect(view.dom.querySelector('.cm-completionDetail')?.textContent).toBe('附件引用目标不存在')
  await pick(view, 'W12')
  expect(with_caret(view)).toContain('<!-- suppress: W12| -->')
})

it.each([
  ['|', ''],
  ['SW|99 SE16', ' SE16'],
])('completes the code at %s in a YAML comment', async (before, after) => {
  const view = editor('<p>正文</p>', `---\ntitle: 编辑器验收\nlabels:\n- 标签 # suppress: ${before}\n---\n`)
  expect(startCompletion(view)).toBe(true)
  await expect.poll(() => labels(view)).toEqual(['SW02'])
  await pick(view, 'SW02')
  const source = view.state.sliceDoc()
  expect(source).toContain(`# suppress: SW02${after}\n`)
  expect(view.state.selection.main.head).toBe(source.indexOf('SW02') + 'SW02'.length)
})

it.each([
  ['att://缺失.png', 'W12'],
  ['att://根.txt', 'W43'],
])('offers %s cover warnings on the YAML block indicator line', async (url, code) => {
  const view = editor('<p>正文</p>', `---\ntitle: 编辑器验收\ncover: >- # suppress: |\n  ${url}\n---\n`)
  expect(startCompletion(view)).toBe(true)
  await expect.poll(() => labels(view)).toEqual([code])
  await pick(view, code)
  expect(view.state.sliceDoc()).toContain(`cover: >- # suppress: ${code}\n  ${url}`)
})

it('names an unsupported iframe address warning in the suppression menu', async () => {
  const view = editor('<iframe-card src="https://example.com/embed">标题</iframe-card><!-- suppress: | -->')
  expect(startCompletion(view)).toBe(true)
  await expect.poll(() => labels(view)).toContain('SW04')
  const row = Array.from(view.dom.querySelectorAll('.cm-completionLabel')).find(label => label.textContent === 'SW04')?.parentElement
  expect(row?.querySelector('.cm-completionDetail')?.textContent).toBe('已识别协议的 iframe 嵌入地址无效')
})

it.each([
  { marker: '# su|', insert: 'p', remove: 0, event: 'input.type' },
  { marker: '# suppress|', insert: ':', remove: 0, event: 'input.type' },
  { marker: '|', insert: '# suppress: ', remove: 0, event: 'input.paste' },
  { marker: '# suppress: SW01|', insert: '', remove: 1, event: 'delete.backward' },
])('opens the YAML warning menu for $event at $marker', async ({ marker, insert, remove, event }) => {
  const view = editor('<p>正文</p>', `---\ntitle: 编辑器验收\nlabels:\n  - 标签\n  - 标签 ${marker}\n---\n`)
  const { head } = view.state.selection.main
  view.dispatch({ changes: { from: head - remove, to: head, insert }, selection: { anchor: head - remove + insert.length }, userEvent: event })
  await expect.poll(() => labels(view)).toEqual(['SW01'])
  await pick(view, 'SW01')
  expect(view.state.sliceDoc()).toContain('- 标签 # suppress: SW01\n')
})

it('keeps the YAML menu closed when only a different line has a warning', async () => {
  const view = editor('<p>正文</p>', '---\ntitle: 编辑器验收\nlabels:\n  - 标签\n  # suppress: |\n  - 标签\n---\n')
  expect(startCompletion(view)).toBe(true)
  await expect.poll(() => completionStatus(view.state)).toBeNull()
})

it('keeps a YAML scalar with a hash literal out of suppression completion', async () => {
  const view = editor('<p>正文</p>', '---\ntitle: 编辑器验收\nlabels:\n- "标签 # sup|"\n---\n')
  expect(startCompletion(view)).toBe(true)
  await expect.poll(() => completionStatus(view.state)).toBeNull()
})

it('does not offer already suppressed warnings on the current line', async () => {
  const view = editor([
    '<p><link-card src="story://上文缺失" /><!-- suppress: W11 --></p>',
    '',
    '<p><file-card src="att://缺失.txt" /> <link-card src="story://缺失" /><!-- suppress: W12 | --></p>',
  ].join('\n'))
  expect(startCompletion(view)).toBe(true)
  await expect.poll(() => labels(view)).toEqual(['W11', 'W46'])
})

it('looks up warnings on the directive line when completing a multiline comment', async () => {
  const view = editor('<p><file-card src="att://缺失.txt" /><!-- suppress:\n| --></p>')
  expect(startCompletion(view)).toBe(true)
  await expect.poll(() => labels(view)).toContain('W12')
  await pick(view, 'W12')
  expect(with_caret(view)).toContain('<!-- suppress:\nW12| -->')
})
