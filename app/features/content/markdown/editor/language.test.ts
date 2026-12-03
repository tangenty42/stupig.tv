import { syntaxTree } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { classHighlighter, highlightTree } from '@lezer/highlight'
import { content_ref_changes, extract_attachment_names, rewrite_content_refs, strip_front_matter } from '@shared/content-markdown'
import { expect, it } from 'vitest'
import { create_story_markdown } from '~/features/content/markdown/render'
import { editor_markdown_lang } from './language'
import { build_diagnostics, story_lint_config } from './lint'

const metadata = '---\ntitle: 语法测试\ntime: 2026/11/02\n---\n\n'
const table = '[表格说明]\n| 分类 | 合并标题 ||\n| 名称 | 说明 | 文件 |\n| --- | :===: | ---: |\n| 一 | **中文😀** ||\n| ^^ | `a|b` | [自定义](att://old.txt?download=1#part) |\n\n| 二 | 转义\\|符号 | 正常 |'
const md = create_story_markdown({ story_id: () => 1, attachments: () => [{ file_name: 'old.txt', mime_type: 'text/plain', is_image: false, file_size: 1, version: 'v1', url: '/objects/file' }],
  stories: () => [], static_url: path => path, lqip_max_bytes: 1024, folder_card_openable: () => false })
const config = story_lint_config({ titleMaxLength: 100, labelMaxBytes: 100, descMaxBytes: 100, coverMaxBytes: 100, markdownMaxBytes: 10000 }, [], null,
  [{ file_name: 'old.txt', mime_type: 'text/plain', is_image: false, file_size: 1, version: 'v1', url: '/objects/file' }])

function parse(source: string) {
  const state = EditorState.create({ doc: source, extensions: [editor_markdown_lang] })
  // These assertions inspect mounted HTML nodes, which can finish after
  // CodeMirror's initial incremental parse budget.
  const tree = editor_markdown_lang.language.parser.parse(state.doc.toString())
  const nodes: { name: string, from: number, to: number, text: string }[] = []
  // Overlay languages are reached through resolveInner, not the outer cursor.
  const seen = new Set<string>()
  for (let pos = 0; pos <= state.doc.length; pos ++) {
    for (let node = tree.resolveInner(pos, 1); node; node = node.parent!) {
      const key = `${node.name}:${node.from}:${node.to}`
      if (! seen.has(key)) {
        seen.add(key)
        nodes.push({ name: node.name, from: node.from, to: node.to, text: state.sliceDoc(node.from, node.to) })
      }
    }
  }
  return { state, tree, nodes }
}

it('highlights the recovered fullwidth-punctuation pair at its source position in an HTML image caption', () => {
  const ordinary = '**队际交替、队内轮换**'
  const recovered = '**『团队协作』模式**'
  const caption = `<ul><li>前一项</li><li>回合制：回合轮转有 ${ordinary} 两个层次🔁，参考《币战·经典》的${recovered}</li><li>后一项</li></ul>`
  const body = `![${caption}](att://足球01.png)`
  const source = metadata + body
  const { nodes, tree } = parse(source)
  const spans = [ordinary, recovered].map((text) => {
    const from = source.indexOf(text)
    return { name: 'StrongEmphasis', from, to: from + text.length, text }
  })
  expect(nodes.filter(node => node.name === 'StrongEmphasis')).toEqual(spans)

  const highlighted: string[] = []
  highlightTree(tree, classHighlighter, (from, to, classes) => {
    if (classes.includes('tok-strong'))
      highlighted.push(source.slice(from, to))
  })
  expect(highlighted.join('')).toContain('『团队协作』模式')
  expect(md.render(body)).toContain('的<strong>『团队协作』模式</strong>')
})

