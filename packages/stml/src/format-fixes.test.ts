import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- The standalone package runs these tests with Node.
import { test } from 'node:test'
import { parseArchive, publicArchive } from './core.ts'
import { parseArchiveForEditor } from './editor-archive.ts'
import { planArchiveFormat } from './format-fixes.ts'
import { formatLayoutKey } from './format-layout.ts'

const header = '---\ntitle: 保存格式\n---\n\n'
const attachment = `<file-card src="att://O'Neil 点名 [终稿]@赛后.txt" />`

test('formats other lines while preserving same-line suppressions across formatting rounds', () => {
  const source = `---\ntitle: 保存格式\nlabels:\n- 示例 # suppress: SW02\n---\n\n裸一\n裸二\n\n裸文字<!-- suppress: W30 -->\n\n<p>🚀 <strong>保留</strong> 🚀<!-- suppress: W28 --></p>  \n\n<p>🚀 <strong>修复</strong> 🚀</p>\n`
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
  const source = '---\ntitle: 保存格式\nlabels:\n- 一\n- 二 # suppress: W03\n---\n\n<p>正文</p>\n'
  assert.equal(planArchiveFormat(source).source, source)
})

test('does not move a suppress comment away from its warning when splitting tag lines', () => {
  const source = `${header}<!-- suppress: W29 --><p>甲  乙\n丙\n</p>\n\n<p>丁  戊</p>\n`
  assert.equal(planArchiveFormat(source).source, source.replace('丁  戊', '丁 戊'))
})

test('keeps a block gap suppressed after converting the following prose into a paragraph', () => {
  const breaks = [
    '<p>甲</p><!-- suppress: W31 --><!-- 注释\n末行 -->',
    '<!-- suppress: W31 --><p>甲</p>\n',
    '<p>甲</p><!-- 注释\n末行 --><!-- suppress: W31 -->',
  ]
  for (const prefix of breaks) {
    const source = `${header}${prefix}乙\n`
    const plan = planArchiveFormat(source)
    assert.equal(plan.source, `${header}${prefix}<p>乙</p>\n`)
    assert.equal(planArchiveFormat(plan.source).fixes, 0)
  }
})

test('can separate blocks without wrapping prose whose paragraph warning is suppressed', () => {
  const prefix = '<p>甲</p><!-- 注释\n末行 -->'
  const prose = '乙<!-- suppress: W30 -->'
  const source = `${header}${prefix}${prose}\n`
  assert.equal(planArchiveFormat(source).source, `${header}${prefix}\n\n${prose}\n`)
})

test('trims continuous spaces next to comments at block and document boundaries', () => {
  const cases = [
    '<p><link-card src="story://111" /></p>   <!-- suppress: W11 -->',
    '<p>甲   <!--  注释  --></p>',
    '<!--  注释  -->   <p>甲</p>',
    '<!-- 甲 -->   <!-- 乙 -->',
  ]
  for (const body of cases) {
    const source = `${header + body}\n`
    const issues = parseArchiveForEditor(source).diagnostics.filter(issue => issue.code === 'W29')
    const from = source.indexOf('   ') + 1
    assert.deepEqual(issues.map(({ from, to }) => [from, to]), [[from, from + 2]], body)
    const expected = `${header + body.replace('   ', ' ')}\n`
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
  const frontMatter = '---\n\n\ntitle: 保存格式\ndescription: |\n  甲\n\n\n  乙\n---\n\n'
  const code = '<pre><code>\n  one\n\n\n  two\n</code></pre>'
  const comment = '<!-- 甲\n\n\n乙 -->'
  const attribute = '<p title="甲\n\n\n乙">正文</p>'
  const ending = '<p>下一段</p>'
  for (const newline of ['\n', '\r\n']) {
    const source = `${frontMatter}${code}\n\n\n${comment}\n\n \t\n\n${attribute}\n\n\n${ending}\n\n\n`.replaceAll('\n', newline)
    const expected = `${frontMatter.replace('---\n\n\n', '---\n')}${code}\n\n${comment}\n\n${attribute}\n\n${ending}\n`.replaceAll('\n', newline)
    const plan = planArchiveFormat(source)
    assert.equal(plan.valid, true)
    assert.equal(plan.source, expected)
    assert.equal(planArchiveFormat(plan.source).fixes, 0)
  }
})

test('wraps bare prose and a standalone card by physical paragraphs without changing CRLF', () => {
  const body = `先看 <strong>说明</strong>。\n这行还是同一段。\n\n${attachment}\n\n接着练习。 &amp; &nbsp;`
  const source = (`${header + body}\n`).replaceAll('\n', '\r\n')
  const expected = `${header}<p>\n  先看 <strong>说明</strong>。\n  这行还是同一段。\n</p>\n\n<p>${attachment}</p>\n\n<p>接着练习。&amp; &nbsp;</p>\n`.replaceAll('\n', '\r\n')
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
  const source = `${header}${link}\n\n${span}\n`
  const plan = planArchiveFormat(source)
  assert.equal(plan.valid, true)
  assert.equal(plan.source, `${header}<p>${link}</p>\n\n<p>${span}</p>\n`)

  const formatted = parseArchiveForEditor(plan.source)
  assert.equal(formatted.diagnostics.some(({ code }) => code === 'W30'), false)
  assert.equal(planArchiveFormat(plan.source, formatted).fixes, 0)
})

test('does not relocate comments or disclose private content while wrapping prose', () => {
  const source = `${header}公开 <!-- 内部\n\n注释 -->内容 <good>仅自己可见</good>。\n\n<good>独占一行的机密</good>\n`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, `${header}<p>\n  公开 <!-- 内部\n\n注释 -->内容 <good>仅自己可见</good>。\n</p>\n\n<p><good>独占一行的机密</good></p>\n`)
  const projected = publicArchive(parseArchive(plan.source))
  assert.ok(projected)
  const json = JSON.stringify(projected.nodes)
  assert.doesNotMatch(json, /仅自己可见|独占一行的机密/u)
  assert.match(json, /公开/u)
})

