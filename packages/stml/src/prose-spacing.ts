import type { ArchiveDiagnostic, ArchiveNode, ArchiveTagSpec, ArchiveTextNode, SourceRange } from './core.ts'
import { decodeHTML } from 'entities'
import { cardTags, emoji, fullwidthPunctuation, graphemes } from './card-spacing.ts'
import { literalTags } from './source-format.ts'

interface Edge {
  kind: 'break' | 'text' | 'punctuation' | 'emoji'
  grapheme?: string
}

const breakEdge: Edge = { kind: 'break' }
const boxEdge: Edge = { kind: 'text' }

interface SpaceRun extends SourceRange {
  carouselGap: boolean
  commentGap: boolean
  joinsEntity: boolean
}

interface Flow {
  last: Edge
  spaces: SpaceRun[]
}

function extendsEntity(entity: string, next: string | undefined) {
  if (! entity || entity.endsWith(';') || next === undefined)
    return false
  if (/^&#x/i.test(entity))
    return /^[\da-f]$/i.test(next)
  if (entity.startsWith('&#'))
    return /^\d$/.test(next)
  return /^[a-z\d]$/i.test(next)
}

export function lintProseSpacing(
  source: string,
  nodes: readonly ArchiveNode[],
  tags: Readonly<Record<string, ArchiveTagSpec>>,
  sourceIssues: readonly ArchiveDiagnostic[],
): ArchiveDiagnostic[] {
  const diagnostics: ArchiveDiagnostic[] = []
  const reported = new Set(sourceIssues.map(({ from, to }) => `${from}:${to}`))

  function textEdge(text: string, segments: Intl.Segments, index: number): Edge {
    const grapheme = segments.containing(index)?.segment
    const kind = fullwidthPunctuation.test(text[index]!) ? 'punctuation' : grapheme && emoji.test(grapheme) ? 'emoji' : 'text'
    return { kind, grapheme }
  }

  function reportExtraSpace(run: SpaceRun, keepOne: boolean, boundary?: 'punctuation' | 'emoji') {
    const from = run.from + Number(keepOne)
    if (from >= run.to || reported.has(`${run.from}:${run.to}`))
      return
    const nextToBoundary = keepOne || run.carouselGap ? undefined : boundary
    diagnostics.push({
      from,
      to: run.to,
      source: 'format',
      severity: 'warning',
      code: nextToBoundary ? 'W28' : 'W29',
      message: nextToBoundary === 'punctuation'
        ? '全角标点旁有多余空白'
        : nextToBoundary === 'emoji'
          ? 'emoji 旁有多余空白'
          : '有多余的连续空白',
      fix: ! keepOne && (run.carouselGap || run.joinsEntity) ? undefined : [{ from, to: run.to, insert: '' }],
    })
  }

  function encounter(flow: Flow, first: Edge, last = first) {
    if (flow.last.kind !== 'break' && first.kind !== 'break' && flow.spaces.length) {
      const nearPunctuation = flow.last.kind === 'punctuation' || first.kind === 'punctuation'
      const nearEmoji = flow.last.kind === 'emoji' || first.kind === 'emoji'
      const left = flow.last.grapheme
      const right = first.grapheme
      // Keep a separator when deleting it would form a different glyph or flag.
      const joinsGraphemes = nearEmoji && left !== undefined && right !== undefined
        && graphemes().segment(left + right).containing(left.length)?.index !== left.length
      let keep = (! nearPunctuation && ! nearEmoji) || joinsGraphemes || flow.spaces.some(run => run.carouselGap)
      const boundary = nearPunctuation ? 'punctuation' : nearEmoji ? 'emoji' : undefined
      for (const run of flow.spaces) {
        reportExtraSpace(run, keep, boundary)
        keep = false
      }
    }
    else {
      // Comments are absent from the rendered flow. Keep one source separator
      // next to a comment even when neither prose nor line-tail rules apply.
      for (const run of flow.spaces) {
        if (run.commentGap)
          reportExtraSpace(run, true)
      }
    }
    flow.last = last
    flow.spaces.length = 0
  }

  function text(flow: Flow, node: ArchiveTextNode, inCarousel: boolean) {
    const raw = source.slice(node.from, node.to)
    let end = 0
    let entity = ''
    let visible = ''

    function flushVisible() {
      if (! visible)
        return
      const segments = graphemes().segment(visible)
      encounter(flow, textEdge(visible, segments, 0), textEdge(visible, segments, visible.length - 1))
      visible = ''
    }

    for (const match of raw.matchAll(/[\t ]+|[\r\n]+|&(?:#x[\da-f]+|#\d+|[a-z][a-z\d]*);?/gi)) {
      visible += raw.slice(end, match.index)
      const previousEntity = match.index === end ? entity : ''
      const token = match[0]
      end = match.index + token.length
      entity = ''
      if (token[0] === '&') {
        entity = token
        visible += decodeHTML(token)
        continue
      }
      flushVisible()
      if (token[0] === '\r' || token[0] === '\n') {
        encounter(flow, breakEdge)
      }
      else {
        const from = node.from + match.index
        const commentEdge = (match.index === 0 && source.endsWith('-->', node.from))
          || (end === raw.length && source.startsWith('<!--', node.to))
        flow.spaces.push({
          from,
          to: node.from + end,
          carouselGap: inCarousel && (match.index === 0 || end === raw.length),
          commentGap: commentEdge && from > 0 && source[from - 1] !== '\r' && source[from - 1] !== '\n',
          joinsEntity: extendsEntity(previousEntity, raw[end]),
        })
      }
    }
    visible += raw.slice(end)
    flushVisible()
  }

  function walk(siblings: readonly ArchiveNode[], flow: Flow, inCarousel = false) {
    for (const node of siblings) {
      if (node.type === 'text') {
        if (inCarousel)
          encounter(flow, boxEdge)
        text(flow, node, inCarousel)
        if (inCarousel)
          encounter(flow, boxEdge)
        continue
      }
      const block = tags[node.tag]?.block || node.tag === 'br'
      const card = cardTags.has(node.tag)
      const literal = literalTags.has(node.tag)
      if (block || card || literal) {
        encounter(flow, block ? breakEdge : boxEdge)
        if (! literal)
          walkFlow(node.children, node.tag === 'carousel')
      }
      else {
        walk(node.children, flow)
      }
    }
  }

  function walkFlow(siblings: readonly ArchiveNode[], inCarousel = false) {
    const flow = { last: breakEdge, spaces: [] }
    walk(siblings, flow, inCarousel)
    encounter(flow, breakEdge)
  }

  walkFlow(nodes)
  return diagnostics
}
