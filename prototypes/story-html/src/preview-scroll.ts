import type { EditorView } from '@codemirror/view'

interface ScrollAnchor {
  source: number
  preview: number
}

interface StickyHeading {
  start: number
  end: number
  height: number
  dock: number
}

type Pane = keyof ScrollAnchor

function interpolate(anchors: readonly ScrollAnchor[], from: Pane, to: Pane, value: number) {
  let low = 0
  let high = anchors.length - 1
  if (value <= anchors[low]![from])
    return anchors[low]![to]
  if (value >= anchors[high]![from])
    return anchors[high]![to]
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2)
    if (anchors[middle]![from] <= value)
      low = middle
    else
      high = middle
  }
  const before = anchors[low]!
  const after = anchors[high]!
  return before[to] + (after[to] - before[to]) * (value - before[from]) / (after[from] - before[from])
}

function previewContentY(scrollTop: number, headings: readonly StickyHeading[], viewportHeight: number) {
  let covered = 0
  for (const { start, end, height, dock } of headings) {
    const pinned = Math.min(Math.max(start, scrollTop + dock), Math.max(start, end - height))
    const distance = pinned - scrollTop - dock
    // Ease out when a section ends so scrollTop + coverage stays monotone.
    const edge = dock + height + (distance > 0 ? - distance : distance / 2)
    covered = Math.max(covered, edge)
  }
  return scrollTop + Math.min(covered, scrollTop, viewportHeight)
}

function findPreviewScroll(contentY: (scrollTop: number) => number, target: number, max: number) {
  if (target <= 0)
    return 0
  if (target >= contentY(max))
    return max
  let low = 0
  let high = max
  while (high - low > 1) {
    const middle = (low + high) / 2
    if (contentY(middle) > target)
      high = middle
    else
      low = middle
  }
  return (low + high) / 2
}

export function attachArchiveStickyHeadings(pane: HTMLElement): () => void {
  const win = pane.ownerDocument.defaultView!
  const property = '--html-heading-top'
  let observed = new Set<HTMLElement>()
  const resize = new win.ResizeObserver(layout)
  const changes = new win.MutationObserver(layout)

  function layout() {
    const headings = new Set(pane.querySelectorAll<HTMLElement>('.html-heading-section > .html-section-heading'))
    const measured = Array.from(headings, heading => ({ heading, height: heading.getBoundingClientRect().height }))
    const sectionBottoms = new Map<HTMLElement | null, number>()

    for (const { heading, height } of measured) {
      const section = heading.parentElement!
      const top = sectionBottoms.get(section.parentElement) ?? 0
      const dock = `${top}px`
      if (heading.style.getPropertyValue(property) !== dock)
        heading.style.setProperty(property, dock)
      sectionBottoms.set(section, top + height)
      if (! observed.has(heading))
        resize.observe(heading, { box: 'border-box' })
    }

    for (const heading of observed) {
      if (! headings.has(heading))
        resize.unobserve(heading)
    }
    observed = headings
  }

  layout()
  changes.observe(pane, { childList: true, subtree: true })
  return () => {
    changes.disconnect()
    resize.disconnect()
    for (const heading of observed)
      heading.style.removeProperty(property)
    observed.clear()
  }
}

