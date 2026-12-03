import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- The standalone package runs these tests with Node.
import { test } from 'node:test'
import { parseArchive, publicArchive } from './core.ts'
import { parseArchiveForEditor } from './editor-archive.ts'
import { planArchiveFormat } from './format-fixes.ts'

const header = '---\ntitle: 保存格式\n---\n'
const attachment = `<file-card src="att://O'Neil 点名 [终稿]@赛后.txt" />`

test('formats other lines while preserving same-line suppressions across formatting rounds', () => {
  const source = `---\ntitle: 保存格式\nlabels:\n- 示例 # suppress: W03\n---\n裸一\n裸二\n\n裸文字<!-- suppress: W30 -->\n\n<p>🚀 <strong>保留</strong> 🚀<!-- suppress: W28 --></p>  \n\n<p>🚀 <strong>修复</strong> 🚀</p>\n`
  const expected = source
    .replace('裸一\n裸二', '<p>\n  裸一\n  裸二\n</p>')
    .replace('</p>  \n', '</p>\n')
    .replace('🚀 <strong>修复</strong> 🚀', '🚀<strong>修复</strong>🚀')
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, expected)
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
  assert.equal(planArchiveFormat(source, parseArchive(source)).source, expected.replace('<p>\n  裸一\n  裸二\n</p>', '裸一\n裸二'))
})

test('does not reindent a suppressed YAML item through another item’s fix', () => {
  const source = '---\ntitle: 保存格式\nlabels:\n- 一\n- 二 # suppress: W03\n---\n<p>正文</p>'
  assert.equal(planArchiveFormat(source).source, source)
})

test('does not move a suppress comment away from its warning when splitting tag lines', () => {
  const source = `${header}<!-- suppress: W29 --><p>甲  乙\n丙\n</p>\n\n<p>丁  戊</p>`
  assert.equal(planArchiveFormat(source).source, source.replace('丁  戊', '丁 戊'))
})

test('trims continuous spaces next to comments at block and document boundaries', () => {
  const cases = [
    '<p><link-card src="content://111" /></p>   <!-- suppress: W11 -->',
    '<p>甲   <!--  注释  --></p>',
    '<!--  注释  -->   <p>甲</p>',
    '<!-- 甲 -->   <!-- 乙 -->',
  ]
  for (const body of cases) {
    const source = header + body
    const issues = parseArchiveForEditor(source).diagnostics.filter(issue => issue.code === 'W29')
    const from = source.indexOf('   ') + 1
    assert.deepEqual(issues.map(({ from, to }) => [from, to]), [[from, from + 2]], body)
    const expected = header + body.replace('   ', ' ')
    assert.equal(planArchiveFormat(source).source, expected)
    assert.equal(planArchiveFormat(expected).fixes, 0)
  }
})

test('keeps comment indentation and prose separators and uses W18 for actual line tails', () => {
  const source = `${header}<blockquote>\n  <!-- 注释  内容 -->\n  <p>甲 <!--\n注释 -->乙</p>\n</blockquote>\n\n<!-- 尾注释 -->   \n`
  const { diagnostics } = parseArchiveForEditor(source)
  assert.deepEqual(diagnostics.filter(({ code }) => code === 'W18' || code === 'W29').map(({ code }) => code), ['W18'])
})

test('collapses consecutive ordinary blank lines and preserves literal blank rows', () => {
  const frontMatter = '---\n\n\ntitle: 保存格式\ndesc: |\n  甲\n\n\n  乙\n---\n'
  const code = '<pre><code>\n  one\n\n\n  two\n</code></pre>'
  const comment = '<!-- 甲\n\n\n乙 -->'
  const attribute = '<p title="甲\n\n\n乙">正文</p>'
  const ending = '<p>下一段</p>'
  for (const newline of ['\n', '\r\n']) {
    const source = `${frontMatter}${code}\n\n\n${comment}\n\n \t\n\n${attribute}\n\n\n${ending}\n\n\n`.replaceAll('\n', newline)
    const expected = `${frontMatter.replace('---\n\n\n', '---\n\n')}${code}\n\n${comment}\n\n${attribute}\n\n${ending}\n\n`.replaceAll('\n', newline)
    const plan = planArchiveFormat(source)
    assert.equal(plan.valid, true)
    assert.equal(plan.source, expected)
    assert.equal(planArchiveFormat(plan.source).fixes, 0)
  }
})

