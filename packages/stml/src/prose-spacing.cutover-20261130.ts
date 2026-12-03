import type { ArchiveDiagnostic, ArchiveNode, ArchiveTagSpec, ArchiveTextNode, SourceRange } from './core.ts'
import { decodeHTML } from 'entities'
import { cardTags, fullwidthPunctuation } from './card-spacing.ts'
import { literalTags } from './source-format.ts'

type Edge = 'break' | 'text' | 'punctuation'

interface SpaceRun extends SourceRange {
  carouselGap: boolean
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

  function textEdge(char: string) {
    return fullwidthPunctuation.test(char) ? 'punctuation' : 'text'
  }

  function encounter(flow: Flow, first: Edge, last = first) {
    if (flow.last !== 'break' && first !== 'break' && flow.spaces.length) {
      const nearPunctuation = flow.last === 'punctuation' || first === 'punctuation'
      let keep = ! nearPunctuation || flow.spaces.some(run => run.carouselGap)
      for (const run of flow.spaces) {
        const from = run.from + (keep ? 1 : 0)
        keep = false
        if (from < run.to && ! reported.has(`${run.from}:${run.to}`)) {
          diagnostics.push({
            from,
            to: run.to,
            source: 'format',
            severity: 'warning',
            message: nearPunctuation && from === run.from && ! run.carouselGap ? '全角标点旁有多余空白' : '有多余的连续空白',
            fix: from === run.from && (run.carouselGap || run.joinsEntity) ? undefined : [{ from, to: run.to, insert: '' }],
          })
        }
      }
    }
    flow.last = last
    flow.spaces.length = 0
  }

  function text(flow: Flow, node: ArchiveTextNode, inCarousel: boolean) {
    const raw = source.slice(node.from, node.to)
    let end = 0
    let entity = ''
    for (const match of raw.matchAll(/[\t ]+|[\r\n]+|&(?:#x[\da-f]+|#\d+|[a-z][a-z\d]*);?/gi)) {
      if (match.index > end)
        encounter(flow, textEdge(raw[end]!), textEdge(raw[match.index - 1]!))
      const previousEntity = match.index === end ? entity : ''
      const token = match[0]
      end = match.index + token.length
      entity = ''
      if (token[0] === '&') {
        entity = token
        const visible = decodeHTML(token)
        if (visible)
          encounter(flow, textEdge(visible[0]!), textEdge(visible.at(- 1)!))
      }
      else if (token[0] === '\r' || token[0] === '\n') {
        encounter(flow, 'break')
      }
      else {
        flow.spaces.push({
          from: node.from + match.index,
          to: node.from + end,
          carouselGap: inCarousel && (match.index === 0 || end === raw.length),
          joinsEntity: extendsEntity(previousEntity, raw[end]),
        })
      }
    }
    if (end < raw.length)
      encounter(flow, textEdge(raw[end]!), textEdge(raw.at(- 1)!))
  }

  function walk(siblings: readonly ArchiveNode[], flow: Flow, inCarousel = false) {
    for (const node of siblings) {
      if (node.type === 'text') {
        if (inCarousel)
          encounter(flow, 'text')
        text(flow, node, inCarousel)
        if (inCarousel)
          encounter(flow, 'text')
        continue
      }
      const block = tags[node.tag]?.block || node.tag === 'br'
      const card = cardTags.has(node.tag)
      const literal = literalTags.has(node.tag)
      if (block || card || literal) {
        encounter(flow, block ? 'break' : 'text')
        if (! literal)
          walk(node.children, { last: 'break', spaces: [] }, node.tag === 'carousel')
      }
      else {
        walk(node.children, flow)
      }
    }
  }

  walk(nodes, { last: 'break', spaces: [] })
  return diagnostics
}
