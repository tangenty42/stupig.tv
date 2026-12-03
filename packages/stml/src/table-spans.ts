import type { ArchiveAttribute, ArchiveDiagnostic, ArchiveElement, ArchiveNode } from './core.ts'
import type { ArchiveDiagnosticCode } from './lint-codes.ts'

const rowGroupTags = new Set(['thead', 'tbody', 'tfoot'])
const spanLimits = { colspan: { min: 1, max: 1000 }, rowspan: { min: 0, max: 65534 } }
type SpanName = keyof typeof spanLimits

export function tableSpanValueWarning(name: SpanName): string
export function tableSpanValueWarning(name: string): string | undefined
export function tableSpanValueWarning(name: string) {
  if (! Object.hasOwn(spanLimits, name))
    return undefined
  const { min, max } = spanLimits[name as SpanName]
  return `属性 ${name} 需要 ${min} 到 ${max} 的整数`
}

// Each column stays occupied until its latest spanning cell expires. Split
// ranges only as queried or covered, independent of the area of a cell's span.
class ColumnOccupancy {
  private readonly from: number
  private readonly to: number
  private earliest = 0
  private latest = 0
  private floor = 0
  private halves?: readonly [ColumnOccupancy, ColumnOccupancy]

  constructor(from: number, to: number) {
    this.from = from
    this.to = to
  }

  private raiseExpiry(expiry: number) {
    this.earliest = Math.max(this.earliest, expiry)
    this.latest = Math.max(this.latest, expiry)
    this.floor = Math.max(this.floor, expiry)
  }

  private split() {
    const middle = Math.floor((this.from + this.to) / 2)
    const [left, right] = this.halves ??= [new ColumnOccupancy(this.from, middle), new ColumnOccupancy(middle, this.to)]
    if (this.floor) {
      left.raiseExpiry(this.floor)
      right.raiseExpiry(this.floor)
      this.floor = 0
    }
    return [left, right] as const
  }

  firstFree(from: number, row: number): number | undefined {
    if (this.to <= from || this.earliest > row)
      return undefined
    if (this.latest <= row)
      return Math.max(this.from, from)
    const [left, right] = this.split()
    return left.firstFree(from, row) ?? right.firstFree(from, row)
  }

  overlaps(from: number, to: number, row: number): boolean {
    if (this.to <= from || to <= this.from || this.latest <= row)
      return false
    if (this.earliest > row || (from <= this.from && this.to <= to))
      return true
    const [left, right] = this.split()
    return left.overlaps(from, to, row) || right.overlaps(from, to, row)
  }

  cover(from: number, to: number, expiry: number) {
    if (this.to <= from || to <= this.from || this.earliest >= expiry)
      return
    if (from <= this.from && this.to <= to) {
      this.raiseExpiry(expiry)
      return
    }
    const [left, right] = this.split()
    left.cover(from, to, expiry)
    right.cover(from, to, expiry)
    this.earliest = Math.min(left.earliest, right.earliest)
    this.latest = Math.max(left.latest, right.latest)
  }
}