it('keeps both layers of recovered triple emphasis and ordinary nesting inside HTML wrappers', () => {
  const body = '<div>\n前***『外 *里*』***后\n</div>'
  const { nodes } = parse(metadata + body)
  expect(nodes.filter(node => node.name === 'Emphasis' || node.name === 'StrongEmphasis').map(({ name, text }) => [name, text])).toEqual([
    ['Emphasis', '***『外 *里*』***'],
    ['StrongEmphasis', '**『外 *里*』**'],
    ['Emphasis', '*里*'],
  ])
  expect(md.render(body)).toContain('前<em><strong>『外 <em>里</em>』</strong></em>后')
})

it('recovers asterisk emphasis and strong emphasis within a Markdown link label', () => {
  const body = '[前*『斜体』* 后与前**『粗体』**后](att://old.txt)'
  const { nodes } = parse(metadata + body)
  expect(nodes.filter(node => node.name === 'Emphasis' || node.name === 'StrongEmphasis').map(({ name, text }) => [name, text])).toEqual([
    ['Emphasis', '*『斜体』*'],
    ['StrongEmphasis', '**『粗体』**'],
  ])
  expect(md.render(body)).toContain('前<em>『斜体』</em> 后与前<strong>『粗体』</strong>后')
})

it.each(['', '!'])('uses the same emphasis boundaries inside a direct label with prefix %j', (prefix) => {
  const label = '**『里』**'
  const body = `${prefix}[前${label}](/image.png)`
  expect(parse(metadata + body).nodes.filter(node => node.name === 'StrongEmphasis').map(node => node.text)).toEqual([label])
  expect(md.render(body, { images: [] })).toContain('<strong>『里』</strong>')
})

it.each([
  '[字**『里面』](/image.png)外**后',
  '![字**『里面』](/image.png)外**后',
  '前**『外面』[字**后](/image.png)',
  '前**『外面』![字**后](/image.png)',
])('keeps emphasis from crossing a direct link or image label in %s', (body) => {
  const { nodes } = parse(metadata + body)
  expect(nodes.some(node => node.name === 'Link' || node.name === 'Image')).toBe(true)
  expect(nodes.some(node => node.name === 'StrongEmphasis')).toBe(false)
  expect(md.render(body, { images: [] })).not.toContain('<strong>')
})

it('preserves the recovered range inside private and carousel spans nested in a caption', () => {
  const pair = '**『嵌套』**'
  const body = `![<good>前<carousel>中${pair}尾</carousel>后</good>](att://足球01.png)`
  const source = metadata + body
  const { nodes } = parse(source)
  const from = source.indexOf(pair)
  expect(nodes.filter(node => node.name === 'StrongEmphasis')).toEqual([
    { name: 'StrongEmphasis', from, to: from + pair.length, text: pair },
  ])
  expect(md.render(body)).toContain('中<strong>『嵌套』</strong>尾')
})

it('keeps ordinary delimiter partners and does not highlight syntax inside literal contexts', () => {
  const source = metadata + [
    '**保留**『原文』**',
    '前*『斜体』*后与前**『粗体』**后',
    '前**(半角)**后',
    '前_『下划线』_后',
    '前~~『删除线』~~后',
    String.raw`前\*\*『转义』\*\*后`,
    '`前**『代码』**后`',
    '<span title="前**『属性』**后">内容</span>',
    '[链接](https://example.com/**『地址』**)',
  ].join('\n\n')
  const { nodes } = parse(source)
  expect(nodes.filter(node => ['StrongEmphasis', 'Emphasis', 'Strikethrough'].includes(node.name)).map(node => node.text))
    .toEqual(['**保留**', '*后与前*'])
  expect(nodes.find(node => node.name === 'InlineCode')?.text).toBe('`前**『代码』**后`')
  expect(nodes.find(node => node.name === 'URL')?.text).toBe('https://example.com/**『地址』**')
})

