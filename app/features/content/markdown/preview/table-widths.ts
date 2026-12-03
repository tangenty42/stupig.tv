const grid_fade_size = 8

interface HeaderLineBlend {
  start: number
  end: number
  segments: Set<string>
}

function grid_strokes() {
  return { horizontal: new Set<string>(), vertical: new Set<string>() }
}

function vertical_stroke(x: number, top: number, bottom: number) {
  return `M${x} ${top}V${bottom}`
}

function line_mask(table: DOMRect, grid: DOMRect, strokes: ReturnType<typeof grid_strokes>, blend?: HeaderLineBlend) {
  const { width, height } = table
  const axes = [
    { name: 'x', segments: strokes.horizontal, length: grid.width, x1: grid.left, y1: 0, x2: grid.right, y2: 0 },
    { name: 'y', segments: strokes.vertical, length: grid.height, x1: 0, y1: grid.top, x2: 0, y2: grid.bottom },
  ]
  const paths = axes.map(({ name, segments, length, x1, y1, x2, y2 }) => {
    const crossing = name === 'y' && blend?.segments.size ? blend : undefined
    if ((! segments.size && ! crossing) || length <= 0)
      return ''
    const fade = Math.min(grid_fade_size / length, 0.5)
    const blend_gradient = crossing
      ? `<linearGradient id="header-blend" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${crossing.start}" y2="${crossing.end}">
        <stop stop-color="white"/>
        <stop offset="1" stop-color="white" stop-opacity="0"/>
      </linearGradient>`
      : ''
    const blend_path = crossing
      ? `<path d="${[... crossing.segments].join('')}" stroke="url(#header-blend)"/>`
      : ''
    return `<defs>
      <linearGradient id="fade-${name}" gradientUnits="userSpaceOnUse" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}">
        <stop stop-color="white" stop-opacity="0"/>
        <stop offset="${fade}" stop-color="white"/>
        <stop offset="${1 - fade}" stop-color="white"/>
        <stop offset="1" stop-color="white" stop-opacity="0"/>
      </linearGradient>
      <mask id="mask-${name}" maskUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="${height}">
        <rect width="${width}" height="${height}" fill="url(#fade-${name})"/>
      </mask>
      ${blend_gradient}
    </defs>
    <g fill="none" shape-rendering="crispEdges" mask="url(#mask-${name})">
      <path d="${[... segments].join('')}" stroke="white"/>
      ${blend_path}
    </g>`
  })
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${paths.join('')}</svg>`
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
}

function paint_grid(table: HTMLTableElement) {
  const bounds = table.getBoundingClientRect()
  const rows = [... table.rows]
  if (! rows.length || bounds.width <= 0 || bounds.height <= 0)
    return
  const first = rows[0]!.getBoundingClientRect()
  const last = rows[rows.length - 1]!.getBoundingClientRect()
  // Row geometry excludes a caption on either side of the grid.
  const grid = new DOMRect(first.left - bounds.left, first.top - bounds.top, first.width, last.bottom - first.top)
  const body = grid_strokes()
  const head = grid_strokes()
  const header_line_tops = new Map<number, number>()
  const body_line_bottoms = new Map<number, number>()
  const on_edge = (a: number, b: number) => Math.abs(a - b) < 0.5
  const header = table.tHead
  let header_edge: number | undefined
  const shared_edges = new Map<number, number>()

  // A collapsed border can lie between two row-group boxes. Give both edges its center.
  for (const [index, row] of rows.entries()) {
    const previous = rows[index - 1]
    if (! previous || previous.parentElement === row.parentElement)
      continue
    const above = previous.getBoundingClientRect().bottom - bounds.top
    const below = row.getBoundingClientRect().top - bounds.top
    const center = (above + below) / 2
    shared_edges.set(above, center)
    shared_edges.set(below, center)
    if (previous.parentElement === header || row.parentElement === header)
      header_edge = center
  }
  for (const row of rows) {
    const in_header = row.parentElement === header
    const strokes = in_header ? head : body
    for (const cell of row.cells) {
      const rect = cell.getBoundingClientRect()
      const left = rect.left - bounds.left
      const right = rect.right - bounds.left
      const cell_top = rect.top - bounds.top
      const cell_bottom = rect.bottom - bounds.top
      const top = shared_edges.get(cell_top) ?? cell_top
      const bottom = shared_edges.get(cell_bottom) ?? cell_bottom
      for (const y of [top, bottom]) {
        if (y === header_edge || on_edge(y, grid.top) || on_edge(y, grid.bottom))
          continue
        strokes.horizontal.add(`M${left} ${y}H${right}`)
      }
      for (const x of [left, right]) {
        if (on_edge(x, grid.left) || on_edge(x, grid.right))
          continue
        if (in_header && bottom === header_edge)
          header_line_tops.set(x, Math.min(header_line_tops.get(x) ?? top, top))
        else if (! in_header && top === header_edge)
          body_line_bottoms.set(x, Math.max(body_line_bottoms.get(x) ?? bottom, bottom))
        else
          strokes.vertical.add(vertical_stroke(x, top, bottom))
      }
    }
  }

  let blend: HeaderLineBlend | undefined
  if (header_edge !== undefined) {
    const edge_fade = Math.min(grid_fade_size, grid.height / 2)
    const half_band = Math.min(4, header_edge - grid.top - edge_fade, grid.bottom - header_edge - edge_fade)
    if (half_band > 0)
      blend = { start: header_edge - half_band, end: header_edge + half_band, segments: new Set() }

    // The header ink fades over the body ink only where the two strokes meet.
    for (const [x, top] of header_line_tops) {
      const bottom = body_line_bottoms.get(x)
      if (blend && bottom !== undefined && top <= blend.start && bottom >= blend.end) {
        blend.segments.add(vertical_stroke(x, top, blend.end))
        body.vertical.add(vertical_stroke(x, blend.start, bottom))
        body_line_bottoms.delete(x)
      }
      else {
        head.vertical.add(vertical_stroke(x, top, header_edge))
      }
    }
    for (const [x, bottom] of body_line_bottoms)
      body.vertical.add(vertical_stroke(x, header_edge, bottom))
  }
  table.setAttribute('data-table-grid', '')
  table.style.setProperty('--table-grid-lines', line_mask(bounds, grid, body))
  table.style.setProperty('--table-head-grid-lines', line_mask(bounds, grid, head, blend))
}

/** Fit tables to the containing block and fade the ends of the grid lines. */
export function observe_table_widths(body: HTMLElement) {
  const tables = [... body.querySelectorAll('table')]
  if (! tables.length)
    return
  const fitted_tables = tables.filter(table => ! table.closest('.image-carousel'))

  let frame: number | undefined
  function fit() {
    frame = undefined
    for (const table of fitted_tables)
      table.setAttribute('data-table-auto', '')
    // In document order, fit enclosing tables before measuring their nested tables.
    for (const table of fitted_tables) {
      const container = table.parentElement!
      const style = getComputedStyle(container)
      const available = container.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight)
      if (available <= 0 || table.getBoundingClientRect().width > available + 1)
        table.removeAttribute('data-table-auto')
    }
    for (const table of tables)
      paint_grid(table)
  }

  fit()
  const observer = new ResizeObserver(() => {
    if (frame === undefined)
      frame = requestAnimationFrame(fit)
  })
  for (const table of fitted_tables)
    observer.observe(table.parentElement!)
  for (const table of tables) {
    observer.observe(table, { box: 'border-box' })
    if (table.caption)
      observer.observe(table.caption)
    for (const row of table.rows) {
      for (const cell of row.cells)
        observer.observe(cell, { box: 'border-box' })
    }
  }
  return () => {
    observer.disconnect()
    if (frame !== undefined)
      cancelAnimationFrame(frame)
    for (const table of tables) {
      table.removeAttribute('data-table-grid')
      table.style.removeProperty('--table-grid-lines')
      table.style.removeProperty('--table-head-grid-lines')
    }
  }
}
