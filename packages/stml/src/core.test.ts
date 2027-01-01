import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- The standalone package runs these tests with Node.
import { test } from 'node:test'
import { archiveHtmlParser, archiveIframeUrl, canContainParagraph, isArchiveUrl, parseArchive, publicArchive, scanFrontMatter, splitFrontMatter } from './core.ts'
import { archiveSpecialLabels } from './labels.ts'
import { matchArchiveIframe } from './urls.ts'

const prefix = '---\ntitle: 样例\n---\n'

test('distinguishes unknown scope keys from invalid scope values', () => {
  const audience = '字'.repeat(401)
  const source = ['---', 'title: 协议', 'scope:', '  unknown: |', '    说明', '  audience: |- # 示例', `    ${audience}`, '---', '<p>正文</p>'].join('\r\n')
  const issues = parseArchive(source, { kind: 'legal' }).diagnostics.filter(issue => issue.code === 'LE02')
  assert.deepEqual(issues.map(issue => source.slice(issue.from, issue.to)), ['unknown', audience])
})

test('reports authored attachment queries at each address, including encoded separators and quoted covers', () => {
  const addresses = ['att-id://2?download=1#part', 'att-id://2&#63;role=original', 'att://资料/说明.pdf?', 'att-id://2?x=1&amp;y=2']
  const body = ['file-card', 'image-card', 'link-card', 'file-card'].map((tag, index) => `<${tag} src="${addresses[index]}" />`).join('\n')
  for (const kind of ['story', 'legal'] as const) {
    const source = prefix + body
    const errors = parseArchive(source, { kind }).diagnostics.filter(issue => issue.code === 'E42')
    assert.deepEqual(errors.map(issue => source.slice(issue.from, issue.to)), addresses)
    assert.ok(errors.every(issue => issue.source === 'reference' && issue.severity === 'error' && issue.message.includes('查询参数')))
    assert.ok(! parseArchive(source, { kind, historicalReferences: true }).diagnostics.some(issue => issue.code === 'E42'))
  }
  const cover = 'att-id://3?download=1#crop'
  const source = `---\ntitle: 测试\ncover: "${cover}"\n---\n`
  const [error] = parseArchive(source).diagnostics.filter(issue => issue.code === 'E42')
  assert.ok(error && error.severity === 'error')
  assert.equal(source.slice(error.from, error.to), cover)
  assert.equal(parseArchive(source, { historicalReferences: true }).meta?.cover, cover)
})