test('wraps bare prose and a standalone card by physical paragraphs without changing CRLF', () => {
  const body = `先看 <strong>说明</strong>。\n这行还是同一段。\n\n${attachment}\n\n接着练习。 &amp; &nbsp;`
  const source = (header + body).replaceAll('\n', '\r\n')
  const expected = `${header}<p>\n  先看 <strong>说明</strong>。\n  这行还是同一段。\n</p>\n\n<p>${attachment}</p>\n\n<p>接着练习。&amp; &nbsp;</p>`.replaceAll('\n', '\r\n')
  const parsed = parseArchiveForEditor(source)
  assert.equal(parsed.diagnostics.filter(issue => 'wrapParagraph' in issue && issue.severity === 'warning').length, 3)
  const plan = planArchiveFormat(source, parsed)
  assert.equal(plan.valid, true)
  assert.equal(plan.source, expected)
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('wraps paragraphs made only of empty inline tags', () => {
  const link = '<a href="#112"></a>'
  const span = '<span></span>'
  const source = `${header}${link}\n\n${span}`
  const plan = planArchiveFormat(source)
  assert.equal(plan.valid, true)
  assert.equal(plan.source, `${header}<p>${link}</p>\n\n<p>${span}</p>`)

  const formatted = parseArchiveForEditor(plan.source)
  assert.equal(formatted.diagnostics.some(({ code }) => code === 'W30'), false)
  assert.equal(planArchiveFormat(plan.source, formatted).fixes, 0)
})

test('does not relocate comments or disclose private content while wrapping prose', () => {
  const source = `${header}公开 <!-- 内部\n\n注释 -->内容 <good>仅自己可见</good>。\n\n<good>独占一行的机密</good>`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, `${header}<p>\n  公开 <!-- 内部\n\n注释 -->内容 <good>仅自己可见</good>。\n</p>\n\n<p><good>独占一行的机密</good></p>`)
  const projected = publicArchive(parseArchive(plan.source))
  assert.ok(projected)
  const json = JSON.stringify(projected.nodes)
  assert.doesNotMatch(json, /仅自己可见|独占一行的机密/u)
  assert.match(json, /公开/u)
})

test('compacts a one-line good after inserting its outer paragraph', () => {
  const source = `${header}<good>\n  一行机密\n</good>`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, `${header}<p><good>一行机密</good></p>`)
  assert.deepEqual(parseArchiveForEditor(plan.source).diagnostics, [])
})

test('formats YAML line tails outside multiline scalar text without changing the description', () => {
  const source = '---\ntitle: 档案 # 摘要  \ndesc: |-\n  保留  \n  ---\n  下一行\n---\n<p>甲  乙</p>'
  const archive = parseArchive(source)
  assert.equal(archive.meta?.desc, '保留  \n---\n下一行')
  const trailingSpaces = archive.diagnostics.filter(issue => issue.message === '行尾有多余空白')
  assert.deepEqual(trailingSpaces.map(issue => issue.from), [source.indexOf('  \n')])
  const plan = planArchiveFormat(source, archive)
  assert.equal(plan.source, source.replace('摘要  ', '摘要').replace('甲  乙', '甲 乙'))
  assert.equal(parseArchive(plan.source).meta?.desc, archive.meta?.desc)
})

test('trims YAML inline comment gaps while preserving scalar text, indentation and suppressions', () => {
  const source = [
    '\uFEFF---',
    'title: 新建档案   #  111',
    '  # 单独一行',
    'labels:',
    '  - "标签   # 原文" \t  # 标签说明',
    '  - /NPC   # suppress: W29',
    'desc: |-    # 说明',
    '  保留   # 字面内容',
    '---',
    '<p>正文</p>',
  ].join('\r\n')
  const archive = parseArchiveForEditor(source)
  const issues = archive.diagnostics.filter(({ code }) => code === 'W29')
  assert.deepEqual(issues.map(({ from, to }) => source.slice(from, to + 1)), [
    '  #',
    '\t  #',
    '  #',
    '   #',
  ])
  const expected = source
    .replace('新建档案   #', '新建档案 #')
    .replace('" \t  # 标签说明', '" # 标签说明')
    .replace('|-    #', '|- #')
  const plan = planArchiveFormat(source, archive)
  assert.equal(plan.source, expected)
  assert.deepEqual(parseArchive(expected).meta, archive.meta)
  assert.equal(planArchiveFormat(expected).fixes, 0)
})

