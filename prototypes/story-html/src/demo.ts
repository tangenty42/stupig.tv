import type { EditorView as EditorViewType } from '@codemirror/view'
import type { ArchiveDocument, SourceRange } from './core.ts'
import type { StoryHtmlResourceOption } from './editor.ts'
import { closeBrackets, deleteBracketPair } from '@codemirror/autocomplete'
import { history, undo } from '@codemirror/commands'
import { bracketMatching, defaultHighlightStyle, HighlightStyle, syntaxHighlighting, syntaxTree } from '@codemirror/language'
import { search, searchKeymap } from '@codemirror/search'
import { EditorState } from '@codemirror/state'
import { drawSelection, dropCursor, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers } from '@codemirror/view'
import { tags } from '@lezer/highlight'
import { computed, createApp, defineComponent, h, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { publicArchive } from './core.ts'
import { createDemoResources, demoSource } from './demo-resources.ts'
import { readArchive, saveStoryHtml, storyHtmlEditor } from './editor.ts'
import { archiveSpecialLabels } from './labels.ts'
import { attachArchiveScrollSync, attachArchiveStickyHeadings } from './preview-scroll.ts'
import { ArchivePreview } from './preview.ts'
import './preview.css'
import './demo.css'

const editorTheme = EditorView.theme({
  '&': { backgroundColor: '#172421', color: '#e4ebe4', height: '100%' },
  '&.cm-focused': { outline: 'none' },
  '.cm-content': { fontFamily: 'var(--font-code)', fontSize: '13.5px', padding: '20px 0 72px', caretColor: '#e8f7c8', lineHeight: '1.8' },
  '.cm-line': { paddingLeft: '10px', paddingRight: '22px' },
  '.cm-scroller': { overflow: 'auto' },
  '.cm-gutters': { backgroundColor: '#172421', border: '0', color: '#86958b', fontFamily: 'var(--font-code)', padding: '0 4px 0 8px' },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: '#ffffff0a' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, .cm-content ::selection': { background: '#426455' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: '#e8f7c8' },
  '.cm-panel': { color: '#e4ebe4', backgroundColor: '#253631' },
  '.cm-panels': { borderColor: '#3a4b42' },
}, { dark: true })

const editorHighlight = syntaxHighlighting(HighlightStyle.define([
  { tag: tags.tagName, color: '#a2d2af' },
  { tag: tags.attributeName, color: '#c5d7e6' },
  { tag: [tags.string, tags.attributeValue], color: '#edcb94' },
  { tag: tags.number, color: '#f2aa7e' },
  { tag: [tags.bool, tags.null], color: '#dcacea' },
  { tag: [tags.angleBracket, tags.punctuation], color: '#94a99d' },
  { tag: tags.comment, color: '#9aaba2', fontStyle: 'italic' },
  { tag: tags.character, color: '#dcacea' },
  { tag: tags.invalid, textDecoration: 'underline wavy #eb9a77' },
]))

const optionIcons: Record<string, string> = { image: '▧', file: '▤', link: '↗', story: '▣', label: '◇', keyword: 'Aa' }
const draftKey = 'story-html-prototype:draft'

const App = defineComponent({
  setup() {
    const editorHost = ref<HTMLElement>()
    const previewPane = ref<HTMLElement>()
    const archive = shallowRef<ArchiveDocument>()
    const mode = ref<'full' | 'public'>('full')
    const cursor = ref({ line: 1, column: 1 })
    const saveMessage = ref('')
    const resources = createDemoResources()
    const previewDocument = computed(() => {
      if (! archive.value || archive.value.frontMatter.status === 'unclosed')
        return null
      return mode.value === 'public' ? publicArchive(archive.value) : archive.value
    })
    const errors = computed(() => archive.value?.diagnostics.filter(diagnostic => diagnostic.severity === 'error').length ?? 0)
    const warnings = computed(() => archive.value?.diagnostics.filter(diagnostic => diagnostic.severity === 'warning').length ?? 0)
    const previewMessage = computed(() => {
      if (! archive.value)
        return '正在解析正文…'
      if (archive.value.frontMatter.status === 'unclosed')
        return '请先用 --- 闭合摘要区。'
      return '修复文档错误后即可查看公开预览。'
    })
    let view: EditorViewType | undefined
    let savedDocument: EditorState['doc'] | undefined
    let stopSync: (() => void) | undefined
    let stopSticky: (() => void) | undefined
    const diagnostics = computed(() => {
      const issues = archive.value?.diagnostics
      const doc = view?.state.doc
      if (! issues || ! doc)
        return []
      return issues.map((diagnostic) => {
        const from = Math.min(diagnostic.from, doc.length)
        const line = doc.lineAt(from)
        return { ... diagnostic, line: line.number, column: from - line.from + 1 }
      })
    })

    function updateCursor(state: EditorState) {
      const caret = state.selection.main.head
      const line = state.doc.lineAt(caret)
      cursor.value = { line: line.number, column: caret - line.from + 1 }
    }

    function connectScroll() {
      stopSync?.()
      stopSync = undefined
      if (mode.value === 'full' && view && previewPane.value)
        stopSync = attachArchiveScrollSync(view, previewPane.value)
    }

    onMounted(() => {
      if (! editorHost.value || ! previewPane.value)
        return
      let source = demoSource
      try {
        source = window.localStorage.getItem(draftKey) ?? demoSource
      }
      catch {
        saveMessage.value = '此浏览器无法读取本地草稿。'
      }
      view = new EditorView({
        parent: editorHost.value,
        state: EditorState.create({
          doc: source,
          extensions: [
            lineNumbers(),
            highlightActiveLineGutter(),
            highlightSpecialChars(),
            history(),
            drawSelection(),
            dropCursor(),
            EditorState.allowMultipleSelections.of(true),
            bracketMatching(),
            closeBrackets(),
            highlightActiveLine(),
            search(),
            syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
            keymap.of([
              { key: 'Mod-z', run: undo, preventDefault: true },
              { key: 'Backspace', run: deleteBracketPair },
              ... searchKeymap.filter(binding => binding.key === 'Mod-f' || binding.key === 'Mod-g'),
            ]),
            EditorView.lineWrapping,
            EditorView.contentAttributes.of({ 'aria-label': '档案 HTML 源码' }),
            editorTheme,
            editorHighlight,
            storyHtmlEditor({
              checkReference: resources.checkReference,
              save: {
                write(source, fixes) {
                  try {
                    window.localStorage.setItem(draftKey, source)
                    savedDocument = view?.state.doc
                    saveMessage.value = fixes ? `已保存到此浏览器，修复 ${fixes} 处。` : '已保存到此浏览器。'
                  }
                  catch {
                    saveMessage.value = '此浏览器无法保存草稿，源码仍在编辑器中。'
                  }
                },
                onInvalid() {
                  saveMessage.value = '请先修复文档错误。'
                },
              },
              completion: {
                resources: ({ query, mode, tag }) => resources.options.filter((option: StoryHtmlResourceOption) => {
                  if (tag === 'iframe-card')
                    return false
                  const value = query.replace(/^(?:att|content):\/\//i, '').normalize('NFC').toLowerCase()
                  const needsImage = mode === 'cover'
                  const attachmentCard = tag === 'file-card' || tag === 'image-card'
                  return (! needsImage || option.kind === 'image') && (! attachmentCard || option.kind !== 'story')
                    && option.label.normalize('NFC').toLowerCase().includes(value)
                }),
                labels: () => ['运动', '现场记录', '摄影', '社团', ... archiveSpecialLabels].map(label => ({ label, type: 'label' })),
                menu: {
                  icons: false,
                  tooltipClass: () => 'archive-completions',
                  optionClass: option => `archive-option archive-option-${option.type ?? 'default'}`,
                  addToOptions: [{
                    position: 20,
                    render(option) {
                      const icon = document.createElement('span')
                      icon.className = 'archive-option-icon'
                      icon.setAttribute('aria-hidden', 'true')
                      icon.textContent = optionIcons[option.type ?? ''] ?? '‹›'
                      return icon
                    },
                  }],
                },
              },
            }),
            EditorView.updateListener.of(({ state, startState, docChanged, selectionSet }) => {
              if (docChanged || syntaxTree(state) !== syntaxTree(startState))
                archive.value = readArchive(state)
              if (docChanged || selectionSet)
                updateCursor(state)
              if (docChanged && savedDocument)
                saveMessage.value = state.doc.eq(savedDocument) ? '' : '有未保存的更改。'
            }),
          ],
        }),
      })
      savedDocument = view.state.doc
      archive.value = readArchive(view.state)
      updateCursor(view.state)
      stopSticky = attachArchiveStickyHeadings(previewPane.value)
      void nextTick(connectScroll)
    })

    watch(mode, () => {
      void nextTick(connectScroll)
    })

    onUnmounted(() => {
      stopSync?.()
      stopSticky?.()
      view?.destroy()
      resources.dispose()
    })

    function jumpToDiagnostic(diagnostic: SourceRange) {
      if (! view)
        return
      const { length } = view.state.doc
      const from = Math.min(diagnostic.from, length)
      const to = Math.min(diagnostic.to, length)
      view.dispatch({
        selection: { anchor: from, head: to },
        effects: EditorView.scrollIntoView(from, { y: 'center' }),
        userEvent: 'select',
      })
      view.focus()
    }

    function saveDraft() {
      if (view && saveStoryHtml(view))
        view.focus()
    }

    return () => h('main', { class: 'workbench' }, [
      h('header', { class: 'workbench-header' }, [
        h('div', { class: 'workbench-title' }, [
          h('span', { 'class': 'workspace-mark', 'aria-hidden': 'true' }, '‹/›'),
          h('h1', '档案编辑器'),
        ]),
        h('div', { class: 'workbench-actions' }, [
          h('span', { class: 'save-message', role: 'status' }, saveMessage.value),
          h('button', { class: 'save-button', type: 'button', onClick: saveDraft }, '保存'),
        ]),
      ]),
      h('div', { class: 'workspace' }, [
        h('section', { 'class': 'editor-pane', 'aria-label': 'HTML 源码区' }, [
          h('div', { class: 'pane-bar editor-bar' }, [
            h('h2', 'HTML 源码'),
            h('span', { class: 'cursor-position' }, `行 ${cursor.value.line}  ·  列 ${cursor.value.column}`),
          ]),
          h('div', { ref: editorHost, class: 'editor-host' }),
          h('section', { 'class': 'diagnostics-pane', 'aria-labelledby': 'archive-diagnostics-title' }, [
            h('div', { class: 'diagnostics-heading' }, [
              h('h3', { id: 'archive-diagnostics-title' }, '诊断'),
              h('span', { class: ['diagnostics-status', { 'has-errors': errors.value }], role: 'status' },
                ! archive.value ? '正在解析' : errors.value || warnings.value ? `${errors.value} 个错误 · ${warnings.value} 个警告` : '检查通过'),
            ]),
            diagnostics.value.length
              ? h('ul', { class: 'diagnostics-list' }, diagnostics.value.map((diagnostic, index) =>
                  h('li', { key: `${diagnostic.from}-${diagnostic.to}-${index}` }, [
                    h('button', { class: ['diagnostic-item', `is-${diagnostic.severity}`], type: 'button', onClick: () => jumpToDiagnostic(diagnostic) }, [
                      h('span', { class: 'diagnostic-severity' }, diagnostic.severity === 'error' ? '错误' : '警告'),
                      h('span', { class: 'diagnostic-message' }, diagnostic.message),
                      h('span', { class: 'diagnostic-position' }, [
                        h('span', { class: 'diagnostic-line' }, `行 ${diagnostic.line}`),
                        ` · 列 ${diagnostic.column}`,
                      ]),
                    ]),
                  ]),
                ))
              : null,
          ]),
        ]),
        h('section', { 'class': 'preview-pane', 'aria-label': '预览区' }, [
          h('div', { class: 'pane-bar preview-bar' }, [
            h('h2', '预览'),
            h('div', { 'class': 'preview-toggle', 'role': 'group', 'aria-label': '选择预览版本' }, [
              h('button', { 'type': 'button', 'aria-pressed': mode.value === 'full', 'onClick': () => { mode.value = 'full' } }, '完整'),
              h('button', { 'type': 'button', 'aria-pressed': mode.value === 'public', 'onClick': () => { mode.value = 'public' } }, '公开'),
            ]),
          ]),
          h('div', { ref: previewPane, class: 'preview-scroll' }, [
            previewDocument.value
              ? h(ArchivePreview, {
                  document: previewDocument.value,
                  resolveDestination: resources.resolve,
                  sourceAnchors: mode.value === 'full',
                  stickyHeadings: true,
                })
              : h('p', { class: 'preview-message', role: 'status' }, previewMessage.value),
          ]),
        ]),
      ]),
      h('footer', { class: 'workbench-footer' }, [
        shortcut(['Ctrl/⌘', 'S'], '保存并修复格式'),
        shortcut(['Ctrl/⌘', 'Z'], '撤回修复'),
        shortcut(['Ctrl/⌘', 'F'], '查找'),
        shortcut(['# … ######', '空格'], '标题'),
        shortcut(['Alt', '/'], '补全'),
        shortcut(['Alt', '← / →'], '逐字符移动'),
        shortcut(['Tab', 'Shift+Tab'], '增减缩进'),
        shortcut(['Ctrl', 'Shift', 'Backspace'], '解包标签'),
        shortcut(['Enter'], '添加子元素或拆分列表项、单元格'),
        shortcut(['Enter', 'Enter'], '新建或拆分段落'),
        shortcut(['Shift+Enter'], '源码换行'),
      ]),
    ])
  },
})

function shortcut(keys: string[], label: string) {
  return h('span', { class: 'shortcut' }, [
    h('span', { class: 'shortcut-keys' }, keys.map((key, index) => h('kbd', { key: index }, key))),
    h('span', label),
  ])
}

createApp(App).mount('#app')