test('compacts a one-line good after inserting its outer paragraph', () => {
  const source = `${header}<good>\n  一行机密\n</good>\n`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, `${header}<p><good>一行机密</good></p>\n`)
  assert.deepEqual(parseArchiveForEditor(plan.source).diagnostics, [])
})

test('formats YAML line tails outside multiline scalar text without changing the description', () => {
  const source = '---\ntitle: 档案 # 摘要  \ndescription: |-\n  保留  \n  ---\n  下一行\n---\n\n<p>甲  乙</p>\n'
  const archive = parseArchive(source)
  assert.equal(archive.meta?.description, '保留  \n---\n下一行')
  const trailingSpaces = archive.diagnostics.filter(issue => issue.message === '行尾有多余空白')
  assert.deepEqual(trailingSpaces.map(issue => issue.from), [source.indexOf('  \n')])
  const plan = planArchiveFormat(source, archive)
  assert.equal(plan.source, source.replace('摘要  ', '摘要').replace('甲  乙', '甲 乙'))
  assert.equal(parseArchive(plan.source).meta?.description, archive.meta?.description)
})

test('trims YAML inline comment gaps while preserving scalar text, indentation and suppressions', () => {
  const source = [
    '\uFEFF---',
    'title: 新建档案   #  111',
    '  # 单独一行',
    'labels:',
    '  - "标签   # 原文" \t  # 标签说明',
    '  - /NPC   # suppress: W29',
    'description: |-    # 说明',
    '  保留   # 字面内容',
    '---',
    '',
    '<p>正文</p>',
    '',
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
  const source = `---\ntitle: 档案\nlabels:\n- 现场 记录 # 标签注释  \n- /置顶\n---\n\n<p>正文</p>\n`
  const result = planArchiveFormat(source)
  assert.equal(result.source, source.replaceAll('\n- ', '\n  - ').replace('标签注释  ', '标签注释'))
  const archive = parseArchive(result.source)
  assert.deepEqual(archive.meta?.labels, ['现场 记录', '/置顶'])
  assert.deepEqual(archive.diagnostics, [])
})

test('fixes prose and card boundaries together while retaining references, comments and code', () => {
  const source = `${header}<p>甲  乙 ， 丙${attachment}丁 <code> x  y </code><!-- keep  me --></p>\n`
  const expected = `${header}<p>甲 乙，丙 ${attachment} 丁 <code> x  y </code><!-- keep  me --></p>\n`
  const plan = planArchiveFormat(source)
  assert.equal(plan.valid, true)
  assert.equal(plan.fixes, 5)
  assert.equal(plan.source, expected)
  assert.equal(plan.rounds.length, 1)
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('keeps one real carousel gap and does not touch entity spaces', () => {
  const source = `${header}<carousel>甲。   ${attachment} ，乙&nbsp;。</carousel>\n`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, `${header}<carousel>\n  甲。\n  ${attachment}\n  ，乙&nbsp;。\n</carousel>\n`)
  assert.equal(formatLayoutKey(parseArchive(plan.source).nodes, plan.source), formatLayoutKey(parseArchive(source).nodes, source))
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('formats standalone image carousel items on separate lines only where the author left a gap', () => {
  const first = '<image-card src="att://第一张.png" />'
  const second = '<image-card src="att://第二张.png">二号图</image-card>'
  const third = '<image-card src="att://第三张.png" />'
  const fourth = '<image-card src="att://第四张.png" />'
  const open = '<carousel class="text-center">'
  for (const newline of ['\n', '\r\n']) {
    const source = `${header}${open}${first}   ${second}${third}\n\n\n${fourth}</carousel>\n`.replaceAll('\n', newline)
    const expected = `${header}${open}\n  ${first}\n  ${second}${third}\n  ${fourth}\n</carousel>\n`.replaceAll('\n', newline)
    const archive = parseArchiveForEditor(source)
    const plan = planArchiveFormat(source, archive)

    assert.deepEqual(archive.diagnostics.map(issue => issue.code), ['SW05', 'SW05', 'SW05', 'SW05'])
    assert.equal(plan.source, expected)
    assert.equal(formatLayoutKey(parseArchive(plan.source).nodes, plan.source), formatLayoutKey(parseArchive(source).nodes, source))
    assert.deepEqual(parseArchiveForEditor(plan.source).diagnostics, [])
    assert.equal(planArchiveFormat(plan.source).fixes, 0)
  }
})

test('reflows an image carousel with a long caption while applying normal prose spacing inside captions', () => {
  const first = '<image-card src="att://地图.png" />'
  const code = '<code>grid  42 </code>'
  const caption = `这是一段很长的图注，用来介绍两张地图的读图顺序和网格编号${code}，图片贴边关系应始终保持。`
  const second = `<image-card src="att://网格.png">${caption}</image-card>`
  const source = `${header}<carousel>${first} ${second}</carousel>\n`
  const normalized = source.replace(code, ` ${code}`)
  const expected = `${header}<carousel>\n  ${first}\n  ${second.replace(code, ` ${code}`)}\n</carousel>\n`
  const plan = planArchiveFormat(source)

  assert.equal(plan.source, expected)
  assert.equal(formatLayoutKey(parseArchive(plan.source).nodes, plan.source), formatLayoutKey(parseArchive(normalized).nodes, normalized))
  assert.deepEqual(parseArchiveForEditor(plan.source).diagnostics, [])
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('keeps the layout of single and paragraph carousels and treats comments and entities as authored', () => {
  const first = '<image-card src="att://第一张.png" />'
  const second = '<image-card src="att://第二张.png" />'
  const cases = [
    `<carousel>\n  ${first}\n</carousel>`,
    `<p>前 <carousel>${first} ${second}</carousel> 后</p>`,
    `<p>前 <carousel>${first}${second}</carousel> 后</p>`,
    `<carousel>\n  ${first}<!-- 和下一张紧贴 -->${second}\n</carousel>`,
    `<carousel>\n  ${first}&nbsp;${second}\n</carousel>`,
  ]
  for (const body of cases) {
    const source = `${header}${body}\n`
    const parsed = parseArchiveForEditor(source)
    const plan = planArchiveFormat(source, parsed)
    assert.equal(plan.source, source)
    assert.equal(plan.fixes, 0)
    assert.equal(parsed.diagnostics.some(issue => issue.code === 'W27'), false)
  }
})

test('keeps carousel reflow equivalent when caption content is redacted', () => {
  const first = '<image-card src="att://第一张.png" />'
  const second = '<image-card src="att://第二张.png">说明 <good>机密图注</good> 后续</image-card>'
  const source = `${header}<carousel>${first} ${second}</carousel>\n`
  const expected = `${header}<carousel>\n  ${first}\n  ${second}\n</carousel>\n`
  const plan = planArchiveFormat(source)
  const archive = parseArchive(plan.source)
  const projected = publicArchive(archive)

  assert.equal(plan.source, expected)
  assert.equal(formatLayoutKey(archive.nodes, plan.source), formatLayoutKey(parseArchive(source).nodes, source))
  assert.ok(projected)
  assert.doesNotMatch(JSON.stringify(projected.nodes), /机密图注/u)
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('formats a nested carousel without changing the outer carousel’s private placeholder', () => {
  const first = '<image-card src="att://第一张.png" />'
  const second = '<image-card src="att://第二张.png" />'
  const prefix = `${header}<carousel><image-card src="att://外层.png" />\n`
  const tail = '\n<good>轮播项</good></carousel>\n'
  const source = `${prefix}<carousel>${first} ${second}</carousel>${tail}`
  const expected = `${prefix}<carousel>\n  ${first}\n  ${second}\n</carousel>${tail}`
  const plan = planArchiveFormat(source)

  assert.equal(plan.source, expected)
  assert.equal(formatLayoutKey(parseArchive(plan.source).nodes, plan.source), formatLayoutKey(parseArchive(source).nodes, source))
  assert.deepEqual(parseArchiveForEditor(plan.source).diagnostics.map(issue => issue.code), ['SW05', 'SW05'])
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('removes extra spaces beside emoji and keeps required separators intact', () => {
  const cases = [
    ['<p>🚀 <strong>示例</strong> 🚀 文字</p>', '<p>🚀<strong>示例</strong>🚀文字</p>'],
    ['<p>👩&#x1f3fd;&#x200d;🚀 \t<em>词</em> &#x1f1e8;&#x1f1f3;</p>', '<p>👩&#x1f3fd;&#x200d;🚀<em>词</em>&#x1f1e8;&#x1f1f3;</p>'],
    ['<p>👩  🏽，🇨  🇺🇸</p>', '<p>👩 🏽，🇨 🇺🇸</p>'],
    ['<p>&#x1f680 A，&#x1f680; A</p>', '<p>&#x1f680 A，&#x1f680;A</p>'],
    [`<carousel>🚀  ${attachment}  🚀</carousel>`, `<carousel>\n  🚀\n  ${attachment}\n  🚀\n</carousel>`],
  ] as const
  for (const [body, expected] of cases) {
    const source = `${header + body}\n`
    const plan = planArchiveFormat(source)
    assert.equal(plan.source, `${header + expected}\n`)
    assert.equal(planArchiveFormat(plan.source).fixes, 0)
  }
})

test('trims terminal carousel padding before enclosing closing tags', () => {
  const source = `${header}<p><image-card src="att://封面.png"><carousel>${attachment} 图注 \t</carousel></image-card></p>\n\n<p><span>保留</span> 间距</p>\n`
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
    assert.equal(planArchiveFormat(`${header + body}\n`).source, `${header + expected}\n`)
})

test('moves required padding outside inline tags across many paragraphs in one save', () => {
  const source = `${header}${'<p><em>one </em>two</p>\n\n'.repeat(40)}<p><strong>词 </strong></p>\n`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, source.replaceAll('one </em>two', 'one</em> two').replace('词 ', '词'))
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('preserves meaningful padding in quotations and media captions', () => {
  const examples = [
    '<p><q>one </q></p>',
    '<p><image-card src="att://封面.png"><span>one </span><span>two</span></image-card></p>',
  ]
  for (const body of examples)
    assert.equal(planArchiveFormat(`${header + body}\n`).source, `${header + body}\n`)
})

test('trims ordinary inline padding inside a paragraph with a custom class', () => {
  const source = `${header}<p class="whitespace-pre"><strong>one </strong></p>\n`
  assert.equal(planArchiveFormat(source).source, source.replace('one ', 'one'))
})

test('keeps authored scripts tight and still fixes extra whitespace around exempt tags', () => {
  const source = `${header}<p>前<span>词</span>后，H<sub><i>2</i></sub>O，<code>x</code><sup>2</sup>。甲  <span>乙</span>  丙，H  <sub>2</sub>  O</p>\n`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, source.replaceAll('  ', ' '))
  assert.deepEqual(parseArchiveForEditor(plan.source).diagnostics, [])
})

test('uses visible punctuation on both sides of inline tags when formatting gaps', () => {
  const source = `${header}<p>前 <strong>（词）</strong> 后，  <i>字</i>  。后<code>x  y</code>后</p>\n`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, `${header}<p>前<strong>（词）</strong>后，<i>字</i>。后 <code>x  y</code> 后</p>\n`)
  assert.deepEqual(parseArchiveForEditor(plan.source).diagnostics, [])
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('preserves the inline media label separator after a private child is redacted', () => {
  const source = `${header}<p><image-card src="att://封面.png"><p><span>one </span><good> two</good>。three</p></image-card></p>\n`
  assert.equal(planArchiveFormat(source).source, source.replace('<good> two', '<good>two'))
})

test('keeps legal cards with block captions in the same paragraph as surrounding prose', () => {
  const card = '<content-card src="legal-id://6/latest"><p>协议正文</p></content-card>'
  const source = `${header}查看${card}了解详情\n`
  const options = { kind: 'legal' } as const
  const formatted = planArchiveFormat(source, undefined, options)
  assert.equal(formatted.source, `${header}<p>查看 ${card} 了解详情</p>\n`)
  assert.deepEqual(parseArchiveForEditor(formatted.source, options).diagnostics, [])
})

test('wraps every card type in a paragraph and expands the caption list independently', () => {
  const cards = [
    ['image-card', 'att://足球01.png'],
    ['iframe-card', 'https://player.bilibili.com/player.html?bvid=BV1GJ411x7h7'],
    ['file-card', 'att://规则.txt'],
    ['content-card', 'story://足球规则'],
    ['link-card', 'https://example.test/rules'],
  ]
  for (const [tag, url] of cards) {
    const source = `${header}<div><${tag} src="${url}"><ul><li>一共六人，分两队</li><li>只用 <strong>一枚硬币</strong></li><li>先得 <code>N</code> 分</li></ul></${tag}></div>\n`
    const expected = source.replace('<div>', '<div><p>').replace('</div>', '</p></div>')
      .replace('<ul><li>', '<ul>\n  <li>').replaceAll('</li><li>', '</li>\n  <li>').replace('</li></ul>', '</li>\n</ul>')
    const plan = planArchiveFormat(source)

    assert.equal(plan.source, expected)
    assert.deepEqual(parseArchiveForEditor(plan.source).diagnostics, [])
    assert.equal(planArchiveFormat(plan.source).fixes, 0)
  }
})

test('trims inline tag padding in carousel prose while preserving item gaps', () => {
  const source = `${header}<carousel>${attachment} <strong> 图注 </strong> ${attachment} </carousel>\n`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, `${header}<carousel>\n  ${attachment}\n  <strong>图注</strong>\n  ${attachment}\n</carousel>\n`)
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('keeps literal content when a mixed batch also contains safe prose edits', () => {
  const source = `${header}<good>\n  <pre><code>\n    甲  \n    丁\n  </code></pre>\n</good>\n\n<p>乙  丙</p>\n`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, source.replace('乙  丙', '乙 丙'))
  assert.equal(plan.fixes, 1)
})

test('resolves overlapping tag layout and padding warnings without converting CRLF', () => {
  const source = `${header}<good>  <p>  甲</p>  \n</good>\n`.replaceAll('\n', '\r\n')
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, `${header}<good><p>甲</p></good>\n`.replaceAll('\n', '\r\n'))
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('moves both tags off multiline prose and code in one save', () => {
  const prose = '<p>甲\n  <strong>乙</strong>\n  丙</p>'
  const code = '<pre><code>一\n  二</code></pre>'
  const source = `${header}${prose}\n\n${code}\n`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, `${header}<p>\n  甲\n  <strong>乙</strong>\n  丙\n</p>\n\n<pre><code>\n  一\n    二\n</code></pre>\n`)
  assert.deepEqual(publicArchive(parseArchive(`${header}${code}`))?.nodes,
    publicArchive(parseArchive(`${header}<pre><code>\n  一\n    二\n</code></pre>`))?.nodes)
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('compacts a one-line code block using its rendered indentation and original entities', () => {
  const examples = [
    ['<pre><code>\n  111\n</code></pre>', '<pre><code>111</code></pre>'],
    ['<pre class="whitespace-pre"><code>\n  111\n</code></pre>', '<pre class="whitespace-pre"><code>111</code></pre>'],
    ['<pre>\n    &lt;a&gt; \t\n</pre>', '<pre>  &lt;a&gt; \t</pre>'],
    ['<pre>\n  <code title="说明">\n    \t&lt;a&gt; \n  </code>\n</pre>', '<pre><code title="说明">\t&lt;a&gt; </code></pre>'],
    ['<pre><code>\n    &#32;111\n  </code>\n</pre>', '<pre><code>  &#32;111</code></pre>'],
  ] as const
  for (const [body, expected] of examples) {
    const source = (`${header + body}\n`).replaceAll('\n', '\r\n')
    const plan = planArchiveFormat(source)
    assert.equal(plan.source, `${header.replaceAll('\n', '\r\n') + expected}\r\n`)
    assert.equal(plan.fixes, 1)
    assert.equal(planArchiveFormat(plan.source).fixes, 0)
  }
})

test('compacts a single-line table heading with an ordinary center alignment class', () => {
  const prefix = `${header}<table>\n  <thead>\n    <tr>`
  const heading = '<th colspan="3" class="text-center">'
  const text = '小组内部座位表 v1.0'
  const suffix = '\n  </thead>\n</table>\n'
  const source = `${prefix}\n      ${heading}\n        ${text}</th>\n    </tr>${suffix}`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, `${prefix}${heading}${text}</th></tr>${suffix}`)
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('compacts a centered paragraph wrapper while preserving the trailing space in inline code', () => {
  for (const code of ['❓ ', '变脸不扣豆🤡', '👩🏽‍🚀  ']) {
    const prefix = `${header}<div class="text-center"><p><code>${code}</code></p>`
    const source = `${prefix}\n</div>\n`
    const plan = planArchiveFormat(source)
    assert.equal(plan.source, `${prefix}</div>\n`)
    assert.equal(planArchiveFormat(plan.source).fixes, 0)
  }
})

test('compacts a wrapper with multiple classes while preserving literal inline code', () => {
  const compact = `${header}<div class="text-center whitespace-pre"><p><code>❓ </code></p>`
  const source = `${compact}\n</div>\n`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, `${compact}</div>\n`)
  assert.deepEqual(parseArchiveForEditor(plan.source).diagnostics, [])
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
    const source = (`${header + body}\n`).replaceAll('\n', '\r\n')
    const plan = planArchiveFormat(source)
    assert.equal(plan.source, (`${header + expected}\n`).replaceAll('\n', '\r\n'))
    assert.deepEqual(publicArchive(parseArchive(plan.source))?.nodes, publicArchive(parseArchive(source))?.nodes)
    assert.equal(planArchiveFormat(plan.source).fixes, 0)
  }
})

test('keeps extra blank lines and code whose split wrappers or comments carry layout', () => {
  for (const body of [
    '<pre><code>\n\n  111\n</code></pre>',
    '<pre>\n  <code>\n    111</code>\n</pre>',
    '<pre><code>\n  111<!-- note --></code></pre>',
  ]) {
    assert.equal(planArchiveFormat(`${header + body}\n`).source, `${header + body}\n`)
  }
})

test('keeps visible inline spaces and moves neighboring comments off multiline tags', () => {
  const source = `${header}<p>x<span>\n  y\n</span>z</p>\n\n<p>one\ntwo</p><!-- note -->\n`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, `${header}<p>x<span> y </span>z</p>\n\n<p>\n  one\n  two\n</p>\n<!-- note -->\n`)
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('splits multiline inline tags at existing word separators and keeps attached text attached', () => {
  const source = `${header}<p>x <strong>one\ntwo</strong> y</p>\n\n<p>甲<span>一\n二</span>乙</p>\n`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, `${header}<p>\n  x\n  <strong>\n    one\n    two\n  </strong>\n  y\n</p>\n\n<p>\n  甲<span>一\n  二</span>乙\n</p>\n`)
  const issues = parseArchiveForEditor(plan.source).diagnostics
  assert.deepEqual(issues.map(issue => issue.message), ['<span> 的多行内容须与首尾标签分行'])
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('wraps contiguous card-only rows, fixes tag syntax and separates surrounding blocks in one save', () => {
  for (const newline of ['\n', '\r\n']) {
    const blocks = ['<file-card src="att://记录.txt"/> <image-card src="att://图.png" />', '<good>机密</good>', '<p>正文</p>', '<carousel>轮播</carousel>']
    const source = header.replaceAll('\n', newline) + blocks.join(newline) + newline
    const expected = `${header}<p>\n  ${blocks[0]!.replace('"/>', '" />')}\n  ${blocks[1]}\n</p>\n\n${blocks[2]}\n\n${blocks[3]}\n`.replaceAll('\n', newline)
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
    ['content-card', 'story://相关档案', ' \t'],
    ['image-card', '/图.png', '\r\n'],
    ['iframe-card', 'https://player.bilibili.com/player.html', '\f'],
  ] as const
  const prefix = header.replaceAll('\n', '\r\n')
  const source = `${prefix + cards.map(([tag, src, padding]) => `<${tag} src="${src}" title="保留  两格" >${padding}</${tag}>`).join('\r\n\r\n')}\r\n`
  const expected = `${prefix + cards.map(([tag, src]) => `<p><${tag} src="${src}" title="保留  两格" /></p>`).join('\r\n\r\n')}\r\n`
  const archive = parseArchiveForEditor(source)
  assert.deepEqual(archive.diagnostics.filter(issue => 'compactCardSlot' in issue).map(issue => issue.message),
    cards.map(([tag]) => `<${tag}> 的插槽为空，请使用自闭合写法`))
  const plan = planArchiveFormat(source, archive)
  assert.equal(plan.valid, true)
  assert.equal(plan.source, expected)
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('preserves comments, entities, private captions and literal code in paired card slots', () => {
  const cards = ['<file-card src="att://说明.txt"><good>私人图注</good></file-card>', '<image-card src="/图.png"><!-- 保留 --></image-card>', '<link-card src="https://example.com">&nbsp;</link-card>', '<content-card src="story://相关档案"><good>私人图注</good></content-card>']
  const literal = '<p><code><image-card src="/字面.png"></image-card></code></p>'
  const source = `${header + [... cards, literal].join('\n\n')}\n`
  const archive = parseArchiveForEditor(source)
  assert.equal(archive.structureValid, true)
  assert.ok(archive.diagnostics.every(issue => ! ('compactCardSlot' in issue)))
  assert.equal(planArchiveFormat(source, archive).source, `${header + [... cards.map(card => `<p>${card}</p>`), literal].join('\n\n')}\n`)
})

test('leaves block good, wrapped captions, carousel items and compact card placements unchanged', () => {
  const body = [
    '<good><p>机密段落</p></good>',
    '<p><file-card src="att://说明.txt"><p>附件图注</p></file-card></p>',
    '<carousel><image-card src="/图.png" /> <good>轮播项</good></carousel>',
    '<ul>\n  <li><file-card src="att://说明.txt" /></li>\n</ul>',
  ].join('\n\n')
  const source = `${header + body}\n`
  assert.deepEqual(parseArchiveForEditor(source).diagnostics.map(issue => issue.code), ['SW05', 'SW05', 'SW05'])
  assert.deepEqual(planArchiveFormat(source), { source, rounds: [], fixes: 0, valid: true })
})

test('uses one break for compact siblings and retains the intervening comment', () => {
  const source = `${header}<ul><li>甲</li><li>乙</li></ul>\n\n<table><tr><td>丙</td><!-- 注释\n内部 --><th>丁</th></tr></table>\n`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, `${header}<ul>\n  <li>甲</li>\n  <li>乙</li>\n</ul>\n\n<table>\n  <tr>\n    <td>丙</td><!-- 注释\n内部 -->\n    <th>丁</th>\n  </tr>\n</table>\n`)
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('fixes punctuation spacing and list breaks in a table cell without rewriting its legacy class', () => {
  const cell = '<table><tr><td class="archive-align-center"><ol>'
  const first = '<li>交由 <strong>『被击飞』的玩家</strong></li>'
  const second = '<li>步骤二</li>'
  const tail = '</ol></td></tr></table>\n'
  const source = header + cell + first + second + tail
  const archive = parseArchiveForEditor(source)
  assert.deepEqual(archive.diagnostics.map(issue => issue.code), ['W22', 'W22', 'W22', 'W28', 'W31'])

  const plan = planArchiveFormat(source, archive)
  assert.equal(plan.source, `${header}<table>\n  <tr>\n    <td class="archive-align-center"><ol>\n      ${first.replace('交由 ', '交由')}\n      ${second}\n    </ol></td>\n  </tr>\n</table>\n`)
  assert.deepEqual(parseArchiveForEditor(plan.source).diagnostics, [])
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('leaves layout-sensitive gaps alone while fixing ordinary adjacent blocks', () => {
  const carousel = '<carousel><blockquote><p>甲</p></blockquote><blockquote><p>乙</p></blockquote></carousel>'
  const formattedCarousel = '<carousel>\n  <blockquote><p>甲</p></blockquote><blockquote><p>乙</p></blockquote>\n</carousel>'
  const inline = '<p>丙</p><carousel>轮播</carousel><p>丁</p>'
  const styled = '<div class="whitespace-pre">\n  <p>戊</p>\n  <p>己</p>\n</div>'
  const source = `${header}${carousel}\n${inline}\n\n${styled}\n`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, `${header}${formattedCarousel}\n\n${inline}\n\n${styled.replace('</p>\n  <p>', '</p>\n\n  <p>')}\n`)
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('formats independent blocks and tables in one save despite interleaved layout-sensitive warnings', () => {
  const carousel = '<carousel><image-card src="att://图.png" /> <good>轮播项</good></carousel>'
  const nearby = '<carousel><image-card src="att://甲.png" /> <image-card src="att://乙.png" /></carousel>'
  const formattedNearby = '<carousel>\n  <image-card src="att://甲.png" />\n  <image-card src="att://乙.png" />\n</carousel>'
  const ordinary = '<p>丙</p>\n<ul><li>丁</li><li>戊</li></ul>'
  const formatted = '<p>丙</p>\n\n<ul>\n  <li>丁</li>\n  <li>戊</li>\n</ul>'
  const table = '<table>\n<thead>\n<tr><th>一</th><th>二</th></tr>\n</thead>\n</table>'
  const formattedTable = '<table>\n  <thead>\n    <tr>\n      <th>一</th>\n      <th>二</th>\n    </tr>\n  </thead>\n</table>'
  const source = `${header}${`${ordinary}\n\n${carousel}\n\n`.repeat(6)}${nearby}\n\n${table}\n`
  const expected = `${header}${`${formatted}\n\n${carousel}\n\n`.repeat(6)}${formattedNearby}\n\n${formattedTable}\n`

  const plan = planArchiveFormat(source)
  assert.equal(plan.source, expected)
  assert.equal(formatLayoutKey(parseArchive(plan.source).nodes, plan.source), formatLayoutKey(parseArchive(source).nodes, source))
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('formats outer carousel lines and ordinary block gaps while preserving comments between items', () => {
  const first = '<blockquote><p>甲</p></blockquote>'
  const second = '<blockquote><p>乙</p></blockquote>'
  const third = '<blockquote><p>丙</p></blockquote>'
  const touching = '<!-- 紧贴 -->'
  const spaced = ' <!-- 已有间隔 -->'
  const tight = `  <carousel>${first}${touching}${second}</carousel>\n\n`
  const expanded = `  <carousel>\n    ${first}${touching}${second}\n  </carousel>\n\n`
  const mixed = `  <carousel>\n    ${first}${touching}${second}${spaced}${third}\n  </carousel>`
  const source = `${header}<section>\n${tight.repeat(5)}${mixed}\n\n  <p>丁</p><p>戊</p>\n</section>\n`
  const expected = `${header}<section>\n${expanded.repeat(5)}${mixed}\n\n  <p>丁</p>\n\n  <p>戊</p>\n</section>\n`

  const plan = planArchiveFormat(source)
  assert.equal(plan.source, expected)
  assert.deepEqual(parseArchiveForEditor(plan.source).diagnostics, [])
  assert.equal(formatLayoutKey(parseArchive(plan.source).nodes, plan.source), formatLayoutKey(parseArchive(source).nodes, source))
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('preserves carousel gaps between links containing block quotes', () => {
  const first = '<a href="https://example.test/a"><blockquote><p>甲</p></blockquote></a>'
  const second = '<a href="https://example.test/b"><blockquote><p>乙</p></blockquote></a>'
  const third = '<a href="https://example.test/c"><blockquote><p>丙</p></blockquote></a>'
  const source = `${header}<carousel>\n  ${first}${second} ${third}\n</carousel>\n\n<p>丁</p><p>戊</p>\n`
  const expected = `${header}<carousel>\n  ${first}${second}\n  ${third}\n</carousel>\n\n<p>丁</p>\n\n<p>戊</p>\n`

  const plan = planArchiveFormat(source)
  assert.equal(plan.source, expected)
  assert.deepEqual(parseArchiveForEditor(plan.source).diagnostics, [])
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('keeps a potentially denied native link tight where its public placeholder is inline', () => {
  const link = '<a href="/api/links/attachments/1"><blockquote><p>附件</p></blockquote></a>'
  const compact = `${header}<div>甲<!-- suppress: W30 -->${link}乙<!-- suppress: W30 --></div>\n`
  const expanded = `${header}<div>甲<!-- suppress: W30 --> ${link} 乙<!-- suppress: W30 --></div>\n`
  const expected = `${header}<div>\n  甲<!-- suppress: W30 -->\n\n  ${link}\n\n  乙<!-- suppress: W30 -->\n</div>\n`

  assert.equal(planArchiveFormat(compact).source, compact)
  assert.equal(planArchiveFormat(expanded).source, expected)
  assert.equal(planArchiveFormat(expected).fixes, 0)
})

test('does not join a non-terminated entity with a following hex digit', () => {
  const source = `${header}<p>&#x3002 A  B &#x3002; C</p>\n`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, `${header}<p>&#x3002 A B&#x3002;C</p>\n`)
  assert.equal(plan.fixes, 3)
})

test('keeps the private subtree redacted and refuses to format mismatched boundaries', () => {
  const source = `${header}<p>甲<good>乙  丙</good>丁</p>\n`
  const plan = planArchiveFormat(source, parseArchive(source))
  assert.equal(plan.source, `${header}<p>甲 <good>乙 丙</good> 丁</p>\n`)
  const [separator, paragraph] = publicArchive(parseArchive(plan.source))!.nodes
  assert.deepEqual(separator, { type: 'text', text: '\n' })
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

test('removes blank lines inside the header and adds the missing blank line before the body', () => {
  const source = '---\n\ntitle: 样例\n\n\n# 封面\ncover: https://example.com/image.png\n\n---\n<p>正文</p>\n'
  const archive = parseArchiveForEditor(source)
  const warnings = archive.diagnostics.filter(issue => issue.code === 'W17' || issue.code === 'W45')
  assert.deepEqual(warnings.map(({ from, to, code, message }) => [code, source.slice(from, to), message]), [
    ['W45', '\n', 'Front Matter 内不能有空行'],
    ['W45', '\n', 'Front Matter 内不能有空行'],
    ['W45', '\n', 'Front Matter 内不能有空行'],
    ['W45', '\n', 'Front Matter 内不能有空行'],
    ['W45', '', 'Front Matter 与正文之间须空一行'],
  ])
  const plan = planArchiveFormat(source, archive)
  assert.equal(plan.source, '---\ntitle: 样例\n# 封面\ncover: https://example.com/image.png\n---\n\n<p>正文</p>\n')
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('keeps literal YAML blank lines while reducing the separator to one CRLF line', () => {
  const scalar = 'description: |+\r\n  上段\r\n\r\n  下段\r\n\r\n'
  const source = `---\r\ntitle: 样例\r\n\r\n${scalar}---\r\n \t\r\n\r\n\r\n<p>正文</p>\r\n`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, `---\r\ntitle: 样例\r\n${scalar}---\r\n\r\n<p>正文</p>\r\n`)
  assert.equal(parseArchive(plan.source).meta?.description, parseArchive(source).meta?.description)
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('can suppress the header separator warning on the body line and handles a header without a body', () => {
  const suppressed = '---\ntitle: 样例\n---\n<p>正文<!-- suppress: W45 --></p>\n'
  assert.equal(planArchiveFormat(suppressed).source, suppressed)
  const headerOnly = '---\ntitle: 样例\n\n---\n'
  assert.equal(planArchiveFormat(headerOnly).source, '---\ntitle: 样例\n---\n')
})

test('keeps exactly one terminal blank line with or without a body', () => {
  const documents = ['---\ntitle: 样例\n---', `${header}<p>正文</p>`]
  for (const newline of ['\n', '\r\n']) {
    for (const document of documents) {
      const content = document.replaceAll('\n', newline)
      const expected = content + newline
      for (const [count, code] of [[0, 'W46'], [1, undefined], [2, 'W17'], [3, 'W17']] as const) {
        const source = content + newline.repeat(count)
        const archive = parseArchiveForEditor(source)
        assert.deepEqual(archive.diagnostics.map(issue => issue.code), code ? [code] : [])
        const [warning] = archive.diagnostics
        if (code === 'W46') {
          assert.equal(warning?.from, content.length)
          assert.equal(warning?.to, content.length)
          assert.deepEqual(warning?.fix, [{ from: source.length, to: source.length, insert: newline }])
        }
        else if (code === 'W17') {
          assert.equal(warning?.from, expected.length + newline.length)
          assert.equal(warning?.to, source.length)
          assert.deepEqual(warning?.fix, [{ from: expected.length, to: source.length, insert: '' }])
        }
        const plan = planArchiveFormat(source, archive)
        assert.equal(plan.valid, true)
        assert.equal(plan.source, expected)
        assert.equal(plan.fixes, code ? 1 : 0)
      }
    }
  }
})

test('honors W46 suppression on the last content line while repairing its prose', () => {
  const source = `${header}<p>甲  乙<!-- suppress: W46 --></p>`
  const archive = parseArchiveForEditor(source)
  assert.ok(archive.diagnostics.some(issue => issue.code === 'W46'))
  const plan = planArchiveFormat(source, archive)
  assert.equal(plan.source, source.replace('甲  乙', '甲 乙'))
  assert.equal(plan.fixes, 1)
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('flags two blank rows after the final carousel as W17', () => {
  const expected = `${header}<carousel>\n  <image-card src="att://一.png" />\n  <image-card src="att://二.png" />\n</carousel>\n`
  const source = `${expected}\n`
  const archive = parseArchiveForEditor(source)
  assert.deepEqual(archive.diagnostics.map(({ code, from, to }) => [code, from, to]), [['W17', source.length, source.length]])
  const plan = planArchiveFormat(source, archive)
  assert.equal(plan.source, expected)
  assert.equal(plan.fixes, 1)
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})

test('clears horizontal whitespace at EOF without adding a blank row', () => {
  const expected = `${header}<p>正文</p>\n`
  for (const [tail, code] of [[' \t', 'W18'], [' \t\n\t ', 'W17']] as const) {
    const source = expected + tail
    const archive = parseArchiveForEditor(source)
    assert.deepEqual(archive.diagnostics.map(issue => issue.code), [code])
    const plan = planArchiveFormat(source, archive)
    assert.equal(plan.source, expected)
    assert.equal(plan.fixes, 1)
    assert.equal(planArchiveFormat(plan.source).fixes, 0)
  }
})

test('adds a final blank line after a code block while keeping its literal whitespace', () => {
  const source = `${header}<pre><code>\n  甲  \n\n  乙 \t\n</code></pre>`
  const plan = planArchiveFormat(source)
  assert.equal(plan.source, `${source}\n`)
  assert.equal(plan.fixes, 1)
  assert.equal(planArchiveFormat(plan.source).fixes, 0)
})