it('keeps both links in the documented nested attachment label at their exact source positions', () => {
  const inner = '[<good>对的对的</good> 这期神了](att://刀剑神域_16.5章.txt)'
  const outer = `[${inner}](att://懒得编名字了.txt)`
  const prefix = `${metadata}😀前文`
  const { nodes } = parse(`${prefix}${outer}后文`)
  expect(nodes.filter(node => node.name === 'Link')).toEqual([
    { name: 'Link', text: outer, from: prefix.length, to: prefix.length + outer.length },
    { name: 'Link', text: inner, from: prefix.length + 1, to: prefix.length + 1 + inner.length },
  ])
  expect(nodes.filter(node => node.name === 'URL').map(node => node.text))
    .toEqual(['att://刀剑神域_16.5章.txt', 'att://懒得编名字了.txt'])
  expect(nodes.some(node => node.name === 'TagName' && node.text === 'good')).toBe(true)
})

it('groups a complex label and destination without mistaking other brackets for the label end', () => {
  const link = '[嵌[括号] `x[y]` <span title="x]">试</span> **粗**](https://example.com/a_(b) \'标题\')'
  const { nodes } = parse(`${metadata}前${link}后`)
  expect(nodes.find(node => node.name === 'Link')?.text).toBe(link)
  expect(nodes.find(node => node.name === 'InlineCode')?.text).toBe('`x[y]`')
  expect(nodes.find(node => node.name === 'StrongEmphasis')?.text).toBe('**粗**')
  expect(nodes.find(node => node.name === 'URL')?.text).toBe('https://example.com/a_(b)')
  expect(nodes.find(node => node.name === 'LinkTitle')?.text).toBe('\'标题\'')
})

it.each(['[图][id]', '[图][]', '[图]', '![图][id]', '![图][]', '![图]'])('leaves disabled reference syntax as prose: %s', (usage) => {
  const body = `😀 ${usage}\n\n[id]: /image.png\n[图]: /image.png`
  const { nodes } = parse(metadata + body)
  expect(nodes.filter(node => ['Link', 'Image', 'LinkReference', 'LinkLabel', 'URL'].includes(node.name))).toEqual([])
  const html = md.render(body, { images: [] })
  expect(html).toContain(usage)
  expect(html).toContain('[id]: /image.png')
  expect(html).not.toMatch(/<(?:a|img)\b/)
})

it('recognizes both Setext levels without turning metadata or separated rules into headings', () => {
  const source = `${metadata}一级 *标题*\n===\n\n二级标题\n---\n\n---\n\n正文\n`
  const { nodes, tree } = parse(source)
  expect(nodes.filter(node => node.name === 'FrontMatter')).toHaveLength(1)
  expect(nodes.filter(node => node.name.startsWith('SetextHeading')).map(node => node.text)).toEqual(['一级 *标题*\n===', '二级标题\n---'])
  expect(nodes.filter(node => node.name === 'HorizontalRule')).toHaveLength(1)
  const highlighted: string[] = []
  highlightTree(tree, classHighlighter, (from, to, classes) => {
    if (classes.includes('tok-heading'))
      highlighted.push(source.slice(from, to))
  })
  expect(highlighted.join('')).toContain('二级标题')
  expect(highlighted.join('')).not.toContain('time:')
  const html = md.render(strip_front_matter(source))
  expect(html).toMatch(/<h1\b[^>]*>一级 <em>标题<\/em><\/h1>/)
  expect(html).toMatch(/<h2\b[^>]*>二级标题<\/h2>/)
})