test('fixes YAML label indentation for the entire list together', () => {
  const source = `---\ntitle: 档案\nlabels:\n- 现场 记录 # 标签注释  \n- /置顶\n---\n<p>正文</p>`
  const result = planArchiveFormat(source)
  assert.equal(result.source, source.replaceAll('\n- ', '\n  - ').replace('标签注释  ', '标签注释'))
  const archive = parseArchive(result.source)
  assert.deepEqual(archive.meta?.labels, ['现场 记录', '/置顶'])
  assert.deepEqual(archive.diagnostics, [])
})

test('fixes prose and card boundaries together while retaining references, comments and code', () => {
  const source = `${header}<p>甲  乙 ， 丙${attachment}丁 <code> x  y </code><!-- keep  me --></p>`
  const expected = `${header}<p>甲 乙，丙 ${attachment} 丁 <code> x  y </code><!-- keep  me --></p>`
  const plan = planArchiveFormat(source)
  assert.equal(plan.valid, true)
  assert.equal(plan.fixes, 5)
  assert.equal(plan.source, expected)
  assert.equal(plan.rounds.length, 1)
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('keeps one real carousel gap and does not touch entity spaces', () => {
  const source = `${header}<carousel>甲。   ${attachment} ，乙&nbsp;。</carousel>`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, `${header}<carousel>甲。 ${attachment} ，乙&nbsp;。</carousel>`)
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('removes extra spaces beside emoji and keeps required separators intact', () => {
  const cases = [
    ['<p>🚀 <strong>示例</strong> 🚀 文字</p>', '<p>🚀<strong>示例</strong>🚀文字</p>'],
    ['<p>👩&#x1f3fd;&#x200d;🚀 \t<em>词</em> &#x1f1e8;&#x1f1f3;</p>', '<p>👩&#x1f3fd;&#x200d;🚀<em>词</em>&#x1f1e8;&#x1f1f3;</p>'],
    ['<p>👩  🏽，🇨  🇺🇸</p>', '<p>👩 🏽，🇨 🇺🇸</p>'],
    ['<p>&#x1f680 A，&#x1f680; A</p>', '<p>&#x1f680 A，&#x1f680;A</p>'],
    [`<carousel>🚀  ${attachment}  🚀</carousel>`, `<carousel>🚀 ${attachment} 🚀</carousel>`],
  ] as const
  for (const [body, expected] of cases) {
    const source = header + body
    const plan = planArchiveFormat(source)
    assert.equal(plan.source, header + expected)
    assert.equal(planArchiveFormat(plan.source).fixes, 0)
  }
})

test('trims terminal carousel padding before enclosing closing tags', () => {
  const source = `${header}<p><image-card src="att://封面.png"><carousel>${attachment} 图注 \t</carousel></image-card></p>\n\n<p><span>保留</span> 间距</p>`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, source.replace(' \t</carousel>', '</carousel>'))
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('cleans inline tag edges only when the surrounding text keeps its separation', () => {
  const cases = [
    ['<p><strong>词 </strong></p>', '<p><strong>词</strong></p>'],
    ['<p><span>one </span>two</p>', '<p><span>one </span>two</p>'],
    ['<p><span>one </span> two</p>', '<p><span>one</span> two</p>'],
    ['<p>one <span> two </span> three</p>', '<p>one <span>two</span> three</p>'],
    ['<p>one<span> </span>two</p>', '<p>one<span> </span>two</p>'],
    ['<p><span>one </span><br>two</p>', '<p><span>one</span><br>two</p>'],
  ] as const
  for (const [body, expected] of cases)
    assert.equal(planArchiveFormat(header + body).source, header + expected)
})

test('moves required padding outside inline tags across many paragraphs in one save', () => {
  const source = `${header}${'<p><em>one </em>two</p>\n\n'.repeat(40)}<p><strong>词 </strong></p>`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, source.replaceAll('one </em>two', 'one</em> two').replace('词 ', '词'))
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('preserves meaningful padding in custom styling, quotations and media captions', () => {
  const examples = [
    '<p class="whitespace-pre"><strong>one </strong></p>',
    '<p><q>one </q></p>',
    '<p><image-card src="att://封面.png"><span>one </span><span>two</span></image-card></p>',
  ]
  for (const body of examples)
    assert.equal(planArchiveFormat(header + body).source, header + body)
})

test('keeps authored scripts tight and still fixes extra whitespace around exempt tags', () => {
  const source = `${header}<p>前<span>词</span>后，H<sub><i>2</i></sub>O，<code>x</code><sup>2</sup>。甲  <span>乙</span>  丙，H  <sub>2</sub>  O</p>`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, source.replaceAll('  ', ' '))
  assert.deepEqual(parseArchiveForEditor(plan.source).diagnostics, [])
})

test('keeps required gaps before inner quotes and removes excess space next to outer punctuation', () => {
  const source = `${header}<p>前<strong>（词）</strong>后，  <i>字</i>  。后<code>x  y</code>后</p>`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, `${header}<p>前 <strong>（词）</strong> 后，<i>字</i>。后 <code>x  y</code> 后</p>`)
  assert.deepEqual(parseArchiveForEditor(plan.source).diagnostics, [])
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('preserves the fallback media text separator after a private child is redacted', () => {
  const source = `${header}<image-card src="att://封面.png"><p>one </p><good> two</good>。three</image-card>`
  assert.equal(planArchiveFormat(source).source, source.replace('<good> two', '<good>two'))
})

test('trims inline tag padding in carousel prose while preserving item gaps', () => {
  const source = `${header}<carousel>${attachment} <strong> 图注 </strong> ${attachment} </carousel>`
  assert.equal(planArchiveFormat(source).source, `${header}<carousel>${attachment} <strong>图注</strong> ${attachment}</carousel>`)
})

test('keeps literal content when a mixed batch also contains safe prose edits', () => {
  const source = `${header}<good>\n  <pre><code>\n    甲  \n    丁\n  </code></pre>\n</good>\n\n<p>乙  丙</p>`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, source.replace('乙  丙', '乙 丙'))
  assert.equal(plan.fixes, 1)
})

test('resolves overlapping tag layout and padding warnings without converting CRLF', () => {
  const source = `${header}<good>  <p>  甲</p>  \n</good>`.replaceAll('\n', '\r\n')
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, `${header}<good><p>甲</p></good>`.replaceAll('\n', '\r\n'))
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('moves both tags off multiline prose and code in one save', () => {
  const prose = '<p>甲\n  <strong>乙</strong>\n  丙</p>'
  const code = '<pre><code>一\n  二</code></pre>'
  const source = `${header}${prose}\n\n${code}`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, `${header}<p>\n  甲\n  <strong>乙</strong>\n  丙\n</p>\n\n<pre><code>\n  一\n    二\n</code></pre>`)
  assert.deepEqual(publicArchive(parseArchive(`${header}${code}`))?.nodes,
    publicArchive(parseArchive(`${header}<pre><code>\n  一\n    二\n</code></pre>`))?.nodes)
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('compacts a one-line code block using its rendered indentation and original entities', () => {
  const examples = [
    ['<pre><code>\n  111\n</code></pre>', '<pre><code>111</code></pre>'],
    ['<pre>\n    &lt;a&gt; \t\n</pre>', '<pre>  &lt;a&gt; \t</pre>'],
    ['<pre>\n  <code title="说明">\n    \t&lt;a&gt; \n  </code>\n</pre>', '<pre><code title="说明">\t&lt;a&gt; </code></pre>'],
    ['<pre><code>\n    &#32;111\n  </code>\n</pre>', '<pre><code>  &#32;111</code></pre>'],
  ] as const
  for (const [body, expected] of examples) {
    const source = (header + body).replaceAll('\n', '\r\n')
    const plan = planArchiveFormat(source)
    assert.equal(plan.source, header.replaceAll('\n', '\r\n') + expected)
    assert.equal(plan.fixes, 1)
    assert.equal(planArchiveFormat(plan.source).fixes, 0)
  }
})

test('repairs asymmetric and misaligned code by preserving the exact projected text', () => {
  const cases = [
    ['<pre><code>\n  111</code></pre>', '<pre><code>\n\n    111\n</code></pre>'],
    ['<pre><code>111\n</code></pre>', '<pre><code>\n  111\n\n</code></pre>'],
    ['<pre><code>\n 111\n</code></pre>', '<pre><code>\n\n   111\n\n</code></pre>'],
    ['<pre><code>\n  111\n  </code></pre>', '<pre><code>\n\n    111\n    \n</code></pre>'],
    ['<pre>\n  &lt;x&gt; \t</pre>', '<pre>\n\n    &lt;x&gt; \t\n</pre>'],
    ['<section>\n  <pre><code>\n    111</code></pre>\n</section>', '<section>\n  <pre><code>\n\n        111\n  </code></pre>\n</section>'],
    ['<section><pre><code>\n  111</code></pre></section>', '<section><pre><code>\n\n    111\n</code></pre></section>'],
  ] as const
  for (const [body, expected] of cases) {
    const source = (header + body).replaceAll('\n', '\r\n')
    const plan = planArchiveFormat(source)
    assert.equal(plan.source, (header + expected).replaceAll('\n', '\r\n'))
    assert.deepEqual(publicArchive(parseArchive(plan.source))?.nodes, publicArchive(parseArchive(source))?.nodes)
    assert.equal(planArchiveFormat(plan.source).fixes, 0)
  }
})

test('keeps extra blank lines and code whose split wrappers, comments or classes carry layout', () => {
  for (const body of [
    '<pre><code>\n\n  111\n</code></pre>',
    '<pre class="whitespace-pre"><code>\n  111\n</code></pre>',
    '<pre>\n  <code>\n    111</code>\n</pre>',
    '<pre><code>\n  111<!-- note --></code></pre>',
  ]) {
    assert.equal(planArchiveFormat(header + body).source, header + body)
  }
})

test('keeps visible inline spaces and moves neighboring comments off multiline tags', () => {
  const source = `${header}<p>x<span>\n  y\n</span>z</p>\n\n<p>one\ntwo</p><!-- note -->`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, `${header}<p>x<span> y </span>z</p>\n\n<p>\n  one\n  two\n</p>\n<!-- note -->`)
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('splits multiline inline tags at existing word separators and keeps attached text attached', () => {
  const source = `${header}<p>x <strong>one\ntwo</strong> y</p>\n\n<p>甲<span>一\n二</span>乙</p>`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, `${header}<p>\n  x\n  <strong>\n    one\n    two\n  </strong>\n  y\n</p>\n\n<p>\n  甲<span>一\n  二</span>乙\n</p>`)
  const issues = parseArchiveForEditor(plan.source).diagnostics
  assert.deepEqual(issues.map(issue => issue.message), ['<span> 的多行内容须与首尾标签分行'])
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('wraps contiguous card-only rows, fixes tag syntax and separates surrounding blocks in one save', () => {
  for (const newline of ['\n', '\r\n']) {
    const blocks = ['<file-card src="att://记录.txt"/> <image-card src="att://图.png" />', '<good>机密</good>', '<p>正文</p>', '<carousel>轮播</carousel>']
    const source = header.replaceAll('\n', newline) + blocks.join(newline)
    const expected = `${header}<p>\n  ${blocks[0]!.replace('"/>', '" />')}\n  ${blocks[1]}\n</p>\n\n${blocks[2]}\n\n${blocks[3]}`.replaceAll('\n', newline)
    const plan = planArchiveFormat(source)
    assert.equal(plan.source, expected)
    assert.deepEqual(parseArchiveForEditor(plan.source).diagnostics, [])
    assert.equal(planArchiveFormat(plan.source).fixes, 0)
  }
})

test('compacts empty card slots and keeps their authored attributes', () => {
  const cards = [
    ['file-card', 'att://说明.txt', ''],
    ['link-card', 'https://example.com', ' \t'],
    ['story-card', 'content://相关档案', ' \t'],
    ['image-card', '/图.png', '\r\n'],
    ['iframe-card', 'https://player.bilibili.com/player.html', '\f'],
  ] as const
  const prefix = header.replaceAll('\n', '\r\n')
  const source = prefix + cards.map(([tag, src, padding]) => `<${tag} src="${src}" title="保留  两格" >${padding}</${tag}>`).join('\r\n\r\n')
  const expected = prefix + cards.map(([tag, src]) => `<p><${tag} src="${src}" title="保留  两格" /></p>`).join('\r\n\r\n')
  const archive = parseArchiveForEditor(source)
  assert.deepEqual(archive.diagnostics.filter(issue => 'compactCardSlot' in issue).map(issue => issue.message),
    cards.map(([tag]) => `<${tag}> 的插槽为空，请使用自闭合写法`))
  const plan = planArchiveFormat(source, archive)
  assert.equal(plan.valid, true)
  assert.equal(plan.source, expected)
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('preserves comments, entities, private captions and literal code in paired card slots', () => {
  const cards = ['<file-card src="att://说明.txt"><good>私人图注</good></file-card>', '<image-card src="/图.png"><!-- 保留 --></image-card>', '<link-card src="https://example.com">&nbsp;</link-card>', '<story-card src="content://相关档案"><good>私人图注</good></story-card>']
  const literal = '<p><code><image-card src="/字面.png"></image-card></code></p>'
  const source = header + [... cards, literal].join('\n\n')
  const archive = parseArchiveForEditor(source)
  assert.equal(archive.structureValid, true)
  assert.ok(archive.diagnostics.every(issue => ! ('compactCardSlot' in issue)))
  assert.equal(planArchiveFormat(source, archive).source, header + [... cards.map(card => `<p>${card}</p>`), literal].join('\n\n'))
})

test('leaves containers with block content and compact card placements unwrapped', () => {
  const body = [
    '<good><p>机密段落</p></good>',
    '<file-card src="att://说明.txt"><p>附件图注</p></file-card>',
    '<carousel><image-card src="/图.png" /> <good>轮播项</good></carousel>',
    '<ul><li><file-card src="att://说明.txt" /></li></ul>',
  ].join('\n\n')
  const source = header + body
  assert.deepEqual(parseArchiveForEditor(source).diagnostics, [])
  assert.deepEqual(planArchiveFormat(source), { source, rounds: [], fixes: 0, valid: true })
})

test('uses one break for compact siblings and retains the intervening comment', () => {
  const source = `${header}<ul><li>甲</li><li>乙</li></ul>\n\n<table><tr><td>丙</td><!-- 注释\n内部 --><th>丁</th></tr></table>`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, `${header}<ul>\n  <li>甲</li>\n  <li>乙</li>\n</ul>\n\n<table><tr>\n  <td>丙</td><!-- 注释\n内部 -->\n  <th>丁</th>\n</tr></table>`)
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('leaves layout-sensitive gaps alone while fixing ordinary adjacent blocks', () => {
  const carousel = '<carousel><blockquote><p>甲</p></blockquote><blockquote><p>乙</p></blockquote></carousel>'
  const inline = '<p>丙</p><carousel>轮播</carousel><p>丁</p>'
  const styled = '<div class="whitespace-pre">\n  <p>戊</p>\n  <p>己</p>\n</div>'
  const source = `${header}${carousel}\n${inline}\n\n${styled}`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, `${header}${carousel}\n\n${inline}\n\n${styled}`)
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('does not join a non-terminated entity with a following hex digit', () => {
  const source = `${header}<p>&#x3002 A  B &#x3002; C</p>`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, `${header}<p>&#x3002 A B&#x3002;C</p>`)
  assert.equal(plan.fixes, 3)
})

test('keeps the private subtree redacted and refuses to format mismatched boundaries', () => {
  const source = `${header}<p>甲<good>乙  丙</good>丁</p>`
  const plan = planArchiveFormat(source, parseArchive(source))
  assert.equal(plan.source, `${header}<p>甲 <good>乙 丙</good> 丁</p>`)
  const [paragraph] = publicArchive(parseArchive(plan.source))!.nodes
  assert.equal(paragraph?.type, 'element')
  if (paragraph?.type === 'element') {
    assert.deepEqual(paragraph.children, [
      { type: 'text', text: '甲 ' },
      { type: 'redacted' },
      { type: 'text', text: ' 丁' },
    ])
  }

  const malformed = `${header}<p>甲  乙</p><good>机密</p>`
  assert.deepEqual(planArchiveFormat(malformed), { source: malformed, rounds: [], fixes: 0, valid: false })
})
