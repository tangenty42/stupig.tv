import type { ChangeDesc } from '@codemirror/state'
import type { ContentStoryAttachment, ContentStorySummary } from '@shared/types/content'
import type { ArchiveDocument, ArchiveNode } from '@stupig/stml'
import type { EditorCompletionSources } from './editor/completions'
import type { LintListItem } from './editor/diagnostics'
import type { StoryEditorPosition } from './editor/view-state'
import type { AttachmentUploadPick } from '~/features/content/uploads/picks'
import { closeBrackets, deleteBracketPair } from '@codemirror/autocomplete'
import { history, historyField, undo } from '@codemirror/commands'
import { bracketMatching } from '@codemirror/language'
import { lintGutter } from '@codemirror/lint'
import { Annotation, Compartment, EditorState, Prec, Transaction } from '@codemirror/state'
import { drawSelection, dropCursor, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers, scrollPastEnd } from '@codemirror/view'
import { link_file_name_byte_length } from '@shared/content-markdown'
import { normalize_story_line_endings, parse_story_html } from '@shared/content-story-html'
import { settings } from '@shared/settings'
import { parseArchive, scanFrontMatter } from '@stupig/stml'
import { formatStoryHtmlForSave, readArchive, storyHtmlEditor } from '@stupig/stml/editor'
import { parseArchiveForEditor } from '@stupig/stml/editor-archive'
import { isArchiveWarningSuppressed } from '@stupig/stml/lint-suppressions'
import { content_attachment_markdown_group } from '~/features/content/attachments/drag'
import { attachment_pick_from_file } from '~/features/content/uploads/picks'
import { create_story_html_completion, refresh_completion_sources, refresh_completion_usage } from './editor/completions'
import { create_story_lint, diagnostics_to_items, refresh_story_lint, story_lint_config } from './editor/diagnostics'
import { search_field } from './editor/search'
import { theme_extensions } from './editor/themes'
import { useMarkdownEditorScrollSync } from './scroll-sync'
import { useMarkdownSearch } from './search'

interface StoryEditorOptions {
  model: Ref<string>
  host: Ref<HTMLElement | undefined>
  preview_pane: Ref<HTMLElement | undefined>
  fullscreen: Ref<boolean>
  mode: Ref<'edit' | 'preview'>
  readonly?: () => boolean
  allow_write?: () => boolean
  history_key?: () => number | undefined
  sources: Omit<EditorCompletionSources, 'stories' | 'attachments'> & {
    stories: () => ContentStorySummary[] | null
    attachments: () => ContentStoryAttachment[] | null
  }
  on_lint: (items: LintListItem[]) => void
  on_files_pasted: (files: AttachmentUploadPick[], position: number) => void
}

interface DocumentVersion {
  next?: { changes: ChangeDesc, version: DocumentVersion }
}

function enclosing_carousel(nodes: readonly ArchiveNode[], position: number): { from: number, to: number, opener: number } | undefined {
  for (const node of nodes) {
    if (node.type !== 'element' || position < node.openTo || node.closeFrom === undefined || position > node.closeFrom)
      continue
    const child = enclosing_carousel(node.children, position)
    if (child)
      return child
    if (node.tag === 'carousel')
      return { from: node.openTo, to: node.closeFrom, opener: node.openFrom }
  }
}

function attachment_position(nodes: readonly ArchiveNode[], position: number): number {
  for (const node of nodes) {
    if (node.type !== 'element' || position <= node.from || position >= node.to)
      continue
    if (node.tag === 'pre' || node.tag === 'code' || (node.closeFrom !== undefined && position > node.closeFrom))
      return node.to
    if (position < node.openTo)
      return node.from
    return attachment_position(node.children, position)
  }
  return position
}