it.each([
  ['root', (body: string) => body, 2],
  ['blockquote', (body: string) => body.split('\n').map(line => `> ${line}`).join('\n'), 2],
  ['HTML wrapper', (body: string) => `<div>\n${body.replace('\n\n', '\n')}\n</div>`, 1],
  ['private wrapper', (body: string) => `<good>\n${body}\n</good>`, 2],
  ['private wrapper with opening text', (body: string) => `<good>开头文字\n\n${body}\n</good>`, 2],
])('shares extended table boundaries and inline syntax with the renderer in %s', (_name, wrap, bodies) => {
  const source = `${metadata + wrap(table)}\n\n正文\n`
  const { state, nodes } = parse(source)
  expect(nodes.filter(node => node.name === 'Table')).toHaveLength(1)
  expect(nodes.filter(node => node.name === 'TableHeader')).toHaveLength(2)
  expect(nodes.filter(node => node.name === 'TableRow')).toHaveLength(3)
  expect(nodes.find(node => node.name === 'TableCaption')?.text).toContain('表格说明')
  expect(nodes.find(node => node.name === 'InlineCode')?.text).toBe('`a|b`')
  expect(nodes.find(node => node.name === 'Link')?.text).toBe('[自定义](att://old.txt?download=1#part)')
  expect(nodes.find(node => node.name === 'Table')?.text).not.toContain('正文')
  const html = md.render(strip_front_matter(source))
  expect(html).toContain('<table')
  expect(html).toContain('colspan="2"')
  expect(html).toContain('rowspan="2"')
  expect(html.match(/<tbody\b/g)).toHaveLength(bodies)
  expect(html).toContain('表格说明')
  const diagnostics = build_diagnostics(source, state.doc, config)
  expect(diagnostics.filter(item => item.severity === 'error' || item.source?.startsWith('MD05'))).toEqual([])
  const next = rewrite_content_refs(source, [{ attachments: [{ from: 'old.txt', to: 'new.txt' }] }])
  expect(next).toBe(source.replace('att://old.txt?', 'att://new.txt?'))
  const changes = content_ref_changes(source, next)
  expect(state.update({ changes }).state.doc.toString()).toBe(next)
})

it('keeps code and raw HTML outside the table grammar', () => {
  for (const body of [`\`\`\`md\n${table}\n\`\`\``, `<pre>\n${table}\n</pre>`, '<!--\n| a | b |\n| - | - |\n-->']) {
    const source = metadata + body
    expect(parse(source).nodes.filter(node => node.name === 'Table')).toEqual([])
    expect(md.render(strip_front_matter(source))).not.toContain('<table')
  }
  const raw = `${metadata}<table><tr><td>\n普通文字\n---\n</td></tr></table>`
  expect(parse(raw).nodes.some(node => node.name.startsWith('SetextHeading'))).toBe(false)
  expect(md.render(strip_front_matter(raw))).not.toContain('<h2')
})

it.each([
  '> 嵌套标题\n> ---',
  '<div>\n嵌套标题\n---\n</div>',
  '<good>\n嵌套标题\n---\n</good>',
])('recognizes nested Setext headings using the same container boundary: %s', (body) => {
  expect(parse(metadata + body).nodes.filter(node => node.name === 'SetextHeading2')).toHaveLength(1)
  expect(md.render(body)).toMatch(/<h2\b[^>]*>嵌套标题<\/h2>/)
})

it('does not diagnose valid column spans as malformed ordinary tables', () => {
  const source = `${metadata}| A | B | C |\n| --- | --- | --- |\n| joined || [说明](att://old.txt) |\n`
  const { state, nodes } = parse(source)
  expect(nodes.filter(node => node.name === 'Table')).toHaveLength(1)
  expect(md.render(strip_front_matter(source))).toContain('colspan="2"')
  expect(build_diagnostics(source, state.doc, config).filter(item => item.source === 'MD056')).toEqual([])
})

it('keeps carousel delimiters separate from the Markdown they enclose', () => {
  const items = '前文\n<carousel title="a > b">\n[**说明**](att://old.txt) ![caption](att://old.txt)\n\n[](att://old.txt)\n</carousel>\n后文'
  const fenced = ['```md', '<carousel>', '[](att://old.txt)', '</carousel>', '```'].join('\n')
  const { nodes } = parse(`${metadata + items}\n\n${fenced}`)
  expect(nodes.filter(node => node.name === 'CarouselMark').map(node => node.text)).toEqual(['<carousel title="a > b">', '</carousel>'])
  expect(nodes.some(node => node.name === 'Link' && node.text === '[**说明**](att://old.txt)')).toBe(true)
  expect(nodes.some(node => node.name === 'Image' && node.text === '![caption](att://old.txt)')).toBe(true)
  expect(nodes.filter(node => node.name === 'Paragraph').map(node => node.text)).toEqual(expect.arrayContaining(['前文', '后文']))
})