test('rejects queries before the fragment in ID and name links at the authored range', () => {
  for (const [kind, addresses] of [
    ['story', ['story-id://3?view=full#part', 'story://档案&#63;q=1', 'story-id://3?', 'story-id://3?q=two words']],
    ['legal', ['legal-id://6/latest?view=full#part', 'legal-id://6/3&#63;p', 'legal://terms/latest?', 'legal://terms/2?x=1', 'legal-id://6/3?q=two words']],
  ] as const) {
    for (const tag of ['content-card', 'link-card']) {
      const source = prefix + addresses.map(address => `<${tag} src="${address}" />`).join('\n')
      const issues = parseArchive(source, { kind }).diagnostics.filter(issue => issue.source === 'reference')
      assert.deepEqual(issues.map(issue => source.slice(issue.from, issue.to)), addresses)
      for (const issue of issues) {
        assert.equal(issue.code, 'E42')
        assert.equal(issue.severity, 'error')
        assert.match(issue.message, /查询参数.*# 锚点/u)
      }
    }
  }
})

test('prioritizes the query diagnostic over invalid characters in a parameter, without accepting the URL', () => {
  const address = 'att-id://3?name=two words#crop'
  const source = `---\ntitle: 范例\ncover: "${address}"\n---\n<image-card src="${address}" />`
  const doc = parseArchive(source)
  const issues = doc.diagnostics.filter(issue => issue.source === 'reference')
  assert.deepEqual(issues.map(issue => [issue.code, source.slice(issue.from, issue.to)]), [['E42', address], ['E42', address]])
  assert.equal(doc.meta, null)
  const image = doc.nodes[0]
  assert.ok(image?.type === 'element' && image.attrs.src === undefined)
})

test('keeps fragments, question marks within fragments and unrelated URL queries valid', () => {
  const source = prefix + [
    '<file-card src="att-id://2#part?still-fragment" />',
    '<link-card src="story-id://3#part?still-fragment" />',
    '<link-card src="https://example.test/?download=1" />',
    '<!-- <file-card src="att-id://4?x=1" /> -->',
    '<p>att-id://4?x=1</p>',
  ].join('\n')
  assert.deepEqual(parseArchive(source).diagnostics.filter(issue => issue.source === 'reference'), [])
  const policy = `${prefix}<content-card src="legal-id://6/latest#part?x" /><link-card src="legal://terms/3#条款" />`
  assert.deepEqual(parseArchive(policy, { kind: 'legal' }).diagnostics.filter(issue => issue.source === 'reference'), [])
})

test('highlights only the address in a quoted cover diagnostic', () => {
  for (const [address, code] of [['att-id://oops', 'SW03'], ['data:image/png;base64,abc', 'SE08']] as const) {
    const source = `---\ntitle: 样例\ncover: "${address}" # 说明\n---\n`
    const issue = parseArchive(source).diagnostics.find(issue => issue.code === code)
    assert.ok(issue)
    assert.equal(source.slice(issue.from, issue.to), address)
  }
})

test('uses description in both dialects and rejects the retired desc field', () => {
  const source = (fields: string) => `---\ntitle: 示例\n${fields}\n---\n<p>正文</p>`
  const current = source('description: 说明')
  assert.equal(parseArchive(current).meta?.description, '说明')
  assert.equal(parseArchive(current, { kind: 'legal' }).meta?.description, '说明')
  assert.ok(parseArchive(source('changes: [初版]'), { kind: 'legal' }).diagnostics.some(issue => issue.code === 'E18'))
  const old = source('desc: 说明')
  assert.ok(parseArchive(old).diagnostics.some(issue => issue.code === 'E18'))
  assert.ok(parseArchive(old, { kind: 'legal' }).diagnostics.some(issue => issue.code === 'E18'))
})

test('keeps unpaired YAML escapes out of draft metadata without rejecting paired or literal text', () => {
  for (const kind of ['story', 'legal'] as const) {
    const parse = (field: string) => {
      const source = ['---', 'title: 示例', field, '---', '<p>正文</p>'].join('\r\n')
      return { source, ... parseArchive(source, { kind, lintFormatting: false }) }
    }
    for (const field of ['description: ', kind === 'story' ? 'labels:\r\n  - ' : 'scope:\r\n  fields: ']) {
      for (const scalar of ['"\\uD83D"', '"\\uDE00"']) {
        const { source, meta, diagnostics } = parse(field + scalar)
        assert.equal(meta, null)
        assert.deepEqual(diagnostics.map(issue => [issue.code, source.slice(issue.from, issue.to)]), [['E06', scalar]])
      }
    }
    assert.equal(parse('description: "\\uD83D\\uDE00"').meta?.description, '😀')
    assert.equal(parse('description: \'\\uD83D\'').meta?.description, '\\uD83D')
  }
})

test('shared front matter diagnostics use the same messages and ranges in both editors', () => {
  for (const [source, code] of [
    ['正文', 'E02'],
    ['---\ntitle: 标题\nextra: abc\n---\n', 'E18'],
    ['---\nextra: abc\n---\n', 'E19'],
    ['---\ntitle: ""\n---\n', 'E20'],
    ['---\ntitle: " 标题"\n---\n', 'E21'],
  ] as const) {
    const find = (kind: 'story' | 'legal') => parseArchive(source, { kind, lintFormatting: false }).diagnostics.find(issue => issue.code === code)
    const issue = find('story')
    assert.ok(issue)
    assert.doesNotMatch(issue.message, /档案|协议/u)
    assert.deepEqual(find('legal'), issue)
  }
})

test('unresolved content references use a neutral warning for both destinations', () => {
  for (const url of ['story://示例', 'legal://terms']) {
    const source = `${prefix}<link-card src="${url}" />`
    const { diagnostics } = parseArchive(source, { kind: url.startsWith('story:') ? 'story' : 'legal', checkReference: () => false, lintFormatting: false })
    assert.equal(diagnostics.find(issue => issue.code === 'W06')?.message, '内容引用无法解析')
  }
})

test('restricts link-card entry references to the source kind and preserves stored links', () => {
  for (const [kind, url] of [
    ['story', 'legal://terms'], ['story', 'legal-id://42/latest'],
    ['legal', 'story://目标'], ['legal', 'story-id&#58;//123'],
  ] as const) {
    const source = `${prefix}<link-card src="${url}">目标</link-card>`
    const { diagnostics } = parseArchive(source, { kind, lintFormatting: false })
    assert.deepEqual(diagnostics.map(d => [d.code, source.slice(d.from, d.to)]), [['E41', url]])
    const stored = parseArchive(source, { kind, lintFormatting: false, historicalReferences: true })
    assert.deepEqual(stored.diagnostics, [])
    const card = stored.nodes[0]
    assert.ok(card?.type === 'element')
    assert.equal(card.attrs.src, url.replace('&#58;', ':'))
  }
})

test('legal title length has its own code', () => {
  const source = `---\ntitle: ${'字'.repeat(121)}\n---\n`
  assert.deepEqual(parseArchive(source, { kind: 'legal', lintFormatting: false }).diagnostics.map(issue => issue.code), ['LE13'])
})

test('reports legal restrictions before applying story-specific rules', () => {
  const source = '---\ntitle: 协议\n---\n<iframe-card src="bad" />\n<blockquote var="bad">内容</blockquote>'
  const legal = parseArchive(source, { kind: 'legal', lintFormatting: false })
  assert.deepEqual(legal.diagnostics.map(issue => issue.code), ['LE10', 'LE11'])
})

test('parses the five metadata fields and offsets in a CRLF source', () => {
  const source = '---\r\ntitle: 试作\r\nlabels:\r\n  - 必看\r\n  - /顶级\r\ntime: 2024/2/29 ~ 2024/3/1\r\ndescription: 一段说明\r\ncover: att://封面.jpg\r\n---\r\n\r\n<p>正篇</p>'
  const frontMatter = splitFrontMatter(source)
  assert.equal(frontMatter.status, 'complete')
  assert.equal(source.slice(frontMatter.bodyFrom), '\r\n<p>正篇</p>')
  const cover = frontMatter.fields.find(field => field.name === 'cover')!
  assert.equal(source.slice(cover.valueFrom, cover.valueTo), 'att://封面.jpg')
  const labels = frontMatter.fields.find(field => field.name === 'labels')!
  assert.deepEqual(labels.items?.map(item => [source.slice(item.from, item.to), item.value, item.style]), [['必看', '必看', 'plain'], ['/顶级', '/顶级', 'plain']])
  const archive = parseArchive(source)
  assert.deepEqual(archive.meta, { title: '试作', labels: ['必看', '/顶级'], time: '2024/2/29 ~ 2024/3/1', description: '一段说明', cover: 'att://封面.jpg' })
  assert.deepEqual(archive.diagnostics, [])
  assert.equal(archive.nodes[1]?.from, source.indexOf('<p>'))
})

test('keeps an indented fence and literal whitespace inside a YAML block scalar', () => {
  const source = '---\ntitle: "试作: 下一章" # 注释\ndescription: |-\n  第一行  \n  ---\n  最后\n---\n<p>正文</p>'
  const scan = scanFrontMatter(source)
  assert.equal(scan.status, 'complete')
  assert.equal(source.slice(scan.bodyFrom), '<p>正文</p>')
  const document = parseArchive(source)
  assert.deepEqual(document.frontMatter.literalRanges.map(range => source.slice(range.from, range.to)), ['|-\n  第一行  \n  ---\n  最后\n'])
  assert.deepEqual(document.diagnostics, [])
  assert.equal(document.meta?.title, '试作: 下一章')
  assert.equal(document.meta.description, '第一行  \n---\n最后')
})

test('reports on the precise YAML keys, values and label lines that fail validation', () => {
  const source = `---\ntitle: true\nlabels:\n- #置顶\n- 123\n- 多词标签\n- '多词标签'\n- >-\n  跨行\n  标签\nlegacy: value\n---\n<p>正文</p>`
  const document = parseArchive(source)
  const issues = document.diagnostics.filter(issue => issue.source === 'front-matter')
  assert.equal(document.meta, null)
  assert.equal(publicArchive(document), null)
  for (const [slice, message, severity] of [
    ['true', 'title 需填写 YAML 字符串', 'error'],
    ['-', '标签必须是非空字符串', 'error'],
    ['123', '标签必须是非空字符串', 'error'],
    ['-', '标签列表项应缩进两个空格', 'warning'],
    ['\'多词标签\'', '标签有重复项', 'warning'],
    ['>-\n  跨行\n  标签\n', '每个标签必须写在一行内', 'error'],
    ['legacy', '未知的摘要字段 legacy', 'error'],
  ]) {
    assert.ok(issues.some(issue => source.slice(issue.from, issue.to) === slice && issue.message === message && issue.severity === severity), message)
  }
})

test('requires one YAML mapping without aliases or explicit tags and only accepts block labels', () => {
  for (const [yaml, message] of [
    ['- title\n- 内容', /字段映射/],
    ['title: 开头\n"title": 重复', /字段重复/],
    ['title: 开头\n...\ncover: /cover.png', /一份 YAML 文档/],
    ['title: [开头', /YAML 语法错误/],
    ['title: &private 开头\nlabels:\n  - *private', /YAML 别名/],
    ['title: !custom 开头', /YAML 标签或锚点/],
    ['title: !!str true', /YAML 标签或锚点/],
    ['title: 开头\nlabel: 以空格分开的旧标签', /^未知的摘要字段 label$/],
    ['title: 开头\nlabels: 一句话', /逐行填写/],
    ['title: 开头\nlabels: [一, 二]', /逐行填写/],
    ['title: 开头\nlabels:\n  -\n    另起一行', /一行内/],
    ['title: 开头\nlabels:\n  - "一\\n二"', /一行内/],
  ] as const) {
    const document = parseArchive(`---\n${yaml}\n---\n<p>作品</p>`)
    assert.equal(document.meta, null, yaml)
    assert.ok(document.diagnostics.some(issue => issue.source === 'front-matter' && issue.severity === 'error' && message.test(issue.message)), yaml)
  }

  const empty = parseArchive('---\ntitle: 开头\nlabels: []\n---\n')
  assert.deepEqual(empty.meta?.labels, [])
  assert.deepEqual(empty.diagnostics, [])
  const ordered = parseArchive('---\ntitle: 开头\nlabels:\n  - 多词标签\n  - 两个 词\n  - /置顶\n---\n')
  const publicMeta = publicArchive(ordered)?.meta
  assert.deepEqual(publicMeta?.labels, ['多词标签', '两个 词', '/置顶'])
  assert.notEqual(publicMeta?.labels, ordered.meta?.labels)
})

test('accepts plain slash special labels and rejects retired spellings', () => {
  for (const label of archiveSpecialLabels) {
    const current = parseArchive(`---\ntitle: 样例\nlabels:\n  - ${label} # 注释\n---\n`)
    assert.deepEqual(current.meta?.labels, [label])
    assert.deepEqual(current.diagnostics, [])

    const legacy = `---\ntitle: 样例\nlabels:\n  - '#${label.slice(1)}' # 注释\n---\n`
    const document = parseArchive(legacy)
    const [issue] = document.diagnostics
    assert.equal(issue?.message, '特殊标签格式无效')
    assert.equal(legacy.slice(issue.from, issue.to), `'#${label.slice(1)}'`)
    assert.equal(document.meta, null)
  }
  const ordinary = parseArchive(`---\ntitle: 样例\nlabels:\n  - /训练\n  - 训练/录像\n  - '#记录'\n---\n`)
  assert.deepEqual(ordinary.meta?.labels, ['/训练', '训练/录像', '#记录'])
  assert.deepEqual(ordinary.diagnostics, [])
})

test('requires a closed header, a plain title and a direct cover URL', () => {
  const unclosed = parseArchive('---\ntitle: 标题\n<p>不在正文</p>')
  assert.equal(unclosed.frontMatter.status, 'unclosed')
  assert.deepEqual(unclosed.nodes, [])
  assert.equal(publicArchive(unclosed), null)
  for (const field of ['title: <good>隐藏</good>', 'cover: ![旧标签](att://封面.jpg)', 'cover: data:image/PNG;base64,abc', 'time: 2026/2/29', 'time: 2026/2 ~ 2026/3/1', 'title: 重复']) {
    const archive = parseArchive(`---\ntitle: 样例\n${field}\n---\n<p>正文</p>`)
    assert.equal(archive.meta, null, field)
    assert.equal(publicArchive(archive), null, field)
    assert.equal(archive.structureValid, true, field)
  }
})

test('uses the same literal archive title rules in front matter and content references', () => {
  const title = 'Alice\'s: [草稿]*| @队 =`A`'
  const cover = 'att://相册 [新版]/合影 @1.png'
  const source = `---\ntitle: ${JSON.stringify(title)}\ncover: ${cover}\n---\n<link-card src="story://${title}">草稿</link-card>`
  const archive = parseArchive(source, { checkReference: reference => reference.target === title || reference.target === cover.slice('att://'.length) })
  assert.deepEqual(archive.diagnostics, [])
  assert.equal(archive.meta?.title, title)
  assert.equal(archive.meta.cover, cover)
  const [link] = archive.nodes
  assert.equal(link?.type, 'element')
  assert.equal(link.attrs.src, `story://${title}`)

  for (const invalid of [' 草稿', '草稿 ', '\t草稿', '草\u00A0稿', '草稿&副本', '草稿"副本', '草稿<副本>', '目录/草稿', '草稿%2F副本']) {
    const source = `---\ntitle: ${JSON.stringify(invalid)}\n---\n<p>正文</p>`
    const archive = parseArchive(source)
    assert.equal(archive.meta, null, invalid)
    assert.ok(archive.diagnostics.some(issue => issue.source === 'front-matter' && issue.severity === 'error'), invalid)
  }
})

test('allows literal spaces only in internal reference targets', () => {
  assert.equal(isArchiveUrl('att://相册 [新版]/合影 @1.png', 'media'), true)
  assert.equal(isArchiveUrl('story://比赛 规则', 'link'), true)
  assert.equal(isArchiveUrl('story://比赛 规则', 'attachment'), false)
  assert.equal(isArchiveUrl('story://比赛\t规则', 'link'), false)
  assert.equal(isArchiveUrl('att://相册 /合影.png', 'media'), false)
  assert.equal(isArchiveUrl('https://example.test/合 影.png', 'media'), false)
  assert.equal(isArchiveUrl('https://example.test/合%20影.png', 'media'), true)
})

test('parses self-closing file cards and gives links and labels exact source ranges', () => {
  const body = '<file-card src="att://图&#46;jpg" />\n<link-card src="story://档案"><em>标题</em></link-card>'
  const archive = parseArchive(prefix + body, { tree: archiveHtmlParser.parse(body) })
  assert.deepEqual(archive.diagnostics, [])
  const [file, , link] = archive.nodes
  assert.equal(file?.type, 'element')
  assert.equal(link?.type, 'element')
  assert.equal(file.attrs.src, 'att://图.jpg')
  assert.deepEqual(file.children, [])
  const attr = file.attributes[0]!
  assert.equal((prefix + body).slice(attr.valueFrom, attr.valueTo), 'att://图&#46;jpg')
  assert.equal(link.attrs.src, 'story://档案')
  assert.equal((prefix + body).slice(link.closeName?.from, link.closeName?.to), 'link-card')
})

test('accepts paired or self-closing resource cards while requiring pairs for other tags', () => {
  const cases = [
    ['file-card', 'att://说明.txt'],
    ['image-card', 'att://配图.png'],
    ['link-card', 'story://说明'],
    ['content-card', 'story://说明'],
    ['iframe-card', 'https://player.bilibili.com/player.html?bvid=BV1'],
  ] as const
  for (const [tag, src] of cases) {
    const content = `<${tag} src="${src}"><em>图注</em></${tag}>`
    const source = `${prefix}${content}\n<${tag} src="${src}" />`
    const archive = parseArchive(source)
    assert.equal(archive.structureValid, true, tag)
    assert.deepEqual(archive.diagnostics, [], tag)
    const [paired, , selfClosing] = archive.nodes
    assert.ok(paired?.type === 'element' && selfClosing?.type === 'element')
    assert.equal(paired.tag, tag)
    assert.equal(source.slice(paired.openTo, paired.closeFrom), '<em>图注</em>')
    assert.equal(selfClosing.tag, tag)
    assert.deepEqual(selfClosing.children, [])
    assert.equal(selfClosing.closeFrom, undefined)
  }
  const file = parseArchive(`${prefix}<file-card src="att://说明.txt" alt="说明"><p>图注 <good>机密</good></p></file-card>`)
  assert.deepEqual(file.diagnostics, [])
  const [element] = file.nodes
  assert.ok(element?.type === 'element')
  assert.equal(element.attrs.alt, '说明')
  assert.deepEqual(element.children.map(child => child.type === 'element' && child.tag), ['p'])
  const projected = JSON.stringify(publicArchive(file))
  assert.match(projected, /图注/u)
  assert.doesNotMatch(projected, /机密/u)
  const story = parseArchive(`${prefix}<content-card src="story://说明"><p>档案图注</p></content-card>`)
  assert.deepEqual(story.diagnostics, [])
  for (const tag of ['good', 'carousel', 'p']) {
    const invalid = parseArchive(`${prefix}<${tag} />`)
    assert.equal(invalid.structureValid, false, tag)
  }
})

test('the retired story-card tag is not an alias for content-card', () => {
  const archive = parseArchive(`${prefix}<story-card src="story-id://1" />`)
  assert(archive.diagnostics.some(issue => issue.code === 'E34'))
})

test('content cards require src and only retain story references', () => {
  const missing = parseArchive(`${prefix}<content-card />`)
  assert.deepEqual(missing.diagnostics.map(issue => issue.code), ['E40'])
  for (const src of ['legal-id://7/2', 'att://相册', 'https://example.test/story', '#故事']) {
    const archive = parseArchive(`${prefix}<content-card src="${src}" />`)
    const [node] = archive.nodes
    assert.ok(node?.type === 'element' && node.attrs.src === undefined, src)
    assert.match(archive.diagnostics[0]?.message ?? '', /story:\/\//u, src)
  }
})

test('removes nested code block scaffolding while retaining relative code indentation and raw ranges', () => {
  const body = '<section>\r\n  <pre><code>\r\n    if (a &lt; b) {\r\n      return a;\r\n\r\n    }\r\n  </code></pre>\r\n</section>'
  const source = prefix + body
  const archive = parseArchive(source)
  assert.deepEqual(archive.diagnostics, [])
  const section = archive.nodes[0]
  assert.equal(section?.type, 'element')
  const pre = section.children.find(node => node.type === 'element')
  assert.equal(pre?.type, 'element')
  assert.equal(pre.tag, 'pre')
  const code = pre.children[0]
  assert.equal(code?.type, 'element')
  const text = code.children[0]
  assert.equal(text?.type, 'text')
  const expected = 'if (a < b) {\r\n  return a;\r\n\r\n}'
  assert.equal(text.text, expected)
  assert.equal(source.slice(text.from, text.to), '\r\n    if (a &lt; b) {\r\n      return a;\r\n\r\n    }\r\n  ')
  const publicJson = JSON.stringify(publicArchive(archive))
  assert.ok(publicJson.includes(JSON.stringify(expected)))
  assert.doesNotMatch(publicJson, /openFrom|closeFrom|\bfrom\b/)
})

test('dedents aligned plain pre blocks and keeps nonmatching literal layouts', () => {
  for (const [body, expected] of [
    ['<pre>\n  one\n    two\n</pre>', 'one\n  two'],
    ['<pre>\n  one\n \n  \ttwo\n</pre>', 'one\n \n\ttwo'],
    ['<pre>\n\n    one\n  \n</pre>', '\n  one\n'],
    ['<pre>\n  \n</pre>', ''],
    ['<pre>  one\n  two</pre>', '  one\n  two'],
    ['<pre>\n one\n    two\n</pre>', '\n one\n    two\n'],
    ['<pre>\n  one\n  </pre>', '\n  one\n  '],
    ['<pre>\n  one\n</pre><p>另段</p>', '\n  one\n'],
  ]) {
    const pre = parseArchive(prefix + body).nodes[0]
    assert.equal(pre?.type, 'element')
    const text = pre.children[0]
    assert.equal(text?.type, 'text')
    assert.equal(text.text, expected)
  }
})

test('removes separate pre and code alignment without swallowing unusual wrapper content', () => {
  for (const [body, expected] of [
    ['<pre>\n  <code>\n    one\n      two\n  </code>\n</pre>', ['', 'one\n  two', '']],
    ['<pre>\n <code>\n    one\n      two\n  </code>\n</pre>', ['\n ', '\n    one\n      two\n  ', '\n']],
    ['<pre>\n  <code>\n   one\n  </code>\n</pre>', ['\n  ', '\n   one\n  ', '\n']],
  ] as const) {
    const pre = parseArchive(prefix + body).nodes[0]
    assert.equal(pre?.type, 'element')
    const [before, code, trailing] = pre.children
    assert.equal(before?.type, 'text')
    assert.equal(code?.type, 'element')
    assert.equal(code.children[0]?.type, 'text')
    assert.equal(trailing?.type, 'text')
    assert.deepEqual([before.text, code.children[0].text, trailing.text], expected)
  }
})

test('uses one structural level for a joined code opener and keeps real code indentation', () => {
  const examples = [
    '<section><pre><code>\r\n  one\r\n    two\r\n</code></pre></section>',
    '<section>\r\n  <pre><code>\r\n    one\r\n      two\r\n  </code></pre>\r\n</section>',
    '<section>\r\n  <pre>\r\n    <code>\r\n      one\r\n        two\r\n  </code></pre>\r\n</section>',
  ]
  for (const body of examples) {
    const archive = parseArchive(prefix.replaceAll('\n', '\r\n') + body)
    const section = archive.nodes[0]
    assert.equal(section?.type, 'element')
    const pre = section.children.find(node => node.type === 'element' && node.tag === 'pre')
    assert.equal(pre?.type, 'element')
    const code = pre.children.find(node => node.type === 'element' && node.tag === 'code')
    assert.equal(code?.type, 'element')
    const text = code.children[0]
    assert.equal(text?.type, 'text')
    assert.equal(text.text, 'one\r\n  two')
    assert.deepEqual(archive.diagnostics.filter(issue => /缩进/u.test(issue.message)), [])
  }
})

test('respects the different opener and closer indentation when pre and code share one end', () => {
  for (const [body, expected] of [
    ['  <pre><code>\n    one\n      two\n    </code>\n  </pre>', ['one\n  two', '']],
    ['  <pre>\n    <code>\n      one\n        two\n    </code></pre>', ['', 'one\n  two']],
    ['  <pre><code>\n    one\n      two\n   </code>\n  </pre>', ['\n    one\n      two\n   ', '\n  ']],
    ['  <pre><code>\n    one\n      two\n    </code>\n    </pre>', ['\n    one\n      two\n    ', '\n    ']],
    ['  <pre><code>\n    one\n      two\n    </code><!-- keep literal layout -->\n  </pre>', ['\n    one\n      two\n    ', '\n  ']],
  ] as const) {
    const section = parseArchive(`${prefix}<section>\n${body}\n</section>`).nodes[0]
    assert.equal(section?.type, 'element')
    const pre = section.children.find(child => child.type === 'element' && child.tag === 'pre')
    assert.equal(pre?.type, 'element')
    assert.deepEqual(pre.children.map((child) => {
      if (child.type === 'text')
        return child.text
      const text = child.children[0]
      assert.equal(text?.type, 'text')
      return text.text
    }), expected)
  }
})

test('pre formatting cannot turn nested private markup or comments into visible code', () => {
  const archive = parseArchive(`${prefix}<pre><code>\n  前文<!-- 隐藏注释 -->\n  <good>机密文字</good>\n  后文\n</code></pre>`)
  const pre = archive.nodes[0]
  assert.equal(pre?.type, 'element')
  const code = pre.children[0]
  assert.equal(code?.type, 'element')
  assert.equal(code.children[0]?.type, 'text')
  assert.equal(code.children[0].text, '\n  前文')
  const projected = publicArchive(archive)
  assert.ok(projected)
  assert.match(JSON.stringify(projected), /"type":"redacted"/)
  assert.doesNotMatch(JSON.stringify(projected), /隐藏注释|机密文字/)
})

test('projects only public nodes and removes nested good attrs, text and original positions', () => {
  const archive = parseArchive(`${prefix}<p>公开 <link-card src="story://档案"><good title="&lt;/good&gt;">绝密<!-- </good> --><strong>绝密</strong> <file-card src="att://绝密文件.txt" /> <good>二层</good></good> 链接文字</link-card></p><p>后续</p>`)
  assert.deepEqual(archive.diagnostics, [])
  const projected = publicArchive(archive)
  assert.ok(projected)
  const publicJson = JSON.stringify(projected)
  assert.doesNotMatch(publicJson, /绝密|二层|openFrom|closeFrom|headerTo|diagnostics|attributes|"tag":"good"/)
  assert.match(publicJson, /"type":"redacted"/)
  assert.match(publicJson, /公开.*链接文字.*后续/)
})

test('does not publish a recovered or malformed good boundary', () => {
  for (const body of [
    '<good>密文',
    '<good />密文',
    '<good><p>密文</good>后续',
    '<good><strong>密文</good></strong>后续',
    '<good><!-- 密文 </good>后续',
    '<good title="未闭合>密文</good>后续',
    '&nonsense<good>密文</good>; 后续',
    '<good>密文</good/>后续',
    '<good>密文</good extra>后续',
    '</good>后续',
  ]) {
    const archive = parseArchive(prefix + body)
    assert.equal(archive.structureValid, false, body)
    assert.equal(publicArchive(archive), null, body)
  }
})

test('safe URL schemes are validated after attribute entity decoding', () => {
  assert.equal(isArchiveUrl('https://player.bilibili.com/player.html?aid=123', 'iframe'), true)
  assert.equal(isArchiveUrl('https://player.bilibili.com.example.test/player.html', 'iframe'), false)
  assert.equal(isArchiveUrl('att://图册/样例.png', 'media'), true)
  assert.equal(isArchiveUrl('/story/45', 'link'), true)
  for (const body of [
    '<link-card src="javascript&#58;alert(1)">条目</link-card>',
    '<p onclick="example">文字</p>',
    '<script>文字</script>',
    '<file-card src="https://example.test/file.txt" />',
  ]) {
    const archive = parseArchive(prefix + body)
    assert.ok(archive.diagnostics.some(issue => issue.severity === 'error'), body)
    assert.equal(publicArchive(archive), null, body)
  }
})

test('iframe cards accept HTTPS Bilibili URLs and preserve caption markup', () => {
  const player = 'https://player.bilibili.com/player.html?aid=123&page=2#start'
  assert.equal(archiveIframeUrl(player), player)
  assert.equal(archiveIframeUrl('https://player.bilibili.com/player.html'), 'https://player.bilibili.com/player.html')
  assert.equal(archiveIframeUrl('https://player.bilibili.com/player.html#start'), 'https://player.bilibili.com/player.html#start')
  assert.equal(matchArchiveIframe(player)?.provider.id, 'bilibili')

  const body = `<iframe-card src="${player.replace('&', '&amp;')}" width="640"><p>这里有<strong>视频</strong>。</p></iframe-card>`
  const archive = parseArchive(prefix + body)
  assert.deepEqual(archive.diagnostics, [])
  const node = publicArchive(archive)?.nodes[0]
  assert.equal(node?.type, 'element')
  assert.equal(node.tag, 'iframe-card')
  assert.equal(node.attrs.src, player)
  assert.equal(node.attrs.width, '640')
  assert.equal(node.children[0]?.type, 'element')
})

test('rejects the retired iframe protocol on native iframes and iframe cards', () => {
  const alias = 'iframe://player.bilibili.com/player.html?aid=123'
  assert.equal(archiveIframeUrl(alias), null)
  for (const tag of ['iframe', 'iframe-card']) {
    const source = `${prefix}<${tag} src="${alias}"></${tag}>`
    const archive = parseArchive(source)
    assert.deepEqual(archive.diagnostics.map(({ code, severity, from, to }) => [code, severity, source.slice(from, to)]), [['SE17', 'error', alias]])
    assert.equal(archive.diagnostics[0]?.message, '请在 src 中填写受支持的嵌入地址')
    assert.equal(publicArchive(archive), null)
  }
})

test('allows phrasing iframe cards inside paragraphs and keeps block captions outside them', () => {
  const src = 'https://player.bilibili.com/player.html?aid=123'
  assert.deepEqual(parseArchive(`${prefix}<p><iframe-card src="${src}">图注</iframe-card></p>`).diagnostics, [])
  const invalid = parseArchive(`${prefix}<p><iframe-card src="${src}"><blockquote>引用</blockquote></iframe-card></p>`)
  assert.ok(invalid.diagnostics.some(issue => issue.severity === 'error'))
  const native = parseArchive(`${prefix}<p><iframe src="${src}"></iframe></p>`)
  assert.ok(native.diagnostics.some(issue => issue.severity === 'error'))
})

test('invalid player addresses warn and are removed from the public projection', () => {
  for (const src of [
    'https://player.bilibili.com.example.test/player.html',
    'https://player.bilibili.com/other.html',
    'https://player.bilibili.com/player.html-extra?aid=123',
    'https://player.bilibili.com:443/player.html',
    'https://player.bilibili.com/old/../player.html',
    'https://PLAYER.bilibili.com/player.html',
    'HTTPS://player.bilibili.com/player.html',
    'https://host@player.bilibili.com/player.html',
    'http://player.bilibili.com/player.html',
  ]) {
    assert.equal(matchArchiveIframe(src), null, src)
    const source = `${prefix}<iframe-card src="${src}">图注</iframe-card>`
    const archive = parseArchive(source)
    assert.deepEqual(archive.diagnostics.map(({ code, severity, from, to }) => [code, severity, source.slice(from, to)]), [['SW04', 'warning', src]])
    assert.equal(archive.diagnostics[0]?.message, '请在 src 中填写受支持的嵌入地址')
    const node = publicArchive(archive)?.nodes[0]
    assert.equal(node?.type, 'element')
    assert.equal(node.attrs.src, undefined)
    assert.deepEqual(node.children, [{ type: 'text', text: '图注' }])
  }
  const unsafe = parseArchive(`${prefix}<iframe-card src="javascript&#58;alert(1)"></iframe-card>`)
  assert.equal(unsafe.diagnostics[0]?.severity, 'error')
  assert.equal(publicArchive(unsafe), null)
})

test('still checks tag pairing inside unsupported elements', () => {
  const archive = parseArchive(`${prefix}<custom><p>甲<p>乙</p></custom><strong>丙</strong>`)
  assert.equal(archive.structureValid, false)
  assert.ok(archive.diagnostics.some(issue => issue.message.includes('缺少配对的 </p>')))
})

test('paragraph restrictions prevent accidental nesting while warnings still allow publishing', () => {
  assert.equal(canContainParagraph(), true)
  assert.equal(canContainParagraph('good'), true)
  assert.equal(canContainParagraph('li'), true)
  assert.equal(canContainParagraph('p'), false)
  assert.equal(canContainParagraph('ul'), false)
  const archive = parseArchive('---\ntitle: 重复标签\nlabels:\n  - /顶级\n  - /顶级\n---\n<ul>\n  <li><p>文本</p></li>\n</ul>')
  assert.deepEqual(archive.diagnostics.map(issue => issue.severity), ['warning'])
  assert.ok(publicArchive(archive))
})

test('reports the block that implicitly ends an authored paragraph with a matching closing tag', () => {
  const quote = '<blockquote var="warning" title="观看前请调低音量">'
  for (const [body, block] of [
    [`<good><p>机密正文</p></good>\n\n<p>\n${quote}\n  <p>这段视频开头有一声很响的提示音。</p>\n</blockquote></p>`, quote],
    ['<section><p>前文<ul><li>列表项</li></ul>后文<!-- 注释 --></p></section>', '<ul>'],
    ['<p><p>内段落</p></p>', '<p>'],
  ] as const) {
    const source = prefix + body
    for (const lintFormatting of [true, false]) {
      const archive = parseArchive(source, { lintFormatting })
      const errors = archive.diagnostics.filter(issue => issue.severity === 'error')
      assert.deepEqual(errors.map(issue => [issue.code, issue.from, source.slice(issue.from, issue.to)]), [
        ['E35', source.lastIndexOf(block), block],
      ])
      assert.match(errors[0]!.message, /HTML 解析会在此处提前结束 <p>/u)
      assert.equal(archive.structureValid, false)
      assert.equal(publicArchive(archive), null)
    }
  }
})

test('keeps genuine paragraph pairing errors outside the recovered pair', () => {
  for (const [body, codes] of [
    ['<p>前文</p><blockquote>引用</blockquote></p>', ['E26']],
    ['<p>前文<blockquote>引用</blockquote>', ['E28']],
    ['<div><p>前文</div><blockquote>引用</blockquote></p>', ['E28', 'E26']],
    ['<p><blockquote>引用</blockquote></p></p>', ['E35', 'E26']],
    ['<p><blockquote>引用</blockquote></p extra="1">', ['E28', 'E26', 'E24']],
    ['<p><blockquote title="</p>">引用 <!-- </p> --> &lt;/p&gt;</blockquote>', ['E28']],
  ] as const) {
    const archive = parseArchive(prefix + body, { lintFormatting: false })
    assert.deepEqual(archive.diagnostics.map(issue => issue.code), codes, body)
  }
})

test('pinpoints implicit closure across lists, tables and ruby annotations', () => {
  const cell = '<td>内容</td>'
  const row = `<tr>${cell}</tr>`
  const cases = [
    ['<ul>', 'li', 'li', '列表项', '</ul>'],
    ... ['dt', 'dd'].flatMap(outer => ['dt', 'dd'].map(inner => ['<dl>', outer, inner, '词条', '</dl>'])),
    ... ['rt', 'rp'].flatMap(outer => ['rt', 'rp'].map(inner => ['<ruby>字', outer, inner, '注音', '</ruby>'])),
    ... [['thead', 'tbody'], ['thead', 'tfoot'], ['tbody', 'tbody'], ['tbody', 'tfoot'], ['tfoot', 'tbody']]
      .map(([outer, inner]) => ['<table>', outer, inner, row, '</table>']),
    ['<table><tbody>', 'tr', 'tr', cell, '</tbody></table>'],
    ... ['td', 'th'].flatMap(outer => ['td', 'th'].map(inner => ['<table><tbody><tr>', outer, inner, '单元格', '</tr></tbody></table>'])),
  ]
  for (const [before, outer, inner, content, after] of cases) {
    const source = `${prefix}${before}<${outer}><${inner}>${content}</${inner}></${outer}>${after}`
    const archive = parseArchive(source, { lintFormatting: false })
    assert.deepEqual(archive.diagnostics.map(({ code, from, to }) => [code, source.slice(from, to)]), [['E35', `<${inner}>`]], source)
    assert.equal(archive.structureValid, false)
    assert.equal(publicArchive(archive), null)
  }
})

test('reports actual nesting at each source opening and leaves other structural errors visible', () => {
  const repeated = `${prefix}<p><p><p>内段落</p></p></p>`
  assert.deepEqual(parseArchive(repeated, { lintFormatting: false }).diagnostics.map(({ code, from }) => [code, from]), [
    ['E35', prefix.length + 3],
    ['E35', prefix.length + 6],
  ])
  const unsupported = parseArchive(`${prefix}<p><address>内容</address></p>`, { lintFormatting: false })
  assert.deepEqual(unsupported.diagnostics.map(issue => issue.code), ['E35', 'E34'])
})

test('does not report an enclosing row group as unmatched when it took a displaced same-name close', () => {
  const source = `${prefix}<table><tbody><tr><td><tbody><tbody><tr><td>内</td></tr></tbody></tbody></td></tr></tbody></table>`
  const archive = parseArchive(source, { lintFormatting: false })
  assert.ok(archive.diagnostics.some(issue => issue.code === 'E35' && issue.source === 'html'))
  assert.ok(archive.diagnostics.every(issue => issue.code !== 'E26' && issue.code !== 'E28'))
  assert.equal(publicArchive(archive), null)
})

test('reports a stray closer without blaming an enclosing pair closed by parser recovery', () => {
  for (const [body, closer] of [
    ['<p>前文<br></br></p>', '</br>'],
    ['<ul><li>列表项</span></li></ul>', '</span>'],
    ['<table><tbody><tr><td>单元格</hr></td></tr></tbody></table>', '</hr>'],
  ] as const) {
    const source = prefix + body
    const archive = parseArchive(source, { lintFormatting: false })
    assert.deepEqual(archive.diagnostics.map(({ code, from, to }) => [code, source.slice(from, to)]), [['E26', closer]])
    assert.equal(archive.structureValid, false)
    assert.equal(publicArchive(archive), null)
  }
  const archive = parseArchive(`${prefix}<p><img src="/a.png"></img></p>`, { lintFormatting: false })
  assert.match(archive.diagnostics[0]!.message, /<img> 是空元素/u)
})

test('card shapes adapt to their parents and explicit direct table rows are accepted', () => {
  const body = [
    '<p>图在这里 <image-card src="att://示意.png">图注</image-card></p>',
    '<carousel><image-card src="att://示意.png"><p>完整说明</p></image-card></carousel>',
    '<table>\n  <tr><td>1</td></tr>\n</table>',
  ].join('\n\n')
  assert.deepEqual(parseArchive(prefix + body).diagnostics, [])
  const invalid = parseArchive(`${prefix}<p><image-card src="att://示意.png"><p>图注</p></image-card></p>`)
  assert.equal(publicArchive(invalid), null)
})

test('blockquote variants and plain-text titles are optional and scoped to the quote', () => {
  const body = '<blockquote var="warning" title=" &lt;b&gt;标题&lt;/b&gt; "><p>首段</p></blockquote><blockquote><p>正文</p></blockquote>'
  const doc = parseArchive(prefix + body, { lintFormatting: false })
  assert.deepEqual(doc.diagnostics, [])
  const [alert, plain] = doc.nodes
  assert.equal(alert?.type, 'element')
  assert.deepEqual(alert.attrs, { var: 'warning', title: ' <b>标题</b> ' })
  assert.equal(plain?.type, 'element')
  assert.deepEqual(plain.attrs, {})

  const bad = `${prefix}<blockquote var="caution"><p>正文</p></blockquote><p var="tip">正文</p>`
  const errors = parseArchive(bad, { lintFormatting: false }).diagnostics
  assert.deepEqual(errors.map(issue => [issue.code, bad.slice(issue.from, issue.to)]), [['SE18', 'caution'], ['E38', 'var="tip"']])
})

test('list and table structure tags require their direct parent even inside flow content', () => {
  const tags = ['li', 'dt', 'dd', 'caption', 'colgroup', 'col', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td']
  for (const tag of tags) {
    const opener = tag === 'col' ? '<col />' : `<${tag}>`
    const element = tag === 'col' ? opener : `${opener}</${tag}>`
    for (const body of [element, `<div>${element}</div>`]) {
      const source = prefix + body
      const doc = parseArchive(source, { lintFormatting: false })
      const [issue] = doc.diagnostics
      assert.equal(issue?.code, 'E35', body)
      assert.equal(source.slice(issue.from, issue.to), opener)
      assert.equal(publicArchive(doc), null)
    }
  }

  for (const body of [
    '<ul><li>外项<div><li>内项</li></div>后续文字</li></ul>',
    '<dl><dd>解释<div><dt>新词</dt></div>后续文字</dd></dl>',
    '<dl><dd>解释<div><dd>新解释</dd></div>后续文字</dd></dl>',
    '<table><tr><td><good><tr><td>内行</td></tr></good></td></tr></table>',
  ]) {
    const doc = parseArchive(`${prefix}${body}<p>末段</p>`)
    assert.deepEqual(doc.diagnostics.filter(issue => issue.severity === 'error').map(issue => issue.code), ['E35'], body)
    assert.equal(publicArchive(doc), null)
  }

  for (const body of [
    '<ul><li><ol><li>内项</li></ol></li></ul>',
    '<dl><dt>词条</dt><dd><dl><dt>内词</dt><dd>内释</dd></dl></dd></dl>',
    '<table><caption>表题</caption><colgroup><col /></colgroup><thead><tr><th>名</th></tr></thead><tbody><tr><td><table><tr><td>内表</td></tr></table></td></tr></tbody><tfoot><tr><td>末</td></tr></tfoot></table>',
  ]) {
    assert.ok(publicArchive(parseArchive(prefix + body)), body)
  }
})

test('misplaced container text diagnostics start at its content rather than surrounding line breaks', () => {
  const cases = [
    ['<ul>\n  误贴正文\n  <li>一</li>\n</ul>', '误贴正文'],
    ['<table>\r\n  <tr><td>甲</td></tr>\r\n  误贴正文\r\n  <tr><td>乙</td></tr>\r\n</table>', '误贴正文'],
    ['<table>\n  <!-- 说明 -->\n  &#32;&nbsp;&#9;\n  <tr><td>甲</td></tr>\n</table>', '&nbsp;'],
  ] as const
  for (const [body, text] of cases) {
    const source = `---\ntitle: 样例\n---\n${body}`
    const issues = parseArchive(source).diagnostics.filter(issue => issue.severity === 'error')
    const start = source.indexOf(text)
    assert.deepEqual(issues.map(({ code, from, to }) => [code, from, to]), [['E36', start, start + text.length]], source)
  }
})

test('table structure allows only HTML whitespace after decoding text entities', () => {
  for (const [before, after] of [
    ['<table>', '<tr><td>数据</td></tr></table>'],
    ['<table><colgroup>', '<col /></colgroup></table>'],
    ['<table><thead>', '<tr><th>表头</th></tr></thead></table>'],
    ['<table><tbody>', '<tr><td>数据</td></tr></tbody></table>'],
    ['<table><tfoot>', '<tr><td>合计</td></tr></tfoot></table>'],
    ['<table><tr>', '<td>数据</td></tr></table>'],
  ] as const) {
    for (const space of ['&nbsp;', '&#x3000;', '\u2003']) {
      const source = prefix + before + space + after
      for (const lintFormatting of [true, false]) {
        const doc = parseArchive(source, { lintFormatting })
        const errors = doc.diagnostics.filter(issue => issue.severity === 'error')
        assert.deepEqual(errors.map(issue => [issue.code, source.slice(issue.from, issue.to)]), [['E36', space]], source)
        assert.equal(publicArchive(doc), null)
      }
    }
    assert.ok(publicArchive(parseArchive(`${prefix}${before} \t\r\n&#12;&#13;${after}`)))
  }
  const table = publicArchive(parseArchive(`${prefix}<table><caption>&nbsp;</caption><tr><th>&#x3000;</th><td>&#8195;</td></tr></table>`))
  assert.ok(table)
  assert.deepEqual(JSON.stringify(table.nodes).match(/[\u00A0\u2003\u3000]/gu), ['\u00A0', '\u3000', '\u2003'])
})

test('layout whitespace matches HTML input preprocessing while retaining its authored offsets', () => {
  const padding = ' \r\n&#13;\t'
  const nested = [
    ['<table><tbody>', '<tr><td>数据</td></tr></tbody></table>'],
    ['<table><tr>', '<td>数据</td></tr></table>'],
    ['<div><ul>', '<li>列表项</li></ul></div>'],
  ] as const
  for (const [before, after] of nested) {
    const source = prefix + before + padding + after
    const outer = parseArchive(source).nodes[0]
    assert.equal(outer?.type, 'element')
    const inner = outer.children[0]
    assert.equal(inner?.type, 'element')
    const whitespace = inner.children[0]
    assert.equal(whitespace?.type, 'text')
    assert.equal(whitespace.text, ' \n\n\t')
    assert.equal(source.slice(whitespace.from, whitespace.to), padding)
  }
  const pre = parseArchive(`${prefix}<pre>x&#13;y</pre>`).nodes[0]
  assert.equal(pre?.type, 'element')
  assert.equal(pre.children[0]?.type === 'text' && pre.children[0].text, 'x\ry')
})
