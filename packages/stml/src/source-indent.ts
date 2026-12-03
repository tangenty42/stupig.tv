import type { Tree } from '@lezer/common'
import type { SourceRange } from './core.ts'

export const archiveIndentUnit = '  '

const horizontal = /^[\t ]*$/u

interface Opening extends SourceRange {
  closeFrom?: number
}

export function sourceLines(source: string) {
  const lines: SourceRange[] = []
  let start = 0
  for (const end of source.matchAll(/\r\n|\r|\n/gu)) {
    lines.push({ from: start, to: end.index })
    start = end.index + end[0].length
  }
  lines.push({ from: start, to: source.length })

  function lineIndexAt(pos: number) {
    let first = 0
    let last = lines.length
    while (first + 1 < last) {
      const middle = (first + last) >>> 1
      if (lines[middle]!.from <= pos)
        first = middle
      else
        last = middle
    }
    return first
  }

  return { lines, lineIndexAt }
}

/** Track the real source lines that introduce indentation, including joined opening tags. */
export function sourceIndentation(source: string, bodyFrom: number, tree?: Tree) {
  const { lines, lineIndexAt } = sourceLines(source)
  const steps = new Int32Array(lines.length + 1)
  function indentBetween(from: number, to: number) {
    if (from < to) {
      steps[from]! ++
      steps[to]! --
    }
  }

  const openings = new Map<number, Opening[]>()
  const closings = new Map<number, SourceRange[]>()
  tree?.iterate({
    enter({ name, node }) {
      if (name !== 'Element')
        return
      const open = node.getChild('OpenTag') ?? node.getChild('SelfClosingTag')
      if (! open)
        return
      const from = bodyFrom + open.from
      const to = bodyFrom + open.to
      const start = lineIndexAt(from)
      const end = lineIndexAt(to - 1)
      const close = node.getChild('CloseTag')
      const closeFrom = close?.getChild('EndTag') ? bodyFrom + close.from : undefined

      if (open.name === 'OpenTag' && open.getChild('EndTag') && start === end) {
        const group = openings.get(start) ?? []
        group.push({ from, to, closeFrom })
        openings.set(start, group)
      }
      if (start < end) {
        const last = source.slice(lines[end]!.from, to).trim()
        indentBetween(start + 1, end + Number(last !== '>' && last !== '/>'))
      }
      if (closeFrom !== undefined) {
        const line = lineIndexAt(closeFrom)
        const group = closings.get(line) ?? []
        group.push({ from: closeFrom, to: bodyFrom + close!.to })
        closings.set(line, group)
      }
    },
  })

  const closingEnds = new Map<number, number>()
  for (const [line, tags] of closings) {
    let end = lines[line]!.from
    for (const tag of tags.sort((left, right) => left.from - right.from)) {
      if (tag.to > lines[line]!.to || ! horizontal.test(source.slice(end, tag.from)))
        break
      end = tag.to
      closingEnds.set(line, end)
    }
  }

  const openingLines = new Set<number>()
  for (const [line, tags] of openings) {
    let end = lines[line]!.from
    if (! tags.every(({ from, to }) => {
      const separated = horizontal.test(source.slice(end, from))
      end = to
      return separated
    }) || ! horizontal.test(source.slice(end, lines[line]!.to))) {
      continue
    }
    openingLines.add(line)
    let until = line + 1
    for (const { closeFrom } of tags) {
      if (closeFrom === undefined)
        continue
      const closingLine = lineIndexAt(closeFrom)
      const closesAtStart = closeFrom < (closingEnds.get(closingLine) ?? 0)
      until = Math.max(until, closingLine + Number(! closesAtStart))
    }
    indentBetween(line + 1, until)
  }

  let depth = 0
  for (let line = 0; line < lines.length; line ++) {
    depth += steps[line]!
    steps[line] = depth
  }

  return {
    lines,
    lineIndexAt,
    depthAt: (lineIndex: number) => steps[lineIndex] ?? 0,
    isOpeningLine: (lineIndex: number) => openingLines.has(lineIndex),
    leadingClosingEnd: (lineIndex: number) => closingEnds.get(lineIndex),
  }
}

export type SourceIndentation = ReturnType<typeof sourceIndentation>
