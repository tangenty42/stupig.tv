import type MarkdownIt from 'markdown-it'
import type { RuleInline } from 'markdown-it/lib/parser_inline.mjs'
import type { Delimiter } from 'markdown-it/lib/rules_inline/state_inline.mjs'
import type Token from 'markdown-it/lib/token.mjs'
import { read_html_tag } from './content-carousel'
import { html_no_markdown_tags, html_table_tags, html_void_tags } from './content-html'

export const fullwidth_punctuation = /[‘’“”·—…–・～]|(?=\p{P})[\u3000-\u303F\uFE10-\uFE1F\uFE30-\uFE4F\uFF01-\uFF60]/u
const punctuation_at_asterisk = new RegExp(`(?:${fullwidth_punctuation.source})\\*|\\*(?:${fullwidth_punctuation.source})`, 'u')

export interface ContentEmphasisRange {
  from: number
  to: number
  open_end: number
  close_start: number
}

interface EmphasisRun {
  first: number
  from: number
  length: number
  open: boolean
  close: boolean
  repair_open: boolean
  repair_close: boolean
}

interface RangeCollection {
  ranges: ContentEmphasisRange[]
  offsets: number[]
  fragments: { source: string, offset: number }[]
}

const installed = new WeakSet<MarkdownIt>()
const collections = new WeakMap<object, RangeCollection>()
const html_lists = new Set(['ul', 'ol', 'menu'])

function collection_for(env: unknown) {
  return typeof env === 'object' && env !== null ? collections.get(env) : undefined
}

function wrap_inline_rule(md: MarkdownIt, name: string, wrap: (original: RuleInline) => RuleInline) {
  // Use the ruler's named-rule API without depending on a function name,
  // which may be removed by the production minifier.
  const ruler = md.inline.ruler
  const rules = ruler.getRules('')
  ruler.disable(name)
  const remaining = ruler.getRules('')
  const original = rules.find(rule => ! remaining.includes(rule))
  if (! original)
    return
  ruler.at(name, wrap(original))
  ruler.enable(name)
}

function inline_scopes(tokens: Token[]) {
  const stack = [{ name: '', id: 0, raw: false }]
  let id = 0
  return tokens.map((token) => {
    const current = stack.at(- 1)!
    const scope = current.raw ? undefined : current.id
    if (token.type !== 'html_inline')
      return scope
    const tag = read_html_tag(token.content, 0)
    if (! tag)
      return scope
    if (tag.closing) {
      const open = stack.map(item => item.name).lastIndexOf(tag.name)
      if (open > 0)
        stack.length = open
      else if (! html_void_tags.has(tag.name))
        current.id = ++ id
    }
    else if (! tag.self_closing && ! html_void_tags.has(tag.name)) {
      // In HTML, a sibling <li> implicitly ends the previous list item,
      // but an item in a nested list belongs to that list's scope.
      if (tag.name === 'li') {
        for (let index = stack.length - 1; index > 0; index --) {
          const name = stack[index]!.name
          if (html_lists.has(name))
            break
          if (name === 'li') {
            stack.length = index
            break
          }
        }
      }
      stack.push({ name: tag.name, id: ++ id, raw: stack.at(- 1)!.raw || html_no_markdown_tags.has(tag.name) || html_table_tags.has(tag.name) })
    }
    return scope
  })
}

interface PendingRuns { latest: EmphasisRun, repair?: EmphasisRun }

function match_remaining_runs(delimiters: Delimiter[], runs: EmphasisRun[], scopes: ReturnType<typeof inline_scopes>, collection?: RangeCollection) {
  const used = new Set<number>()
  for (let index = 0; index < delimiters.length; index ++) {
    const end = delimiters[index]!.end
    if (end >= 0) {
      used.add(index)
      used.add(end)
    }
  }

  const stock_scopes: number[] = []
  const pending = new Map<string, PendingRuns>()
  const openers: { run: EmphasisRun, key: string, previous?: PendingRuns }[] = []
  let run_index = 0
  for (let index = 0; index < delimiters.length; index ++) {
    while (stock_scopes.length && index >= stock_scopes.at(- 1)!)
      stock_scopes.pop()
    const delimiter = delimiters[index]!
    if (delimiter.end >= 0)
      stock_scopes.push(delimiter.end)
    const run = runs[run_index]
    if (! run || run.first !== index)
      continue
    run_index ++
    let available = true
    for (let offset = 0; offset < run.length; offset ++) {
      if (used.has(index + offset))
        available = false
    }
    const inline_scope = scopes[delimiter.token]
    if (! available || inline_scope === undefined)
      continue

    const key = `${stock_scopes.at(- 1) ?? - 1}:${inline_scope}:${run.length}`
    const previous = pending.get(key)
    // At least one boundary must actually need the dialect exception.
    const opening = run.close ? previous?.repair : run.repair_close ? previous?.latest : undefined
    if (opening) {
      for (let offset = 0; offset < run.length; offset ++)
        delimiters[opening.first + offset]!.end = run.first + run.length - 1 - offset
      if (collection) {
        const offset = collection.offsets.at(- 1)!
        const from = opening.from + offset
        const close_start = run.from + offset
        collection.ranges.push({ from, to: close_start + run.length, open_end: from + run.length, close_start })
      }
      // A later opener inside the new pair must not close outside it.
      while (openers.length) {
        const entry = openers.pop()!
        if (entry.previous)
          pending.set(entry.key, entry.previous)
        else
          pending.delete(entry.key)
        if (entry.run === opening)
          break
      }
    }
    else if (run.open || run.repair_open) {
      openers.push({ run, key, previous })
      pending.set(key, { latest: run, repair: run.repair_open ? run : previous?.repair })
    }
  }
}

