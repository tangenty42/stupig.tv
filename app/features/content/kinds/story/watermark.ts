// Each waterfall column ends at its own last card, before the calendar.
function column_line(column: HTMLElement, height: number) {
  const bounds = column.getBoundingClientRect()
  const y = window.scrollY
  const max_scroll = document.documentElement.scrollHeight - height
  // Wait for a low first row to reach mid-screen only if there's room to finish.
  const start = Math.max(0, Math.min(bounds.top + y - height / 2, max_scroll - bounds.height))
  const travel = Math.min(bounds.height, max_scroll - start)
  if (travel <= 0 || y <= start)
    return bounds.top
  if (y >= start + travel)
    return bounds.bottom
  const offset = y - start
  if (travel === bounds.height)
    return bounds.top + offset

  // On a tall screen, shorten only the last card's travel if it can still
  // reach the normal entry line. Otherwise fit the column to the available scroll.
  const last = column.lastElementChild!.getBoundingClientRect()
  const last_start = last.top - bounds.top
  if (travel <= last_start)
    return bounds.top + offset * (bounds.height / travel)
  if (offset <= last_start)
    return bounds.top + offset
  return last.top + (offset - last_start) * (last.height / (travel - last_start))
}

// Sticky insets are relative to the nearest scrollport, including horizontal
// carousels and the editor preview. Ordinary article cards use the viewport.
function scroll_parent(element: HTMLElement) {
  for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
    const overflow = getComputedStyle(parent).overflowY
    if (overflow !== 'visible' && overflow !== 'clip')
      return parent
  }
  return null
}

interface CardPosition {
  column: HTMLElement | null
  scroller: HTMLElement | null
}

const useCardWatermarks = createSharedComposable(() => {
  const layers = shallowReactive(new Map<HTMLElement, CardPosition>())
  const active = new Set<HTMLElement>()
  const { height } = useWindowSize({ includeScrollbar: false })
  const columns = computed(() => [... new Set(Array.from(layers.values(), item => item.column))].filter(column => column !== null))

  function position() {
    if (! active.size)
      return
    // Read geometry for the entire frame before changing any sticky insets.
    const lines = new Map(columns.value.map(column => [column, column_line(column, height.value)]))
    const offsets = Array.from(active, (element) => {
      const { column, scroller } = layers.get(element)!
      const line = column ? lines.get(column)! : Math.min(height.value / 2, 384)
      const container = element.parentElement!
      const card = container.getBoundingClientRect()
      const mark = element.firstElementChild!.getBoundingClientRect()
      if (! column) {
        const origin = scroller ? scroller.getBoundingClientRect().top + scroller.clientTop : 0
        return { element, top: line - origin - mark.height / 2, visible: line >= card.top && line <= card.bottom }
      }

      // Hand off at the next card's top, including the gutter in this card's
      // travel. Both cards switch in the same frame, even on reverse scroll.
      const next = container.nextElementSibling?.getBoundingClientRect()
      const end = next?.top ?? card.bottom
      const visible = line >= card.top && (next ? line < end : line <= end)
      const progress = Math.max(0, Math.min(1, (line - card.top) / (end - card.top)))
      const layer = element.getBoundingClientRect()
      const top = layer.top + progress * (layer.height - mark.height)
      return { element, top, visible }
    })
    for (const { element, top, visible } of offsets) {
      element.toggleAttribute('data-visible', visible)
      element.style.setProperty('--rating-top', `${top}px`)
    }
  }

  useIntersectionObserver(() => [... layers.keys()], (entries) => {
    for (const entry of entries) {
      const element = entry.target as HTMLElement
      if (entry.isIntersecting && layers.has(element)) {
        active.add(element)
      }
      else {
        active.delete(element)
        element.removeAttribute('data-visible')
      }
    }
    position()
  })

  // Capture scroll events from the editor's preview pane too.
  useEventListener(window, 'scroll', position, { capture: true, passive: true })
  watch(height, position, { flush: 'post' })
  useResizeObserver(() => [document.body, ... columns.value, ... layers.keys()], position)
  useMutationObserver(columns, position, { childList: true, subtree: true })

  return (element: HTMLElement) => {
    const column = element.closest<HTMLElement>('[data-story-list] > div')
    layers.set(element, { column, scroller: column ? null : scroll_parent(element) })
    return () => {
      layers.delete(element)
      active.delete(element)
    }
  }
})

export function useStoryWatermark(layer: Readonly<Ref<HTMLElement | null>>, detail: boolean) {
  if (import.meta.server)
    return

  if (detail) {
    const { y } = useWindowScroll()
    const visible = computed(() => y.value < 112)
    watchPostEffect(() => layer.value?.toggleAttribute('data-visible', visible.value))
    return visible
  }

  const observe = useCardWatermarks()
  watchPostEffect((cleanup) => {
    if (layer.value)
      cleanup(observe(layer.value))
  })
}
