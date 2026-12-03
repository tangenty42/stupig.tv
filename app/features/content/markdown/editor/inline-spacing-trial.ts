import { create_story_markdown } from '../render'
import { editor_markdown_lang } from './language'

const parser = editor_markdown_lang.language.parser
type MarkdownTree = ReturnType<typeof parser.parse>
type SyntaxNode = MarkdownTree['topNode']
const literal_nodes = new Set(['InlineCode', 'CodeText', 'URL', 'LinkTitle', 'HTMLTag', 'AttributeValue'])
const renderer = create_story_markdown({
  story_id: () => null,
  attachments: () => [],
  stories: () => [],
  static_url: path => path,
  lqip_max_bytes: 0,
  folder_card_openable: () => false,
})

function document_block(tree: MarkdownTree, position: number, side: - 1 | 1) {
  let node = tree.resolve(position, side)
  if (! node.parent)
    return undefined
  while (node.parent?.parent)
    node = node.parent
  return node
}

function syntax_nodes(tree: MarkdownTree, source: string, from: number, to: number) {
  const nodes = new Map<string, { name: string, from: number, to: number, literal: string }>()

  function add(node: Pick<SyntaxNode, 'name' | 'from' | 'to'>) {
    if (node.name === 'Document' || node.from < from || node.to > to || node.from === node.to)
      return
    const key = `${node.name}:${node.from}:${node.to}`
    if (! nodes.has(key)) {
      const literal = literal_nodes.has(node.name) ? source.slice(node.from, node.to) : ''
      nodes.set(key, { name: node.name, from: node.from - from, to: node.to - from, literal })
    }
  }

  tree.iterate({ from, to, enter: add })
  // Tree iteration omits overlays. Resolve their markup positions to include
  // the Markdown nodes nested inside HTML and their surrounding containers.
  for (const { index } of source.slice(from, to).matchAll(/[^\p{L}\p{N}\s]/gu)) {
    for (let node: SyntaxNode | null = tree.resolveInner(from + index, 1); node; node = node.parent)
      add(node)
  }
  return [... nodes.values()]
}

function syntax_signature(nodes: ReturnType<typeof syntax_nodes>, from: number, to: number) {
  const collapse = (position: number) => position - Math.min(Math.max(position - from, 0), to - from)
  return nodes.map(node => JSON.stringify([node.name, collapse(node.from), collapse(node.to), node.literal])).sort().join('\n')
}

function render_signature(source: string) {
  return renderer.render(source, { images: [] })
    .replaceAll('<span class="carousel-space" aria-hidden="true"> </span>', '')
    .replace(/(<(?:"[^"]*"|'[^']*'|[^'">])*>)|([^<]+)/g, (part: string, tag: string | undefined) => {
      if (! tag)
        return part.replaceAll(/\s/gu, '')
      // The image renderer derives accessible labels from the caption text.
      return tag.replace(/ (?:alt|aria-label|title)="[^"]*"/g, attribute => attribute.replaceAll(/\s/gu, ''))
    })
}

export function create_inline_spacing_trial(source: string, tree: MarkdownTree) {
  const blocks = new Map<string, { nodes: ReturnType<typeof syntax_nodes>, rendered: string }>()
  const trials = new Map<string, boolean>()

  return (from: number, to: number, insert: string) => {
    const key = `${from}:${to}:${insert}`
    const known = trials.get(key)
    if (known !== undefined)
      return known
    const block = document_block(tree, from, 1) ?? document_block(tree, from, - 1)
    if (! block || to > block.to)
      return false
    const start = source.lastIndexOf('\n', block.from - 1) + 1
    const newline = source.indexOf('\n', block.to - 1)
    const end = newline >= 0 ? newline : source.length
    let unchanged = false
    try {
      const block_key = `${start}:${end}`
      let original = blocks.get(block_key)
      if (! original) {
        original = { nodes: syntax_nodes(tree, source, start, end), rendered: render_signature(source.slice(start, end)) }
        blocks.set(block_key, original)
      }
      const trial = source.slice(start, from) + insert + source.slice(to, end)
      const nodes = syntax_nodes(parser.parse(trial), trial, 0, trial.length)
      unchanged = syntax_signature(original.nodes, from - start, to - start) === syntax_signature(nodes, from - start, from - start + insert.length)
        && original.rendered === render_signature(trial)
    }
    catch {
      // Incomplete Markdown can fail the trial while the author is editing it.
    }
    trials.set(key, unchanged)
    return unchanged
  }
}