export function attachArchiveScrollSync(view: EditorView, pane: HTMLElement): () => void {
  const scroller = view.scrollDOM
  const win = pane.ownerDocument.defaultView!
  const elements = { source: scroller, preview: pane }
  const expected: Record<Pane, number | undefined> = { source: undefined, preview: undefined }
  const observed = { source: scroller.scrollTop, preview: pane.scrollTop }
  let driving: { pane: Pane, until: number } | undefined
  let pending: Pane | undefined
  let frame = 0

  function measure() {
    const body = pane.querySelector<HTMLElement>('.html-document')
    const editorMax = scroller.scrollHeight - scroller.clientHeight
    const previewMax = pane.scrollHeight - pane.clientHeight
    if (! body || editorMax <= 1 || previewMax <= 1)
      return
    const sourceAnchors = body.querySelectorAll<HTMLElement>('[data-html-anchor][data-from]')
    if (! sourceAnchors.length)
      return

    const anchors: ScrollAnchor[] = [{ source: 0, preview: 0 }]
    const headings: StickyHeading[] = []
    const paneOrigin = pane.getBoundingClientRect().top + pane.clientTop - pane.scrollTop
    const editorOrigin = view.documentTop - scroller.getBoundingClientRect().top - scroller.clientTop + scroller.scrollTop
    const stickyElements = Array.from(body.querySelectorAll<HTMLElement>('.html-section-heading'), (element) => {
      const style = win.getComputedStyle(element)
      return { element, dock: style.position === 'sticky' ? Number.parseFloat(style.top) : Number.NaN }
    })

    body.classList.add('html-measuring')
    try {
      for (const { element, dock } of stickyElements) {
        if (! Number.isFinite(dock) || ! element.parentElement)
          continue
        const rect = element.getBoundingClientRect()
        headings.push({ start: rect.top - paneOrigin, end: element.parentElement.getBoundingClientRect().bottom - paneOrigin, height: rect.height, dock })
      }
      const contentY = (scrollTop: number) => previewContentY(scrollTop, headings, pane.clientHeight)
      const previewEnd = contentY(previewMax)
      const doc = view.state.doc
      for (const element of sourceAnchors) {
        const offset = Number(element.dataset.from)
        if (! Number.isInteger(offset) || offset < 0 || offset > doc.length || ! element.getClientRects().length)
          continue
        const line = doc.lineAt(offset)
        const block = view.lineBlockAt(line.from)
        const source = editorOrigin + block.top + (line.length ? block.height * (offset - line.from) / line.length : 0)
        const preview = element.getBoundingClientRect().top - paneOrigin
        const previous = anchors.at(- 1)!
        // Permit interpolation in both directions when several nodes share a line/visual top.
        if (source > previous.source && source < editorMax && preview > previous.preview && preview < previewEnd)
          anchors.push({ source, preview })
      }
      anchors.push({ source: editorMax, preview: previewEnd })
      return { anchors, contentY, previewMax }
    }
    finally {
      body.classList.remove('html-measuring')
    }
  }

  function synchronize() {
    frame = 0
    const driver = pending
    pending = undefined
    if (! driver)
      return
    const layout = measure()
    if (! layout)
      return
    const { anchors, contentY, previewMax } = layout
    const target = driver === 'source' ? 'preview' : 'source'
    const next = driver === 'source'
      ? findPreviewScroll(contentY, interpolate(anchors, 'source', 'preview', scroller.scrollTop), previewMax)
      : interpolate(anchors, 'preview', 'source', contentY(pane.scrollTop))
    const element = elements[target]
    const before = element.scrollTop
    if (Math.abs(next - before) >= 1) {
      element.scrollTop = next
      if (element.scrollTop !== before)
        expected[target] = element.scrollTop
    }
  }

  function scrolled(side: Pane) {
    const top = elements[side].scrollTop
    if (observed[side] === top)
      return
    observed[side] = top
    const echo = expected[side]
    expected[side] = undefined
    if (echo !== undefined && Math.abs(top - echo) < 2)
      return
    if (driving && driving.pane !== side && driving.until > win.performance.now())
      return
    pending = side
    frame ||= win.requestAnimationFrame(synchronize)
  }

  const disposers: (() => void)[] = []
  for (const side of ['source', 'preview'] as const) {
    const element = elements[side]
    const onScroll = () => scrolled(side)
    const onIntent = () => {
      expected[side] = undefined
      driving = { pane: side, until: win.performance.now() + 400 }
    }
    const intentEvents = ['wheel', 'touchstart', 'pointerdown', 'keydown']
    element.addEventListener('scroll', onScroll, { passive: true })
    for (const event of intentEvents)
      element.addEventListener(event, onIntent, { passive: true })
    disposers.push(() => {
      element.removeEventListener('scroll', onScroll)
      for (const event of intentEvents)
        element.removeEventListener(event, onIntent)
    })
  }

  return () => {
    win.cancelAnimationFrame(frame)
    for (const dispose of disposers)
      dispose()
  }
}
