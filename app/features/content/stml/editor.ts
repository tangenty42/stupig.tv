import type { ChangeDesc } from '@codemirror/state'
import type { ContentAttachment, ContentStorySummary, ContentWorkspaceNode } from '@shared/types/content'
import type { ArchiveDocument } from '@stupig/stml'
import type { ReferenceEditorSnapshot } from '@stupig/stml/reference-editor'
import type { ReferenceEditorLookup } from '@stupig/stml/reference-editor-types'
import type { editor_config } from '../editor/editor-config'
import type { AttachmentTarget } from './editor/attachment-drop'
import type { EditorCompletionSources } from './editor/completions'
import type { LintListItem } from './editor/diagnostics'
import type { StmlEditorPosition } from './editor/view-state'
import type { AttachmentUploadPick } from '~/features/content/uploads/picks'
import { closeBrackets, deleteBracketPair } from '@codemirror/autocomplete'
import { deleteCharBackward, deleteCharForward, history, historyField, historyKeymap, invertedEffects, isolateHistory, undoDepth } from '@codemirror/commands'
import { bracketMatching } from '@codemirror/language'
import { lintGutter } from '@codemirror/lint'
import { Compartment, EditorSelection, EditorState, StateEffect, Transaction } from '@codemirror/state'
import { drawSelection, dropCursor, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers, scrollPastEnd } from '@codemirror/view'
import { attachment_mime_type, attachment_name_without_private_suffix, attachment_path_is_private } from '@shared/content/attachment-path'
import { normalize_stml_line_endings } from '@shared/content/source'
import { scanFrontMatter } from '@stupig/stml'
import { formatStmlForSave, readArchive, stmlEditor, stmlSlotChange } from '@stupig/stml/editor'
import { frontMatterKeys } from '@stupig/stml/front-matter'
import { createReferenceEditor, editorPosition, referencePresentation } from '@stupig/stml/reference-editor'
import { attachment_id_url } from '~/features/content/attachments/drag'
import { attachment_pick_from_file } from '~/features/content/uploads/picks'
import { editor_diagnostics } from '../editor/diagnostics'
import { attachment_error, attachment_target, invalid_drop } from './editor/attachment-drop'
import { create_stml_completion, refresh_completion_sources, refresh_completion_usage } from './editor/completions'
import { create_stml_lint, diagnostics_to_items, refresh_stml_lint } from './editor/diagnostics'
import { theme_extensions } from './editor/themes'
import { useStmlEditorScrollSync } from './scroll-sync'
import { search_extensions, useStmlSearch } from './search'

interface StmlEditorOptions {
  model: Ref<string>
  host: Ref<HTMLElement | undefined>
  preview_pane: Ref<HTMLElement | undefined>
  fullscreen: Ref<boolean>
  mode: Ref<'edit' | 'preview'>
  readonly?: () => boolean
  allow_write?: () => boolean
  nodes?: () => ContentWorkspaceNode[]
  config: ReturnType<typeof editor_config>
  extra_issue?: () => LintListItem | undefined
  entry_id: () => string | null
  history_key?: () => number | undefined
  on_references: (snapshot: ReferenceEditorSnapshot) => void
  lookup_references: ReferenceEditorLookup
  warn_attachment?: (message: string) => void
  sources: Omit<EditorCompletionSources, 'stories' | 'attachments'> & {
    stories: () => ContentStorySummary[] | null
    attachments: () => ContentAttachment[] | null
  }
  on_lint: (items: LintListItem[]) => void
  on_files_pasted: (files: AttachmentUploadPick[], position: number) => void
}

// Vue keeps the outgoing page in the DOM until its fade ends. CodeMirror's
// destroy() removes its own DOM immediately, so leave only an inert copy.
function preserve_editor_frame(view: EditorView) {
  const frame = view.dom.cloneNode(true) as HTMLElement
  frame.setAttribute('inert', '')
  frame.setAttribute('aria-hidden', 'true')
  frame.querySelector('.cm-content')?.setAttribute('contenteditable', 'false')
  const { scrollTop, scrollLeft } = view.scrollDOM
  view.dom.replaceWith(frame)
  const scroller = frame.querySelector<HTMLElement>('.cm-scroller')
  if (scroller) {
    scroller.scrollTop = scrollTop
    scroller.scrollLeft = scrollLeft
  }
}