export function lintTableSpans(nodes: readonly ArchiveNode[], parseIssues: readonly ArchiveDiagnostic[]): ArchiveDiagnostic[] {
  const diagnostics: ArchiveDiagnostic[] = []
  const errorStarts = parseIssues.filter(issue => issue.severity === 'error' && (issue.source === 'html' || issue.source === 'schema'))
    .map(issue => issue.from).sort((left, right) => left - right)

  function hasErrorBetween(from: number, to: number) {
    let low = 0
    let high = errorStarts.length
    while (low < high) {
      const middle = Math.floor((low + high) / 2)
      if (errorStarts[middle]! < from)
        low = middle + 1
      else
        high = middle
    }
    return low < errorStarts.length && errorStarts[low]! < to
  }

  // The archive projection drops unsupported children and non-whitespace text
  // from table containers. An error between retained children makes that grid
  // unreliable, while errors inside cells cannot alter their placement.
  function intact(element: ArchiveElement) {
    if (element.closeFrom === undefined)
      return false
    let from = element.openTo
    for (const child of element.children) {
      if (hasErrorBetween(from, child.from))
        return false
      from = child.to
    }
    return ! hasErrorBetween(from, element.closeFrom)
  }

  function report(attribute: ArchiveAttribute, code: ArchiveDiagnosticCode, message: string) {
    const hasValue = attribute.valueFrom !== undefined && attribute.valueTo !== undefined && attribute.valueFrom < attribute.valueTo
    diagnostics.push({
      from: hasValue ? attribute.valueFrom! : attribute.from,
      to: hasValue ? attribute.valueTo! : attribute.to,
      severity: 'warning',
      code,
      source: 'schema',
      message,
    })
  }

  function readSpan(cell: ArchiveElement, name: SpanName) {
    const value = cell.attrs[name]
    const attribute = cell.attributes.find(attribute => attribute.name === name)
    if (value === undefined || attribute?.valueFrom === undefined)
      return { count: 1 }

    const { min, max } = spanLimits[name]
    const count = value && ! /\D/.test(value) ? Number(value) : NaN
    if (count >= min && count <= max)
      return { count, attribute, valid: true }

    report(attribute, name === 'colspan' ? 'W13' : 'W14', tableSpanValueWarning(name))
    // Use the browser's permissive parsing and clamping for grid placement.
    const prefix = /^[\t\n\f\r ]*[-+]?\d+/.exec(value)
    const parsed = prefix ? Number(prefix[0]) : NaN
    return { count: parsed >= min ? Math.min(parsed, max) : 1, attribute, valid: false }
  }

  function lintGroup(rows: readonly ArchiveElement[]) {
    if (! rows.every(intact))
      return
    const cells = rows.map(row => row.children.filter(child => child.type === 'element'))
    if (cells.some(row => row.some(cell => cell.closeFrom === undefined)))
      return

    // Even the widest table cannot use more columns than the sum of its spans.
    const width = cells.reduce((sum, row) => sum + row.length, 0) * spanLimits.colspan.max
    const occupied = new ColumnOccupancy(0, width)
    for (const [rowIndex, row] of cells.entries()) {
      let column = 0
      for (const cell of row) {
        const colspan = readSpan(cell, 'colspan')
        const rowspan = readSpan(cell, 'rowspan')
        const remaining = rows.length - rowIndex
        if (rowspan.valid && rowspan.count > remaining && rowspan.attribute)
          report(rowspan.attribute, 'W15', 'rowspan 超过当前行组剩余的行数')
        // HTML skips occupied anchors, then places the requested full colspan.
        const start = occupied.firstFree(column, rowIndex)!
        column = start + colspan.count
        if (colspan.attribute && occupied.overlaps(start, column, rowIndex))
          report(colspan.attribute, 'W16', 'colspan 与上方单元格的 rowspan 重叠')
        const height = rowspan.count === 0 ? remaining : Math.min(rowspan.count, remaining)
        if (height > 1)
          occupied.cover(start, column, rowIndex + height)
      }
    }
  }

  function lintTable(table: ArchiveElement) {
    if (! intact(table))
      return
    let directRows: ArchiveElement[] = []
    for (const child of table.children) {
      if (child.type === 'text')
        continue
      if (child.tag === 'tr') {
        directRows.push(child)
        continue
      }
      if (directRows.length) {
        lintGroup(directRows)
        directRows = []
      }
      if (rowGroupTags.has(child.tag) && intact(child))
        lintGroup(child.children.filter(row => row.type === 'element'))
    }
    if (directRows.length)
      lintGroup(directRows)
  }

  function walk(siblings: readonly ArchiveNode[]) {
    for (const node of siblings) {
      if (node.type !== 'element')
        continue
      if (node.tag === 'table')
        lintTable(node)
      walk(node.children)
    }
  }

  walk(nodes)
  return diagnostics
}
