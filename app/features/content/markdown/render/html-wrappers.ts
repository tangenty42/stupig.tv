import type { StoryMarkdownPlugin } from './types'
import { dedent_html_inner, split_html_wrappers } from '@shared/content-markdown-syntax'

import { html_no_markdown_tags, html_table_tags } from '~/features/content/markdown/html'
import { consume_inline_tokens, render_html_anchor } from './link-cards'
import { render_nested_markdown } from './source-anchor'

const anchor_open = /^<a(?=[\s>])/i
const anchor_close = /^<\/a\s*>$/i

export const html_wrappers_plugin: StoryMarkdownPlugin = (md, ctx) => {
  const default_html_inline_rule = md.renderer.rules.html_inline ?? ((tokens, idx) => tokens[idx]!.content)
  md.renderer.rules.html_inline = (tokens, idx, options, env, self) => {
    const open = tokens[idx]!.content
    if (anchor_open.test(open) && ! open.endsWith('/>')) {
      let depth = 1
      for (let end = idx + 1; end < tokens.length; end ++) {
        const token = tokens[end]!
        if (token.type !== 'html_inline')
          continue
        if (anchor_open.test(token.content) && ! token.content.endsWith('/>'))
          depth ++
        if (anchor_close.test(token.content) && -- depth === 0) {
          const close = token.content
          const body = self.renderInline(tokens.slice(idx + 1, end), options, env)
          consume_inline_tokens(tokens, idx + 1, end + 1)
          return render_html_anchor(open, body, close)
        }
      }
    }
    return default_html_inline_rule(tokens, idx, options, env, self)
  }

  const default_html_block_rule = md.renderer.rules.html_block
    ?? ((tokens, idx) => tokens[idx]!.content)
  md.renderer.rules.html_block = (tokens, idx, options, env, self) => {
    const token = tokens[idx]!
    const chunks = split_html_wrappers(token.content)
    if (! chunks) {
      return default_html_block_rule(tokens, idx, options, env, self)
    }
    const line = token.attrGet('data-line')
    const line_attr = line === null ? '' : ` data-line="${line}"`
    return `${chunks.map((chunk) => {
      if (! chunk.closed || html_no_markdown_tags.has(chunk.tag) || html_table_tags.has(chunk.tag)) {
        return chunk.source
      }
      // Reuse the same env so nested markdown (images, cards) feeds the
      // preview lightbox through the shared images array.
      const inner_html = render_nested_markdown(md, ctx, dedent_html_inner(chunk.inner), env)
      if (chunk.tag === 'a')
        return render_html_anchor(`<a${chunk.attrs}${line_attr}>`, inner_html, '</a>', 'div')
      return `<${chunk.tag}${chunk.attrs}${line_attr}>${inner_html}</${chunk.tag}>`
    }).join('\n')}\n`
  }
}