// Mapping a replaced selection forward can select the entire paste on redo.
// Keep its direction for undo. Discard stale offsets on external replacements.
const paste_selection = StateEffect.define<EditorSelection>({
  map: (selection, changes) => changes.empty ? selection : undefined,
})
const paste_history = invertedEffects.of((tr) => {
  const previous = tr.effects.find(effect => effect.is(paste_selection))
  if (previous)
    return [previous]
  return tr.docChanged && tr.isUserEvent('input.paste') && tr.startState.selection.ranges.some(range => ! range.empty)
    ? [paste_selection.of(tr.startState.selection)]
    : []
})

function restore_paste_selection(tr: Transaction) {
  const original = tr.effects.find(effect => effect.is(paste_selection))?.value
  if (! original)
    return tr
  // Include any ID conversion grouped with the original paste.
  const selection = tr.isUserEvent('redo')
    ? EditorSelection.create(original.ranges.map(range => EditorSelection.cursor(tr.changes.mapPos(range.to, 1))), original.mainIndex)
    : original
  return selection.eq(tr.newSelection) ? tr : tr.startState.update(tr, { selection, sequential: true, filter: false })
}

interface DocumentVersion {
  next?: {
    changes: ChangeDesc
    version: DocumentVersion
    checkpoint: { before: number, after: number, replay: boolean } | null
  }
}

