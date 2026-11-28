import { read_html_tag } from '@shared/content-carousel'
import { scan_private_markup } from '@shared/content-private-lexer'
import { editor_markdown_lang } from './language'

type MarkdownTree = ReturnType<typeof editor_markdown_lang.language.parser.parse>

function inline_parent(tree: MarkdownTree, { from, to }: { from: number, to: number }) {
  for (let node = tree.resolveInner(from, 1); node?.from === from; node = node.parent!) {
    if (node.name === 'HTMLTag' && node.to === to)
      return node.parent
  }
  return null
}

/** Find authored inline anchors, including those that render as composite link cards. */
export function raw_anchor_link_ranges(source: string, parsed_tree?: MarkdownTree) {
  if (! /<a(?=[\s>])/i.test(source))
    return []

  const tree = parsed_tree ?? editor_markdown_lang.language.parser.parse(source)
  const { tags } = scan_private_markup(source)
  const opening_tags: (typeof tags)[number][] = []
  const ranges: { from: number, to: number, inner_from: number, inner_to: number }[] = []

  for (const tag of tags) {
    if (tag.name !== 'a' || tag.malformed || tag.self_closing)
      continue
    if (! tag.closing) {
      opening_tags.push(tag)
      continue
    }
    const open = opening_tags.pop()
    if (! open || ! read_html_tag(source, open.from)?.attrs.some(([name]) => name === 'href'))
      continue

    const opening_parent = inline_parent(tree, open)
    const closing_parent = inline_parent(tree, tag)
    if (opening_parent && closing_parent && opening_parent.type === closing_parent.type
      && opening_parent.from === closing_parent.from && opening_parent.to === closing_parent.to) {
      ranges.push({ from: open.from, to: tag.to, inner_from: open.to, inner_to: tag.from })
    }
  }

  return ranges.sort((a, b) => a.from - b.from)
}
