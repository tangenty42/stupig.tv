import type { EditorView } from '@codemirror/view'
import type { FlowScrollAnchor } from './preview/flow-scroll-anchors'
import { measure_flow_scroll_anchors, monotonic_scroll_anchors } from './preview/flow-scroll-anchors'
import { story_heading_selector } from './preview/sticky-headings'

// VSCode-style scroll sync between the CodeMirror editor and the markdown
// preview pane: rendered flow boundaries supply body-line anchors, and
// both directions interpolate between the anchors bracketing the scroll
// position instead of mapping raw scroll ratios. Preview anchors are measured
// in flow coordinates, while the editor's top line aligns with the first
// unobscured preview position below its pinned heading stack. Scroll-loop
// feedback is prevented by echo detection and the driver-intent lock below.
// attach/detach are driven by the editor's fullscreen watcher;
// `get_line_offset` supplies the front matter line count of the current
// document.
export function useMarkdownEditorScrollSync(
  get_view: () => EditorView | null,
  preview_pane: Ref<HTMLElement | undefined>,
  get_line_offset: () => number,
  suspended: () => boolean = () => false,
) {
  function collect_scroll_anchors(): FlowScrollAnchor[] {
    const pane = preview_pane.value
    if (! pane) {
      return []
    }
    const line_offset = get_line_offset()
    const pane_top = pane.getBoundingClientRect().top
    const scroll_top = pane.scrollTop
    const origin = pane_top - scroll_top
    let samples: FlowScrollAnchor[] = []
    // A pinned sticky heading reports its pinned position, which tracks the
    // scroll offset itself and corrupts the anchor order — suspend stickiness
    // while measuring. The synchronous block never paints the static state.
    const body = pane.querySelector<HTMLElement>('.story-body')
    body?.classList.add('measuring')
    try {
      if (body?.hasAttribute('data-flow-scroll')) {
        samples = measure_flow_scroll_anchors(body, origin)
        // The last box can be text or an earlier, taller member of an inline row.
        const bottom = samples.reduce((y, sample) => Math.max(y, sample.y), - Infinity)
        if (Number.isFinite(bottom))
          sync_overscroll_padding(pane, body, origin + bottom)
        else
          body.style.paddingBottom = ''
      }
      else {
        if (body) {
          let last = body.lastElementChild
          while (last?.classList.contains('story-section')) {
            let child = last.lastElementChild
            while (child?.hasAttribute('data-story-heading-spacer'))
              child = child.previousElementSibling
            if (! child)
              break
            last = child
          }
          if (last)
            sync_overscroll_padding(pane, body, last.getBoundingClientRect().bottom)
        }
        const legacy_origin = pane.getBoundingClientRect().top - pane.scrollTop
        for (const element of pane.querySelectorAll<HTMLElement>('[data-line]')) {
          const line = Number(element.dataset.line)
          if (Number.isFinite(line))
            samples.push({ line, y: element.getBoundingClientRect().top - legacy_origin, edge: 'start' })
        }
      }
    }
    finally {
      body?.classList.remove('measuring')
    }
    if (! samples.length)
      return []
    // Synthetic document-end anchor: the last real anchor usually sits above
    // both panes' max scroll positions (editor scrollPastEnd, preview
    // overscroll), so the tail would clamp and stick. Pairing the two max
    // positions lets the tail interpolate smoothly to the bottom.
    const view = get_view()
    let end: FlowScrollAnchor | undefined
    if (view) {
      const scroller = view.scrollDOM
      const editor_max = scroller.scrollHeight - scroller.clientHeight
      const preview_max = pane.scrollHeight - pane.clientHeight
      if (editor_max > 1 && preview_max > 1) {
        const height = scroller.getBoundingClientRect().top - view.documentTop + editor_max - scroller.scrollTop
        const block = view.lineBlockAtHeight(height)
        const end_line = view.state.doc.lineAt(block.from).number - 1
          + (block.height > 0 ? Math.min(Math.max((height - block.top) / block.height, 0), 1) : 0)
        if (end_line > 0)
          end = { line: end_line, y: preview_max, edge: 'end' }
      }
    }
    return monotonic_scroll_anchors(samples.map(sample => ({ ... sample, line: sample.line + line_offset })), end)
  }

  /** Map one anchor axis to the other, interpolating between bracketing anchors. */
  function interpolate_anchors(anchors: FlowScrollAnchor[], key: 'line' | 'y', value: number) {
    const other = key === 'line' ? 'y' : 'line'
    const first = anchors[0]!
    const last = anchors[anchors.length - 1]!
    if (value <= first[key]) {
      return first[other]
    }
    if (value >= last[key]) {
      return last[other]
    }
    for (let i = 1; i < anchors.length; i ++) {
      const next = anchors[i]!
      if (next[key] >= value) {
        const prev = anchors[i - 1]!
        const span = next[key] - prev[key]
        if (span <= 0) {
          return prev[other]
        }
        return prev[other] + ((value - prev[key]) / span) * (next[other] - prev[other])
      }
    }
    return last[other]
  }

  // VSCode-style overscroll: the editor's scrollPastEnd() pads its content by
  // editorHeight - lineHeight (measured live) so the last line can scroll to
  // the pane top. Mirror it here with an inline padding, refreshed on
  // attach/resize and on every anchor collection (content edits change the
  // trailing block). The padding is a full viewport regardless of the
  // trailing block's height: a tall trailing block (e.g. a carousel) still
  // gets its whole height mapped into the scroll range — zero padding would
  // compress the editor's last (possibly giant, wrapped) line into a few
  // preview pixels and feel stuck. The space below the trailing block (its
  // bottom margin, section margins) is measured rather than guessed.
  function sync_overscroll_padding(pane: HTMLElement, body: HTMLElement, last_bottom: number) {
    const body_style = getComputedStyle(body)
    const content_end = body.getBoundingClientRect().bottom
      - (Number.parseFloat(body_style.paddingBottom) || 0)
      - (Number.parseFloat(body_style.borderBottomWidth) || 0)
    const pane_padding = Number.parseFloat(getComputedStyle(pane).paddingBottom) || 0
    const padding = `${Math.max(0, pane.clientHeight - pane_padding - (content_end - last_bottom))}px`
    if (body.style.paddingBottom !== padding) {
      body.style.paddingBottom = padding
    }
  }

  /** Fractional 0-based line at the top of the editor viewport. */
  function editor_top_line() {
    const view = get_view()
    if (! view) {
      return null
    }
    // Document-space math only: posAtCoords/coordsAtPos mix in CodeMirror's
    // cached scroll position, which lags behind programmatic scrollTop writes
    // (CM re-measures on rAF) and breaks the mapping while syncing.
    const doc_height = view.scrollDOM.getBoundingClientRect().top - view.documentTop
    const block = view.lineBlockAtHeight(doc_height)
    const line = view.state.doc.lineAt(block.from).number - 1
    const ratio = block.height > 0
      ? Math.min(Math.max((doc_height - block.top) / block.height, 0), 1)
      : 0
    return line + ratio
  }

  /** Alignment offset, transitioning continuously as headings approach their dock. */
  function pinned_heading_offset(pane: HTMLElement) {
    const pane_top = pane.getBoundingClientRect().top + pane.clientTop
    let bottom = pane_top
    for (const heading of pane.querySelectorAll<HTMLElement>(story_heading_selector)) {
      const rect = heading.getBoundingClientRect()
      const dock = Number.parseFloat(getComputedStyle(heading).top)
      if (! Number.isFinite(dock))
        continue
      const distance = rect.top - pane_top - dock
      // Ramp into and out of the dock. Following the exiting bottom edge at
      // full speed would make scrollTop + offset flat, so its inverse would
      // jump over an entire heading when the editor drives the preview.
      const edge = distance > 0
        ? pane_top + Math.max(0, dock + rect.height - distance)
        : pane_top + Math.max(0, dock + rect.height + distance / 2)
      bottom = Math.max(bottom, edge)
    }
    // Both panes must reach their true top together, including front matter.
    return Math.min(pane.scrollTop, pane.clientHeight, bottom - pane_top)
  }

  /** Convert a document-space content-y to the preview scroll position. */
  function scroll_pane_to_content_y(pane: HTMLElement, y: number) {
    if (Math.abs(pane.scrollTop + pinned_heading_offset(pane) - y) < 1)
      return
    // scrollTop + offset is monotonic, including while a heading enters or
    // exits. Search within one viewport instead of oscillating across a dock.
    let low = Math.max(0, y - pane.clientHeight)
    let high = Math.min(Math.max(0, pane.scrollHeight - pane.clientHeight), Math.max(0, y))
    low = Math.min(low, high)
    while (high - low > 1) {
      pane.scrollTop = (low + high) / 2
      if (pane.scrollTop + pinned_heading_offset(pane) < y)
        low = pane.scrollTop
      else
        high = pane.scrollTop
    }
    pane.scrollTop = (low + high) / 2
  }

  /** Scroll the editor so the fractional 0-based line sits at the viewport top. */
  function scroll_editor_to_line(fractional_line: number) {
    const view = get_view()
    if (! view) {
      return
    }
    if (fractional_line <= 0) {
      view.scrollDOM.scrollTop = 0
      return
    }
    const doc = view.state.doc
    const line_index = Math.min(Math.max(Math.floor(fractional_line), 0), doc.lines - 1)
    const block = view.lineBlockAt(doc.line(line_index + 1).from)
    const scroller = view.scrollDOM
    const target = scroller.scrollTop
      + (view.documentTop + block.top - scroller.getBoundingClientRect().top)
      + (fractional_line - line_index) * block.height
    // Skip sub-pixel writes: each write fires an echo event, so rewriting the
    // same position every frame is pure churn.
    if (Math.abs(scroller.scrollTop - target) < 1) {
      return
    }
    scroller.scrollTop = target
  }

  // Echo detection breaks the scroll-event feedback loop without rAF timing
  // races: a scroll event landing (within rounding) on the target we just set
  // programmatically is our own echo, not user input.
  let expected_editor_scroll: number | null = null
  let expected_preview_scroll: number | null = null
  let last_alignment: { line: number, y: number } | undefined

  // User-intent lock: input activity on a pane marks it as the
  // driver for a short window; while one pane holds intent, scroll events
  // from the OTHER pane are ignored. Wheel/touch only ever come from the
  // user, so this cleanly filters CodeMirror's scroll self-corrections (line
  // heights resolve as newly revealed lines are measured) without the
  // alternation desync of a scroll-event-based lock: grabbing the other pane
  // flips the driver instantly.
  let driver: 'editor' | 'preview' | null = null
  let driver_until = 0
  const DRIVER_WINDOW_MS = 400

  function note_intent(pane: 'editor' | 'preview') {
    driver = pane
    driver_until = performance.now() + DRIVER_WINDOW_MS
  }

  function has_contrary_intent(pane: 'editor' | 'preview') {
    return driver !== null && driver !== pane && performance.now() < driver_until
  }

  function align_preview(pane: HTMLElement, anchors = collect_scroll_anchors()) {
    const line = editor_top_line()
    if (line === null || ! anchors.length)
      return
    const y = interpolate_anchors(anchors, 'line', line)
    last_alignment = { line, y }
    const before = pane.scrollTop
    scroll_pane_to_content_y(pane, y)
    // A clamped assignment does not emit a scroll event. Retain any echo
    // from an earlier write that has not been delivered yet.
    if (pane.scrollTop !== before)
      expected_preview_scroll = pane.scrollTop
  }

  function on_editor_scrolled() {
    if (suspended())
      return
    const view = get_view()
    if (! view || ! preview_pane.value) {
      return
    }
    if (expected_editor_scroll !== null) {
      const echo = Math.abs(view.scrollDOM.scrollTop - expected_editor_scroll) < 2
      expected_editor_scroll = null
      if (echo) {
        return
      }
    }
    if (has_contrary_intent('editor')) {
      return
    }
    align_preview(preview_pane.value)
  }

  function on_preview_scrolled() {
    if (suspended())
      return
    const view = get_view()
    if (! view || ! preview_pane.value) {
      return
    }
    if (expected_preview_scroll !== null) {
      const echo = Math.abs(preview_pane.value.scrollTop - expected_preview_scroll) < 2
      expected_preview_scroll = null
      if (echo) {
        return
      }
    }
    if (has_contrary_intent('preview')) {
      return
    }
    const anchors = collect_scroll_anchors()
    if (! anchors.length) {
      return
    }
    const pane = preview_pane.value
    // The browser can emit a scroll when it adjusts or clamps the preview
    // during reflow, before an observer gets to refresh the alignment.
    if (last_alignment && (driver !== 'preview' || performance.now() >= driver_until)
      && Math.abs(interpolate_anchors(anchors, 'line', last_alignment.line) - last_alignment.y) >= 1) {
      align_preview(pane, anchors)
      return
    }
    const visible_y = pane.scrollTop + pinned_heading_offset(pane)
    const line = interpolate_anchors(anchors, 'y', visible_y)
    last_alignment = { line, y: interpolate_anchors(anchors, 'line', line) }
    const before = view.scrollDOM.scrollTop
    scroll_editor_to_line(line)
    if (view.scrollDOM.scrollTop !== before)
      expected_editor_scroll = view.scrollDOM.scrollTop
  }

  const INTENT_EVENTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const
  const on_editor_intent = () => note_intent('editor')
  const on_preview_intent = () => note_intent('preview')
  let attached_scroller: HTMLElement | undefined
  let attached_pane: HTMLElement | undefined
  let observed_body: HTMLElement | null = null
  let resize_observer: ResizeObserver | undefined
  let mutation_observer: MutationObserver | undefined
  let refresh_frame: number | undefined

  // Opening the split or changing its layout can move any preview anchor
  // without a scroll event. Keep the editor's source position in that case.
  function refresh() {
    if (! attached_pane || refresh_frame !== undefined || typeof requestAnimationFrame === 'undefined')
      return
    refresh_frame = requestAnimationFrame(() => {
      refresh_frame = undefined
      if (! suspended() && attached_pane?.clientHeight && attached_scroller?.clientHeight)
        align_preview(attached_pane)
    })
  }

  function observe_preview_body() {
    const body = attached_pane?.querySelector<HTMLElement>('.story-body') ?? null
    if (observed_body === body)
      return
    if (observed_body) {
      resize_observer?.unobserve(observed_body)
      observed_body.style.paddingBottom = ''
    }
    observed_body = body
    if (body)
      resize_observer?.observe(body)
  }

  function attach() {
    const scroller = get_view()?.scrollDOM
    const pane = preview_pane.value
    if (! scroller || ! pane || (attached_scroller === scroller && attached_pane === pane))
      return
    if (attached_pane)
      detach()
    attached_scroller = scroller
    attached_pane = pane
    scroller.addEventListener('scroll', on_editor_scrolled, { passive: true })
    pane.addEventListener('scroll', on_preview_scrolled, { passive: true })
    // A details toggle can change inner anchors without resizing the pane or body.
    pane.addEventListener('toggle', refresh, true)
    for (const type of INTENT_EVENTS) {
      scroller.addEventListener(type, on_editor_intent, { passive: true })
      pane.addEventListener(type, on_preview_intent, { passive: true })
    }
    window.addEventListener('resize', refresh)
    if (typeof ResizeObserver !== 'undefined') {
      resize_observer = new ResizeObserver(refresh)
      resize_observer.observe(pane)
      resize_observer.observe(scroller)
    }
    observe_preview_body()
    if (typeof MutationObserver !== 'undefined') {
      // Vue can replace the body, or move source markers without resizing it.
      mutation_observer = new MutationObserver(() => {
        observe_preview_body()
        refresh()
      })
      mutation_observer.observe(pane, { childList: true, characterData: true, subtree: true })
    }
    refresh()
  }

  function detach() {
    if (! attached_pane)
      return
    expected_editor_scroll = null
    expected_preview_scroll = null
    last_alignment = undefined
    driver = null
    window.removeEventListener('resize', refresh)
    attached_scroller?.removeEventListener('scroll', on_editor_scrolled)
    attached_pane.removeEventListener('scroll', on_preview_scrolled)
    attached_pane.removeEventListener('toggle', refresh, true)
    for (const type of INTENT_EVENTS) {
      attached_scroller?.removeEventListener(type, on_editor_intent)
      attached_pane.removeEventListener(type, on_preview_intent)
    }
    resize_observer?.disconnect()
    mutation_observer?.disconnect()
    resize_observer = mutation_observer = undefined
    if (refresh_frame !== undefined) {
      cancelAnimationFrame(refresh_frame)
      refresh_frame = undefined
    }
    if (observed_body)
      observed_body.style.paddingBottom = ''
    observed_body = null
    attached_scroller = attached_pane = undefined
  }

  return { attach, detach, refresh }
}