/** Owns one CodeMirror instance and every subscription that depends on it. */
export function useStmlEditor(options: StmlEditorOptions) {
  const { model, sources, fullscreen } = options
  const color_mode = useMyColorMode()
  const { config } = options
  const { kind } = config
  const references = createReferenceEditor({ kind, scope: options.entry_id,
    isNavigationFolder: path => sources.system_folders?.().some(node => node.path === path) ?? false,
    lookup: options.lookup_references, report: (snapshot) => {
      options.on_references(snapshot)
      // A paste and its undo can both run before the parent renders. Let
      // defineModel deduplicate writes against the last emit, not a stale prop.
      model.value = snapshot.source
    } })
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
  const readonly_extensions = () => [EditorState.readOnly.of(!! options.readonly?.()), EditorView.editable.of(! options.readonly?.())]
  const search = useStmlSearch(() => view)
  let restoring_scroll = false
  let pending_position: StmlEditorPosition | null = null
  let restore_generation = 0
  let restore_observer: ResizeObserver | null = null
  const summary_line_count = computed(() => model.value.slice(0, scanFrontMatter(model.value).bodyFrom).split('\n').length - 1)
  const scroll_sync = useStmlEditorScrollSync(() => view, options.preview_pane, () => summary_line_count.value, () => restoring_scroll)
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

  function capture_position(): StmlEditorPosition | null {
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

  function restore_scroll(position: StmlEditorPosition) {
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

  function restore_position(position: StmlEditorPosition) {
    if (! view)
      return
    const length = view.state.doc.length
    view.dispatch({ selection: { anchor: Math.min(length, position.anchor), head: Math.min(length, position.head) } })
    resume_focus = position.focused
    void nextTick(restore_focus)
    restore_scroll(position)
  }
  const diagnose = editor_diagnostics[kind]
  function get_diagnostics(source: string, archive?: ArchiveDocument) {
    const live = view && source === view.state.doc.toString() ? view.state : undefined
    const snapshot = live && archive ? references.snapshot(live) : undefined
    const diagnostics = snapshot && snapshot.source !== source
      ? diagnose({ source: snapshot.source, sources, nodes: options.nodes }).map(issue => ({
          ... issue, from: editorPosition(snapshot, issue.from), to: editorPosition(snapshot, issue.to),
        }))
      : diagnose({ source, archive, sources, nodes: options.nodes })
    const extra = live ? options.extra_issue?.() : undefined
    if (extra && extra.from <= source.length && ! diagnostics.some(issue => issue.severity === 'error'))
      return [... diagnostics, { from: extra.from, to: extra.from, code: extra.code, source: extra.source ?? undefined, severity: 'error' as const, message: extra.message }]
    return diagnostics
  }
  const get_editor_diagnostics = (state: EditorState) => get_diagnostics(state.doc.toString(), readArchive(state))
  const lint_source = create_stml_lint(get_editor_diagnostics, (items) => {
    if (! view || disposed)
      return
    issues.value = items
    options.on_lint(items)
  })
  const initial_doc = EditorState.create({ doc: model.value }).doc
  issues.value = diagnostics_to_items(get_diagnostics(initial_doc.toString()), initial_doc)
  const { completion, status: completion_status } = create_stml_completion({
    ... sources,
    search_entries: references.searchEntries,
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
  function reset_history() {
    const empty_history = EditorState.create({ extensions: historyField }).field(historyField)
    view?.dispatch({ effects: history_compartment.reconfigure(historyField.init(() => empty_history)) })
  }
  watch(() => options.history_key?.(), reset_history)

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
      dispatchTransactions(transactions, editor_view) {
        // History commands bypass transaction filters. Check the lease here so
        // a blocked undo/redo also leaves both history stacks untouched.
        if (transactions.some(tr => tr.docChanged && ! tr.annotation(referencePresentation))
          && (options.readonly?.() || options.allow_write?.() === false)) {
          return
        }
        editor_view.update(transactions.length === 1 ? [restore_paste_selection(transactions[0]!)] : transactions)
      },
      state: EditorState.create({
        doc: normalize_stml_line_endings(model.value),
        extensions: [
          search_extensions(search),
          completion_status,
          stmlEditor({ kind, completion: { ... completion, labels: frontMatterKeys[kind].has('labels') ? completion.labels : undefined, diagnostics: get_editor_diagnostics }, lint: false }),
          references.extension,
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightSpecialChars(),
          history(),
          paste_history,
          drawSelection(),
          dropCursor(),
          EditorState.allowMultipleSelections.of(true),
          bracketMatching(),
          closeBrackets(),
          highlightActiveLine(),
          keymap.of([
            ... historyKeymap,
            { key: 'Backspace', run: view => ! view.compositionStarted && (deleteBracketPair(view) || deleteCharBackward(view)) },
            { key: 'Delete', run: view => ! view.compositionStarted && deleteCharForward(view) },
          ]),
          history_compartment.of([]),
          lint_source,
          lintGutter(),
          theme_compartment.of(theme_extensions(color_mode.value)),
          overscroll_compartment.of(fullscreen.value ? scrollPastEnd() : []),
          readonly_compartment.of(readonly_extensions()),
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
              const picks = files.map(attachment_pick_from_file)
              const at = editor_view.state.selection.main.from
              if (accept_upload(at, picks))
                options.on_files_pasted(picks, at)
              return true
            },
          }),
          EditorView.updateListener.of((update) => {
            for (const transaction of update.transactions) {
              if (! transaction.docChanged)
                continue
              const before = undoDepth(transaction.startState)
              const after = undoDepth(transaction.state)
              const replay = transaction.isUserEvent('undo') || transaction.isUserEvent('redo')
              // Unrecorded patches remap the history, and trimming renumbers it.
              const reset = transaction.annotation(Transaction.addToHistory) === false || (! replay && after < before)
              const next: DocumentVersion = {}
              version.next = { changes: transaction.changes.desc, version: next, checkpoint: reset ? null : { before, after, replay } }
              version = next
            }
          }),
          EditorView.contentAttributes.of({ 'aria-label': config.editorLabel }),
        ],
      }),
    })
    references.load(view, model.value)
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
    if (view && options.host.value?.isConnected && ! fullscreen.value && options.mode.value === 'edit'
      && ! window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      preserve_editor_frame(view)
    }
    view?.destroy()
    view = null
    editor_ready.value = false
  })

  watch(color_mode, (mode) => {
    view?.dispatch({ effects: theme_compartment.reconfigure(theme_extensions(mode)) })
  })
  watch(model, (value) => {
    if (view) {
      const position = capture_position()
      const previous = view.state.doc
      if (! references.load(view, value))
        return
      // A different external document has no offsets in common with the old
      // undo stack. Mapping it through a full replacement appends old text at EOF.
      if (view.state.doc !== previous)
        reset_history()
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
  watch([sources.stories, sources.attachments, sources.folders, () => sources.system_folders?.()], () => {
    if (view) {
      refresh_stml_lint(view)
      refresh_completion_sources(view)
      references.refresh()
    }
  })
  watch([() => sources.stories_failure?.(), () => sources.attachments_failure?.()], () => {
    if (view)
      refresh_completion_sources(view)
  })

  watch(() => options.extra_issue?.(), () => {
    if (view)
      refresh_stml_lint(view)
  })

  function jump_to_line(from: number) {
    if (! view || from < 0 || from > view.state.doc.length)
      return
    const doc = view.state.doc
    const focus = () => {
      if (view?.state.doc !== doc)
        return
      view.dispatch({ selection: { anchor: from }, scrollIntoView: true })
      view.focus()
    }
    if (options.mode.value === 'preview' && ! fullscreen.value) {
      options.mode.value = 'edit'
      void nextTick(focus)
    }
    else {
      focus()
    }
  }

  function insert_at_position(insert: string, from: number, to = from, keep_selection = false) {
    if (! view || options.readonly?.() || options.allow_write?.() === false)
      return
    const end = from + insert.length
    const selection = view.state.selection
    const at_caret = selection.ranges.length === 1 && selection.main.empty && selection.main.head === from
    view.dispatch({
      changes: { from, to, insert },
      selection: ! keep_selection || at_caret ? { anchor: end } : undefined,
      // A drop can replace a reference inside a carousel inserted just one gesture earlier.
      annotations: isolateHistory.of('full'),
    })
    if (! keep_selection)
      view.focus()
    return end
  }

  function track_insertion<T>(position: number, insert: (value: T, position: number) => number | undefined) {
    const session = options.history_key?.()
    const positions = new Map<number, number>()
    let captured = version
    return (value: T) => {
      if (! view || disposed || view.state.readOnly || session !== options.history_key?.())
        return false
      while (captured.next) {
        const { changes, checkpoint, version: next } = captured.next
        // A deletion collapses every point inside it. Keep the original offset
        // at group boundaries so undo/redo can put it back inside restored text.
        if (! checkpoint)
          positions.clear()
        else if (checkpoint.before !== checkpoint.after)
          positions.set(checkpoint.before, position)
        const restored = checkpoint?.replay ? positions.get(checkpoint.after) : undefined
        position = restored ?? changes.mapPos(position, - 1)
        captured = next
      }
      const before = version
      const next_position = insert(value, position)
      // The write permit can expire at dispatch after the initial
      // guard, so a returned offset alone does not prove the document changed.
      const inserted = next_position !== undefined && version !== before
      if (inserted) {
        position = next_position
        positions.clear()
      }
      captured = version
      return inserted
    }
  }

  function insert_cards(items: readonly string[], position: number, keep_selection = false) {
    const change = view && stmlSlotChange(view.state, position, position, items, config.carousel)
    if (! change) {
      options.warn_attachment?.(invalid_drop)
      return
    }
    return insert_at_position(change.insert, change.from, change.to, keep_selection)
  }

  function replace_attachment(target: Exclude<AttachmentTarget, { tag: 'slot' }>, url: string, keep_selection = false) {
    if (! url) {
      options.warn_attachment?.('附件已失效，请重新选择')
      return
    }
    const { prefix, suffix, from, to } = target
    return insert_at_position(prefix + url + suffix, from, to, keep_selection)
  }

  function accept_upload(position: number | null, picks: readonly AttachmentUploadPick[]) {
    const target = view && position !== null && attachment_target(view.state, position)
    const pick = picks[0]
    if (! target || ! pick) {
      options.warn_attachment?.(invalid_drop)
      return false
    }
    if (target.tag === 'slot')
      return true
    const mime = attachment_mime_type(attachment_name_without_private_suffix(pick.file_name)) ?? pick.file.type
    const error = attachment_error(target, pick.selection_root ? 0 : picks.length, {
      is_image: mime.startsWith('image/'), is_private: attachment_path_is_private(pick.file_name),
    })
    if (error)
      options.warn_attachment?.(error)
    return ! error
  }

  function track_upload_insertion(position: number, keep_selection = true) {
    let original = view && attachment_target(view.state, position)
    const before = original && original.tag !== 'slot' ? view!.state.sliceDoc(original.from, original.to) : undefined
    const insert = track_insertion(position, ({ html, file }: { html: string, file?: ContentAttachment }, at) => {
      if (! html || ! view)
        return
      original ??= attachment_target(view.state, at)
      if (! original)
        return
      const id = file?.reference_id ?? file?.id
      if (original.tag === 'slot')
        return insert_cards([html], at, keep_selection)
      // Do not overwrite a value the author changed while the file was uploading.
      const target = attachment_target(view.state, at)
      if (! target || target.tag !== original.tag || view.state.sliceDoc(target.from, target.to) !== before || id === undefined)
        return
      const error = attachment_error(target, 1, file)
      if (error) {
        options.warn_attachment?.(error)
        return
      }
      return replace_attachment(target, attachment_id_url(id), keep_selection)
    })
    return (html: string, file?: ContentAttachment) => insert({ html, file })
  }

  // Only a valid slot may proceed to the folder expansion dialog.
  function handle_attachment_drop(position: number, nodes: readonly ContentWorkspaceNode[]) {
    const target = view && attachment_target(view.state, position)
    if (! target) {
      options.warn_attachment?.(invalid_drop)
      return true
    }
    const node = nodes[0]
    if (! node || nodes.some(item => item.system_folder || ! attachment_id_url(item.id))) {
      options.warn_attachment?.('附件已失效，请重新选择')
      return true
    }
    if (target.tag === 'slot')
      return false
    const file = node.kind === 'file' ? node.attachment ?? sources.attachments()?.find(file => file.file_name === node.path) : undefined
    const error = attachment_error(target, nodes.length, file)
    if (error)
      options.warn_attachment?.(error)
    else
      replace_attachment(target, attachment_id_url(node.id))
    return true
  }

  function track_attachment_insertion(position: number) {
    return track_insertion(position, (items: readonly string[], at) => insert_cards(items, at))
  }

  // Publication validates the current snapshot without waiting for debounce.
  function validate(source?: string) {
    if (! view && source === undefined)
      return [] as LintListItem[]
    const doc = source === undefined ? view!.state.doc : EditorState.create({ doc: source }).doc
    const archive = view && doc === view.state.doc ? readArchive(view.state) : undefined
    return diagnostics_to_items(get_diagnostics(doc.toString(), archive), doc)
  }

  function format_for_save() {
    if (! view || options.allow_write?.() === false)
      return model.value
    const current = references.snapshot(view.state)
    if (current.problem || current.source !== normalize_stml_line_endings(model.value) || validate().some(issue => issue.severity === 'error'))
      return model.value
    const formatted = formatStmlForSave(view)
    const source = references.snapshot(view.state).source
    if (formatted?.fixes === 0)
      model.value = source
    return source
  }

  function position_at_coords(coords: { x: number, y: number }) {
    return view?.posAtCoords(coords) ?? null
  }

  return { editor_ready, issues, search, jump_to_line, insert_at_position, accept_upload, track_upload_insertion, handle_attachment_drop, track_attachment_insertion, validate, format_for_save, position_at_coords, capture_position, restore_position }
}