/** Owns one CodeMirror instance and every subscription that depends on it. */
export function useStoryEditor(options: StoryEditorOptions) {
  const { model, sources, fullscreen } = options
  const color_mode = useMyColorMode()
  const editor_ready = ref(false)
  const issues = ref<LintListItem[]>([])
  let view: EditorView | null = null
  // Only a pending insertion holds an older version. Its forward links keep
  // offset mappings, without retaining previous documents or their text.
  let version: DocumentVersion = {}
  let disposed = false
  const theme_compartment = new Compartment()
  const overscroll_compartment = new Compartment()
  const readonly_compartment = new Compartment()
  const history_compartment = new Compartment()
  const external_update = Annotation.define<boolean>()
  const readonly_extensions = () => [EditorState.readOnly.of(!! options.readonly?.()), EditorView.editable.of(! options.readonly?.())]
  const search = useMarkdownSearch(() => view)
  let restoring_scroll = false
  let pending_position: StoryEditorPosition | null = null
  let restore_generation = 0
  let restore_observer: ResizeObserver | null = null
  const summary_line_count = computed(() => model.value.slice(0, scanFrontMatter(model.value).bodyFrom).split('\n').length - 1)
  const scroll_sync = useMarkdownEditorScrollSync(() => view, options.preview_pane, () => summary_line_count.value, () => restoring_scroll)
  const restore_measure_key = {}
  const intent_events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const
  let resume_focus = false

  function remember_focus() {
    // hasFocus is already false when the browser window loses focus.
    if (view && document.activeElement === view.contentDOM)
      resume_focus = true
  }

  function restore_focus() {
    if (! resume_focus || ! view || document.visibilityState !== 'visible' || ! document.hasFocus()
      || view.state.readOnly || options.allow_write?.() === false) {
      return
    }
    resume_focus = false
    const active = document.activeElement
    if ((fullscreen.value || options.mode.value === 'edit') && (! active || active === document.body || active === document.documentElement || active === view.contentDOM))
      view.focus()
  }

  function on_visibility_change() {
    if (document.visibilityState === 'hidden')
      remember_focus()
    else
      restore_focus()
  }

  function on_focus_target(event: Event) {
    // A click on a non-focusable area also cancels a deferred focus.
    if (view && ! event.composedPath().includes(view.contentDOM))
      resume_focus = false
  }

  function capture_position(): StoryEditorPosition | null {
    if (! view)
      return null
    return {
      anchor: view.state.selection.main.anchor, head: view.state.selection.main.head,
      focused: resume_focus || document.activeElement === view.contentDOM,
      editor: pending_position?.editor ?? { top: view.scrollDOM.scrollTop, left: view.scrollDOM.scrollLeft },
      preview: pending_position?.preview ?? { top: options.preview_pane.value?.scrollTop ?? 0, left: options.preview_pane.value?.scrollLeft ?? 0 },
      page: pending_position?.page ?? { top: window.scrollY ?? 0, left: window.scrollX ?? 0 },
    }
  }

  function cancel_restore() {
    restore_generation ++
    pending_position = null
    restoring_scroll = false
    restore_observer?.disconnect()
    restore_observer = null
  }

  function measure_position() {
    const active_view = view
    const position = pending_position
    const generation = restore_generation
    if (! active_view || ! position || disposed)
      return
    restoring_scroll = true
    active_view.requestMeasure({
      key: restore_measure_key,
      read: () => ({
        top: Math.min(position.editor.top, Math.max(0, active_view.scrollDOM.scrollHeight - active_view.scrollDOM.clientHeight)),
        left: Math.min(position.editor.left, Math.max(0, active_view.scrollDOM.scrollWidth - active_view.scrollDOM.clientWidth)),
      }),
      write: (scroll) => {
        if (disposed || view !== active_view || generation !== restore_generation)
          return
        active_view.scrollDOM.scrollTop = scroll.top
        active_view.scrollDOM.scrollLeft = scroll.left
        const pane = options.preview_pane.value
        if (pane) {
          // The saved preview pixels can refer to a different card layout.
          // In split view its vertical position follows the restored editor.
          if (! fullscreen.value)
            pane.scrollTop = position.preview.top
          pane.scrollLeft = position.preview.left
        }
        window.scrollTo?.(position.page.left, position.page.top)
        // Scroll events from both assignments must not drive each other.
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => {
            if (generation !== restore_generation)
              return
            restoring_scroll = false
            scroll_sync.refresh()
          })
        }
        else {
          restoring_scroll = false
        }
      },
    })
  }

  function on_page_scrolled() {
    // Router/native scroll restoration can finish after the editor mounts.
    // Keep the saved page offset until the user deliberately takes control.
    if (pending_position && Math.abs(window.scrollY - pending_position.page.top) > 1)
      measure_position()
  }

  function restore_scroll(position: StoryEditorPosition) {
    cancel_restore()
    if (! view || disposed)
      return
    pending_position = position
    // Retry after editor measurement and Teleport. In inline mode the
    // preview can also change the restored page's scroll range.
    // User input immediately takes ownership and disconnects the observer.
    if (typeof ResizeObserver !== 'undefined') {
      restore_observer = new ResizeObserver(measure_position)
      restore_observer.observe(view.contentDOM)
      const body = ! fullscreen.value && options.preview_pane.value?.firstElementChild
      if (body)
        restore_observer.observe(body)
      restore_observer.observe(document.documentElement)
    }
    const generation = restore_generation
    void nextTick(() => {
      if (generation === restore_generation)
        measure_position()
    })
  }

  function restore_position(position: StoryEditorPosition) {
    if (! view)
      return
    const length = view.state.doc.length
    view.dispatch({ selection: { anchor: Math.min(length, position.anchor), head: Math.min(length, position.head) } })
    resume_focus = position.focused
    void nextTick(restore_focus)
    restore_scroll(position)
  }
  const get_lint_config = () => story_lint_config(
    settings.app.content.story,
    sources.stories(),
    sources.story_id(),
    sources.attachments(),
    sources.folders(),
  )
  function get_diagnostics(source: string, archive?: ArchiveDocument) {
    const config = get_lint_config()
    const parsed = archive ?? (link_file_name_byte_length(source) <= config.markdown_max_bytes ? parseArchiveForEditor(source) : undefined)
    const { issues } = parse_story_html(source, config, parsed)
    return issues.filter(issue => ! isArchiveWarningSuppressed(parsed?.suppressions, issue))
  }
  const get_editor_diagnostics = (state: EditorState) => get_diagnostics(state.doc.toString(), readArchive(state))
  const lint_source = create_story_lint(get_editor_diagnostics, (items) => {
    if (! view || disposed)
      return
    issues.value = items
    options.on_lint(items)
  })
  const initial_doc = EditorState.create({ doc: model.value }).doc
  issues.value = diagnostics_to_items(get_diagnostics(initial_doc.toString()), initial_doc)
  const { completion, status: completion_status } = create_story_html_completion({
    ... sources,
    stories: () => sources.stories() ?? [],
    attachments: () => sources.attachments() ?? [],
  })

  watch(options.mode, (mode) => {
    if (mode !== 'edit')
      search.close_search()
  })
  watch(() => options.readonly?.(), (readonly) => {
    if (readonly)
      remember_focus()
    view?.dispatch({ effects: readonly_compartment.reconfigure(readonly_extensions()) })
    if (! readonly)
      void nextTick(restore_focus)
  }, { flush: 'sync' })
  watch(() => options.history_key?.(), () => {
    // A new lease starts a new undo history while the open editor UI stays mounted.
    const empty_history = EditorState.create({ extensions: historyField }).field(historyField)
    view?.dispatch({ effects: history_compartment.reconfigure(historyField.init(() => empty_history)) })
  })

  watch(fullscreen, async (active, _previous, on_cleanup) => {
    let current = true
    on_cleanup(() => current = false)
    const active_view = view
    view?.dispatch({ effects: overscroll_compartment.reconfigure(active ? scrollPastEnd() : []) })
    if (active) {
      await nextTick()
      // The mode can change or the owner can unmount while Teleport settles.
      if (! current || disposed || ! active_view || view !== active_view)
        return
      scroll_sync.attach()
    }
    else {
      scroll_sync.detach()
    }
    view?.requestMeasure()
  })

  onMounted(() => {
    document.addEventListener('visibilitychange', on_visibility_change)
    document.addEventListener('focusin', on_focus_target, true)
    document.addEventListener('pointerdown', on_focus_target, true)
    window.addEventListener('blur', remember_focus)
    window.addEventListener('focus', restore_focus)
    window.addEventListener('scroll', on_page_scrolled, { passive: true })
    for (const type of intent_events)
      window.addEventListener(type, cancel_restore, { capture: true, passive: true })
    view = new EditorView({
      parent: options.host.value!,
      state: EditorState.create({
        doc: model.value,
        extensions: [
          Prec.highest(keymap.of([
            {
              key: 'Mod-f',
              preventDefault: true,
              run: () => {
                search.open_search()
                return true
              },
            },
            {
              key: 'Mod-g',
              preventDefault: true,
              run: () => {
                if (search.open)
                  search.find_next()
                else
                  search.open_search()
                return true
              },
              shift: () => {
                if (search.open)
                  search.find_previous()
                else
                  search.open_search()
                return true
              },
            },
            {
              key: 'Escape',
              run: () => {
                if (! search.open)
                  return false
                search.close_search()
                return true
              },
            },
          ])),
          completion_status,
          storyHtmlEditor({ completion: { ... completion, diagnostics: get_editor_diagnostics }, lint: false }),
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
          keymap.of([
            { key: 'Mod-z', run: undo, preventDefault: true },
            { key: 'Backspace', run: deleteBracketPair },
          ]),
          history_compartment.of([]),
          lint_source,
          lintGutter(),
          search_field,
          theme_compartment.of(theme_extensions(color_mode.value)),
          overscroll_compartment.of(fullscreen.value ? scrollPastEnd() : []),
          readonly_compartment.of(readonly_extensions()),
          // Check the monotonic deadline at each edit, including undo/redo after
          // browser suspension. Authorized server patches use an explicit tag.
          EditorState.transactionFilter.of(transaction => ! transaction.docChanged || transaction.annotation(external_update) || (! options.readonly?.() && options.allow_write?.() !== false) ? transaction : []),
          EditorView.lineWrapping,
          EditorView.domEventHandlers({
            paste: (event, editor_view) => {
              if (editor_view.state.readOnly) {
                event.preventDefault()
                return true
              }
              const files = event.clipboardData?.files ? [... event.clipboardData.files] : []
              if (! files.length)
                return false
              event.preventDefault()
              options.on_files_pasted(files.map(attachment_pick_from_file), editor_view.state.selection.main.from)
              return true
            },
          }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              const next: DocumentVersion = {}
              version.next = { changes: update.changes.desc, version: next }
              version = next
              model.value = update.state.doc.toString()
            }
            search.on_editor_update(update)
          }),
          EditorView.contentAttributes.of({ 'aria-label': '档案 STML 编辑器' }),
        ],
      }),
    })
    editor_ready.value = true
    void nextTick(() => {
      if (disposed)
        return
      if (fullscreen.value)
        scroll_sync.attach()
      view?.requestMeasure()
    })
  })

  onBeforeUnmount(() => {
    disposed = true
    cancel_restore()
    document.removeEventListener('visibilitychange', on_visibility_change)
    document.removeEventListener('focusin', on_focus_target, true)
    document.removeEventListener('pointerdown', on_focus_target, true)
    window.removeEventListener('blur', remember_focus)
    window.removeEventListener('focus', restore_focus)
    window.removeEventListener('scroll', on_page_scrolled)
    for (const type of intent_events)
      window.removeEventListener(type, cancel_restore, true)
    // Detach while both DOM endpoints and the instance are still available.
    scroll_sync.detach()
    view?.destroy()
    view = null
    editor_ready.value = false
  })

  watch(color_mode, (mode) => {
    view?.dispatch({ effects: theme_compartment.reconfigure(theme_extensions(mode)) })
  })
  watch(model, (value) => {
    if (view && value !== view.state.doc.toString()) {
      const position = capture_position()
      const changes = view.state.changes({ from: 0, to: view.state.doc.length, insert: value })
      const selection = view.state.selection.main
      view.dispatch({ changes, selection: { anchor: Math.min(selection.anchor, changes.newLength), head: Math.min(selection.head, changes.newLength) }, annotations: [external_update.of(true), Transaction.addToHistory.of(false)] })
      if (position)
        restore_scroll(position)
    }
  })
  if (sources.referenced_paths) {
    watch(sources.referenced_paths, (paths) => {
      if (view)
        refresh_completion_usage(view, paths)
    }, { flush: 'post' })
  }
  watch([sources.stories, sources.attachments, sources.folders], () => {
    if (view) {
      refresh_story_lint(view)
      refresh_completion_sources(view)
    }
  })
  watch([() => sources.stories_failure?.(), () => sources.attachments_failure?.()], () => {
    if (view)
      refresh_completion_sources(view)
  })

  function jump_to_line(from: number) {
    if (! view)
      return
    view.dispatch({ selection: { anchor: from }, scrollIntoView: true })
    view.focus()
  }

  function insert_at_position(text: string, from: number, to = from, keep_selection = false, mode: 'auto' | 'block' | 'inline' = 'auto') {
    if (! view || options.readonly?.() || options.allow_write?.() === false)
      return
    const doc = view.state.doc
    const char_before = from > 0 ? doc.sliceString(from - 1, from) : ''
    const char_after = to < doc.length ? doc.sliceString(to, to + 1) : ''
    const inline = mode === 'inline' || (mode === 'auto' && (char_before === ' ' || char_before === '\t'))
    const prefix = ! inline && char_before && char_before !== '\n' && (mode === 'block' || from === doc.lineAt(from).to) ? '\n' : ''
    const suffix = ! inline && (to >= doc.length || (char_after && char_after !== '\n')) ? '\n' : ''
    const insert_text = `${prefix}${text}${suffix}`
    const end = from + insert_text.length
    const selection = view.state.selection
    const at_caret = selection.ranges.length === 1 && selection.main.empty && selection.main.head === from
    view.dispatch({ changes: { from, to, insert: insert_text }, selection: ! keep_selection || at_caret ? { anchor: end } : undefined })
    if (! keep_selection)
      view.focus()
    return end
  }

  function track_insertion<T>(position: number, insert: (value: T, position: number) => number | undefined) {
    let captured = version
    return (value: T) => {
      if (! view || disposed || view.state.readOnly)
        return false
      while (captured.next) {
        position = captured.next.changes.mapPos(position, - 1)
        captured = captured.next.version
      }
      const before = version
      const next_position = insert(value, position)
      // The write permit can expire in the transaction filter after the initial
      // guard, so a returned offset alone does not prove the document changed.
      const inserted = next_position !== undefined && version !== before
      if (inserted)
        position = next_position
      captured = version
      return inserted
    }
  }

  function track_upload_insertion(position: number, keep_selection = true) {
    // More files from the same paste follow this link. Text typed at the
    // original caret during upload stays after the link.
    return track_insertion(position, (html: string, at) => {
      if (! html)
        return
      const target = attachment_target(at)
      if (target)
        return insert_at_position(html, target.position, target.position, keep_selection)
    })
  }

  function attachment_target(position: number) {
    if (! view)
      return
    const doc = view.state.doc
    const archive = readArchive(view.state) ?? parseArchive(doc.toString())
    if (archive.frontMatter.status === 'unclosed')
      return
    const at = Math.max(position, archive.frontMatter.bodyFrom)
    return { doc, nodes: archive.nodes, position: attachment_position(archive.nodes, at) }
  }

  function track_attachment_insertion(position: number) {
    return track_insertion(position, (items: readonly string[], at) => {
      const target = attachment_target(at)
      if (! target || ! items.length)
        return
      const { doc } = target
      at = target.position
      const carousel = enclosing_carousel(target.nodes, at)
      if (carousel) {
        const line = doc.lineAt(at)
        const prefix = /^[ \t]*/.exec(line.text)?.[0] ?? ''
        const starts_here = carousel.from > line.from && carousel.from <= line.to
        const ends_here = carousel.to > line.from + prefix.length && carousel.to <= line.to
        if (starts_here || ends_here) {
          // Keep items inside the tags when a delimiter shares their line.
          const insert = at === carousel.to ? at : Math.max(carousel.from, line.from + prefix.length)
          const space_before = insert > carousel.from && /\S/.test(doc.sliceString(insert - 1, insert)) ? ' ' : ''
          const space_after = insert < carousel.to && /\S/.test(doc.sliceString(insert, insert + 1)) ? ' ' : ''
          return insert_at_position(space_before + items.join(' ') + space_after, insert, insert, false, 'inline')
        }
        // A drop within an existing reference inserts before that item rather
        // than breaking its tag or attribute.
        if (at < line.to && line.text.trim())
          at = line.from
        const indent = `${/^[ \t]*/.exec(doc.lineAt(carousel.opener).text)![0]}  `
        return insert_at_position(items.map(item => indent + item).join('\n'), at, at, false, 'block')
      }
      return insert_at_position(content_attachment_markdown_group(items), at, at, false, items.length > 1 ? 'block' : 'auto')
    })
  }

  function apply_reference_changes(snapshot: string, changes: { from: number, to: number, insert: string }[]) {
    if (disposed || model.value !== snapshot || (view && view.state.doc.toString() !== snapshot))
      return false
    if (view) {
      const position = capture_position()
      view.dispatch({ changes, annotations: [Transaction.addToHistory.of(false), external_update.of(true)] })
      if (position)
        restore_scroll(position)
    }
    else {
      model.value = changes.reduceRight((text, change) => text.slice(0, change.from) + change.insert + text.slice(change.to), snapshot)
    }
    return true
  }

  // Publication validates the current snapshot without waiting for debounce.
  function validate(markdown?: string) {
    if (! view && markdown === undefined)
      return [] as LintListItem[]
    const doc = markdown === undefined ? view!.state.doc : EditorState.create({ doc: markdown }).doc
    const archive = view && doc === view.state.doc ? readArchive(view.state) : undefined
    return diagnostics_to_items(get_diagnostics(doc.toString(), archive), doc)
  }

  function format_for_save() {
    if (! view || view.state.doc.toString() !== normalize_story_line_endings(model.value) || options.allow_write?.() === false || validate().some(issue => issue.severity === 'error'))
      return model.value
    const formatted = formatStoryHtmlForSave(view)
    if (formatted?.fixes === 0)
      model.value = formatted.source
    return formatted?.source ?? model.value
  }

  function position_at_coords(coords: { x: number, y: number }) {
    return view ? (view.posAtCoords(coords) ?? view.state.selection.main.from) : null
  }

  return { editor_ready, issues, search, jump_to_line, insert_at_position, track_upload_insertion, track_attachment_insertion, apply_reference_changes, validate, format_for_save, position_at_coords, capture_position, restore_position }
}
