import type { StoryMarkdownPlugin } from './types'

export const code_blocks_plugin: StoryMarkdownPlugin = (md) => {
  md.renderer.rules.fence = (tokens, idx) => {
    const token = tokens[idx]!
    const info = token.info ? md.utils.unescapeAll(token.info).trim() : ''
    const lang_name = info ? md.utils.escapeHtml(info.split(/\s+/g)[0] ?? '') : ''
    const lang_class = lang_name ? ` class="language-${lang_name}"` : ''
    const line = token.attrGet('data-line')
    const line_attr = line === null ? '' : ` data-line="${line}"`
    return `<pre class="code-block-frame"${line_attr}><span class="code-scroll"><code${lang_class}>${md.utils.escapeHtml(token.content)}</code></span></pre>\n`
  }

  md.renderer.rules.code_block = md.renderer.rules.fence
}
