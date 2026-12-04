const headingSelector = '.md-heading-section > .md-section-heading'
const dockProperty = '--md-heading-top'

export function attachMarkdownStickyHeadings(pane: HTMLElement): () => void {
  let observed = new Set<HTMLElement>()
  const resize = new ResizeObserver(layout)
  const changes = new MutationObserver(layout)

  function layout() {
    const headings = new Set(pane.querySelectorAll<HTMLElement>(headingSelector))
    const measured = Array.from(headings, heading => ({ heading, height: heading.getBoundingClientRect().height }))
    const sectionBottoms = new Map<HTMLElement | null, number>()

    for (const { heading, height } of measured) {
      // DOM order puts each containing section's heading before its descendants.
      const section = heading.parentElement!
      const top = sectionBottoms.get(section.parentElement) ?? 0
      const dock = `${top}px`
      if (heading.style.getPropertyValue(dockProperty) !== dock)
        heading.style.setProperty(dockProperty, dock)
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
      heading.style.removeProperty(dockProperty)
    observed.clear()
  }
}