/** Supplement complete unused asterisk runs after the standard pairing pass. */
export function content_fullwidth_emphasis_plugin(md: MarkdownIt) {
  if (installed.has(md))
    return
  installed.add(md)
  const runs = new WeakMap<Delimiter[], EmphasisRun[]>()
  wrap_inline_rule(md, 'emphasis', original => (state, silent) => {
    const from = state.pos
    const delimiters = state.delimiters
    const first = delimiters.length
    const accepted = original(state, silent)
    const length = delimiters.length - first
    if (accepted && ! silent && state.src[from] === '*' && length >= 1 && length <= 3) {
      const recorded = runs.get(delimiters) ?? []
      const { open, close } = delimiters[first]!
      const after = state.pos < state.posMax ? state.src[state.pos]! : ''
      recorded.push({
        first,
        from,
        length,
        open,
        close,
        repair_open: ! open && fullwidth_punctuation.test(after),
        repair_close: ! close && fullwidth_punctuation.test(state.src[from - 1] ?? ''),
      })
      runs.set(delimiters, recorded)
    }
    return accepted
  })
  wrap_inline_rule(md, 'image', original => (state, silent) => {
    const collection = collection_for(state.env)
    if (silent || ! collection || ! state.src.startsWith('![', state.pos))
      return original(state, silent)
    // The stock image rule parses a separate src equal to the raw caption,
    // which starts immediately after the image's opening bracket.
    collection.offsets.push(collection.offsets.at(- 1)! + state.pos + 2)
    try {
      return original(state, silent)
    }
    finally {
      collection.offsets.pop()
    }
  })
  md.inline.ruler2.after('balance_pairs', 'content_fullwidth_emphasis', (state) => {
    let scopes: ReturnType<typeof inline_scopes> | undefined
    const collection = collection_for(state.env)
    const process = (delimiters: Delimiter[]) => {
      const recorded = runs.get(delimiters)
      if (recorded?.some(run => run.repair_open || run.repair_close)) {
        scopes ??= inline_scopes(state.tokens)
        match_remaining_runs(delimiters, recorded, scopes, collection)
      }
    }
    process(state.delimiters)
    for (const meta of state.tokens_meta) {
      if (meta?.delimiters)
        process(meta.delimiters)
    }
    if (collection) {
      const offset = collection.offsets.at(- 1)!
      for (const token of state.tokens) {
        // These tokens hold opaque source that the preview renders through a
        // fresh inline parse, unlike images whose caption is already parsed.
        if ((token.type === 'content_private_inline' || token.type === 'content_carousel_inline') && token.content.includes('*')) {
          const start = (token.meta as { body_start: number }).body_start
          collection.fragments.push({ source: token.content, offset: offset + start })
        }
      }
    }
    return true
  })
}

/** Source ranges for repaired formatting in one inline Markdown fragment. */
export function content_fullwidth_emphasis_ranges(md: MarkdownIt, source: string): ContentEmphasisRange[] {
  if (! punctuation_at_asterisk.test(source))
    return []
  const env = {}
  const collection: RangeCollection = { ranges: [], offsets: [0], fragments: [{ source, offset: 0 }] }
  collections.set(env, collection)
  for (const fragment of collection.fragments) {
    collection.offsets[0] = fragment.offset
    md.inline.parse(fragment.source, md, env, [])
  }
  return collection.ranges.sort((a, b) => a.from - b.from || b.to - a.to)
}