it('highlights an attributed tag and inline Markdown without creating a new paragraph', () => {
  const body = '前文 <carousel title="a > b">**说明** [链接](att://old.txt)</carousel> 后文'
  const { nodes } = parse(metadata + body)
  expect(nodes.filter(node => node.name === 'Paragraph').map(node => node.text)).toContain(body)
  expect(nodes.some(node => node.name === 'TagName' && node.text === 'carousel')).toBe(true)
  expect(nodes.some(node => node.name === 'AttributeName' && node.text === 'title')).toBe(true)
  expect(nodes.some(node => node.name === 'StrongEmphasis' && node.text === '**说明**')).toBe(true)
  expect(nodes.some(node => node.name === 'Link' && node.text === '[链接](att://old.txt)')).toBe(true)
})

it('recognizes ordinary tables after prose and captions after the final row', () => {
  const body = '说明\n| A | B |\n| --- | --- |\n| 一 | 二 |\n[尾部说明][table-id]\n\n正文'
  const source = metadata + body
  const { nodes } = parse(source)
  expect(nodes.filter(node => node.name === 'Table')).toHaveLength(1)
  expect(nodes.find(node => node.name === 'TableCaption')?.text).toBe('[尾部说明][table-id]')
  expect(md.render(body)).toContain('<caption')
})

it.each([false, true])('keeps prose separate from multirow table headers without a blank line (quote=%s)', (quote) => {
  const body = `前文 **粗体**\n${table}`
  const source = metadata + (quote ? body.split('\n').map(line => `> ${line}`).join('\n') : body)
  const { nodes } = parse(source)
  expect(nodes.filter(node => node.name === 'Table')).toHaveLength(1)
  expect(nodes.filter(node => node.name === 'TableHeader')).toHaveLength(2)
  expect(nodes.find(node => node.name === 'Table')?.text).not.toContain('前文')
  expect(nodes.find(node => node.name === 'Paragraph')?.text).toBe('前文 **粗体**')
  expect(md.render(strip_front_matter(source))).toContain('<table')
})

it.each([
  '<good>[说明](att://old.txt?q=1#x)</good>',
  '前文 <good>[说明](att://old.txt?q=1#x)</good> 后文',
  '<good>\n\n[说明](att://old.txt?q=1#x)\n\n</good>',
  '<good>\n\n<good>[说明](att://old.txt?q=1#x)</good>\n\n</good>',
])('keeps direct attachment links and rewrites inside private content: %s', (body) => {
  const source = metadata + body
  expect(extract_attachment_names(source)).toContain('old.txt')
  const next = rewrite_content_refs(source, [{ attachments: [{ from: 'old.txt', to: 'new.txt' }] }])
  expect(next).toBe(source.replace('att://old.txt?', 'att://new.txt?'))
})

it('invalidates table/header boundaries on edits and preserves UTF-16 link positions', () => {
  const before = `${metadata}| A | B |\n| --- | --- |\n| 😀 | [说明](att://old.txt?q=1#x) |\n\n尾声\n---`
  const { state, nodes } = parse(before)
  const link = nodes.find(node => node.name === 'Link')!
  expect(state.sliceDoc(link.from, link.to)).toBe('[说明](att://old.txt?q=1#x)')
  const from = before.indexOf('| --- | --- |')
  const broken = state.update({ changes: { from, to: from + 13, insert: '| bad | bad |' } }).state
  expect(syntaxTree(broken).toString()).not.toContain('Table(')
  const repaired = broken.update({ changes: { from, to: from + 13, insert: '| --- | --- |' } }).state
  expect(syntaxTree(repaired).toString()).toContain('Table(')
  expect(syntaxTree(repaired).toString()).toContain('SetextHeading2')
})
