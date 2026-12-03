import type { MarkdownNode } from './core.ts'
import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- The standalone package runs these tests with Node.
import { test as nodeTest } from 'node:test'
import { createMarkdown } from './core.ts'
import { pendingLinkKind } from './syntax.ts'

const markdown = createMarkdown()

function all(nodes: readonly MarkdownNode[]): MarkdownNode[] {
  return nodes.flatMap(node => [node, ... all(node.titleNodes ?? []), ... all(node.children ?? [])])
}

nodeTest('projects nested labels and source ranges from the same parser used in the editor', () => {
  const source = '🚀\r\n\r\n[[<good>对的对的</good> 这期神了](att://内层.txt)](att://外层.txt)\r\n[](att://外层.txt)'
  const tree = markdown.language.language.parser.parse(source)
  const document = markdown.project(source, tree)
  assert.deepEqual(document, markdown.parse(source))
  assert.deepEqual(document.references.map(ref => ref.destination.value), ['att://外层.txt', 'att://内层.txt', 'att://外层.txt'])
  const [outer, inner, card] = document.references
  assert.equal(outer?.destination.from, source.indexOf('att://外层.txt'))
  assert.equal(card?.destination.from, source.lastIndexOf('att://外层.txt'))
  assert.equal(source.slice(inner?.destination.from, inner?.destination.to), 'att://内层.txt')
  assert.deepEqual(all(document.nodes).filter(node => node.kind === 'link').map(node => node.children?.length), [1, 2, 0])
  assert.equal(document.unparsedPrivateBoundary, false)
})

nodeTest('reference spans exclude titles and decode escaped or entity-bearing addresses', () => {
  const source = String.raw`[<span title="]">说明</span>](att://file\.txt '说明') [[内](att://x]yz "标题]")](<content://甲 乙> (标题)) <a title="href=bad" href="att://&#102;ile.txt">原生</a> [<code>]</code>](att://代码标题)`
  const document = markdown.parse(source)
  const actual = document.references.map(({ destination }) => {
    assert.equal(source.slice(destination.from, destination.to), destination.raw)
    return destination.value
  })
  assert.deepEqual(actual, ['att://file.txt', 'content://甲 乙', 'att://x]yz', 'att://file.txt', 'att://代码标题'])
})

nodeTest('collects links only in Markdown scopes with a rendered link', () => {
  const source = [
    '- ~~~',
    '  [代码示例](att://示例.txt)',
    '  ~~~',
    '- [正文](att://实际.txt)',
    '',
    '>     [代码示例](att://示例.txt)',
    '',
    '段落首行',
    '    [续行](att://续行.txt)',
    '',
    '[跨段',
    '',
    '文字](att://失效.txt)',
    '',
    '<kbd>[文字](att://按键.txt)</kbd><samp>[文字](content://示例)</samp><code>[文字](att://代码.txt)</code>',
    '',
    '[定义]: att://失效.txt',
    '[简写][定义] [折叠][]',
  ].join('\n')
  assert.deepEqual(markdown.parse(source).references.map(ref => ref.destination.value), ['att://实际.txt', 'att://续行.txt', 'att://按键.txt', 'content://示例'])
})

nodeTest('isolates adjacent HTML caption items during emphasis pairing', () => {
  const source = '![<li>*首项</li><li>次项*</li><li>的**『团队协作』模式**</li>](/image.png)'
  const [image] = markdown.parse(source).nodes
  assert.equal(image?.kind, 'image')
  assert.deepEqual(image.children?.map(item => item.children?.map(child => child.text ?? child.kind)), [['*首项'], ['次项*'], ['的', 'strong']])
})

nodeTest('single-line rich captions keep their image and nested reference ranges', () => {
  const source = '![<ul><li>开局时每队把棋子放回两边。</li><li>图注也支持 **强调** 和 [规则附件](att://规则.txt)。</li></ul>](att://场地.png)'
  const tree = markdown.language.language.parser.parse(source)
  assert.match(tree.toString(), /Image\(.*HtmlWrapper\(.*StrongEmphasis\(.*Link\(.*URL/)
  const document = markdown.project(source, tree)
  assert.deepEqual(document.references.map(({ kind, destination }) => [kind, source.slice(destination.from, destination.to)]), [
    ['image', 'att://场地.png'],
    ['link', 'att://规则.txt'],
  ])
  const nodes = all(document.nodes)
  assert.equal(nodes.filter(({ tag }) => tag === 'li').length, 2)
  assert.equal(nodes.find(({ kind }) => kind === 'strong')?.children?.[0]?.text, '强调')
})

nodeTest('direct links and images cannot span source line breaks', () => {
  for (const lineBreak of ['\n', '\r\n', '\r']) {
    const caption = ['![', '<ul><li>[规则附件](att://规则.txt)</li></ul>', '](att://场地.png)'].join(lineBreak)
    const tree = markdown.language.language.parser.parse(caption)
    assert.doesNotMatch(tree.toString(), /Image\(/, caption)
    assert.deepEqual(markdown.project(caption, tree).references.map(ref => ref.destination.value), ['att://规则.txt'])

    const forms = [
      ['[正文', '下行](att://换行.txt)'],
      ['[链接](', 'att://换行.txt)'],
      ['[链接](att://换行.txt', ')'],
      ['[链接](<att://换', '行.txt>)'],
      ['[链接](att://换行.txt "跨行', '标题")'],
      ['[正文 `跨行', '` 代码](att://换行.txt)'],
      ['[正文 <!--跨行', '--> 注释](att://换行.txt)'],
    ]
    for (const lines of forms) {
      const source = [... lines, '[同一行](att://正常.txt)'].join(lineBreak)
      assert.deepEqual(markdown.parse(source).references.map(ref => ref.destination.value), ['att://正常.txt'], source)
    }
  }
})

nodeTest('unclosed image labels retain Markdown paragraph, list, quote and code boundaries', () => {
  const sources = [
    '![\n\n说明\n](att://图.png)',
    '![\n- 另起列表\n](att://图.png)',
    '![\n> 另起引用\n](att://图.png)',
    '![\n## 另起标题\n](att://图.png)',
    '![\n~~~\n[代码](att://代码.txt)\n~~~\n](att://图.png)',
    '![\n<!-- 注释 -->\n](att://图.png)',
    '![\n<table>未启用标签</table>\n](att://图.png)',
    '> ![\n\n](att://图.png)',
  ]
  for (const source of sources)
    assert.deepEqual(markdown.parse(source).references, [], source)
})

nodeTest('ordinary HTML still interrupts a paragraph outside a pending label', () => {
  for (const line of ['正文', '[闭合](att://正文.txt)', String.raw`正文\[转义`, '正文 `[代码`']) {
    const tree = markdown.language.language.parser.parse(`${line}\n<ul><li>独立 HTML</li></ul>`)
    assert.equal(tree.topNode.getChildren('Paragraph').length, 2, line)
  }
  const htmlOnly = createMarkdown({ modules: ['html'] })
  const tree = htmlOnly.language.language.parser.parse('![\n<ul><li>独立 HTML</li></ul>\n](att://图.png)')
  assert.equal(tree.topNode.getChildren('Paragraph').length, 2)
})

nodeTest('recognizes incomplete destinations with the same label scanner', () => {
  const lookup = (prefix: string) => pendingLinkKind(prefix, prefix.lastIndexOf(']('))
  assert.equal(lookup('![<ul title="]"><li>图注</li></ul>](att://'), 'image')
  assert.equal(lookup('[[内部](att://规则.txt)](<content://甲 乙'), 'link')
  assert.equal(lookup(String.raw`\![引用](att://`), 'link')
  assert.equal(lookup('![\n<ul title="]"><li>图注</li></ul>\n](att://'), undefined)
  assert.equal(lookup('[链接](\r\natt://'), undefined)
  assert.equal(lookup('![\n<!-- ![literal](att://'), undefined)
  assert.equal(lookup('没有开头](att://'), undefined)
})

nodeTest('adds fullwidth emphasis without turning literal emoji flanks into emphasis', () => {
  const shape = (source: string) => all(markdown.parse(source).nodes).map(node => node.kind)
  assert.deepEqual(shape('的**『团队协作』模式**'), ['paragraph', 'text', 'strong', 'text'])
  assert.deepEqual(shape('甲**🚀词**乙'), ['paragraph', 'text'])
  assert.deepEqual(shape('。**字*。*'), ['paragraph', 'text', 'emphasis', 'emphasis', 'text', 'text'])
  assert.deepEqual(shape('**甲**~~乙~~'), ['paragraph', 'strong', 'text', 'strike', 'text'])
  assert.deepEqual(shape('甲__『甲』乙__乙'), ['paragraph', 'text'])
})

nodeTest('flags unresolved privacy markers and preserves parsed private nodes in alert titles', () => {
  for (const source of ['<good>未闭合', '<good>跨段落\n\n机密</good>', '<good><b>交错</good>更多</b>'])
    assert.equal(markdown.parse(source).unparsedPrivateBoundary, true, source)
  for (const source of [
    '<good>保密 `</good>` 仍然保密</good>',
    '<good>保密 <!-- </good> --> 仍然保密</good>',
    '<good><span title="</good>">仍然保密</span></good>',
    '<good>公开容器中的机密 [引用](att://文本.txt)</good>',
    '[[<good>机密</good>](att://内.txt)](att://外.txt)',
    '> <good>机密\r\n> 续行</good>',
    '- <good>机密\r\n  续行</good>',
    '<code><good>机密</good></code>',
    '<span title="<good>引号">字面</span>',
    '<span title=\'<good>引号\'>字面',
    '~~~\n<good>代码\n~~~',
    '\\<good>转义',
  ])
    assert.equal(markdown.parse(source).unparsedPrivateBoundary, false, source)

  const document = markdown.parse('> [!NOTE] <good>标题机密</good>\n> 公开正文')
  assert.equal(document.unparsedPrivateBoundary, false)
  assert.equal(document.nodes[0]?.kind, 'alert')
  assert.equal(document.nodes[0]?.titleNodes?.[0]?.kind, 'good')
  assert.equal(document.nodes[0]?.titleNodes?.[0]?.children?.[0]?.text, '标题机密')
})

nodeTest('projects good inside HTML code as a node before public redaction', () => {
  const privateSource = '<good>仅用于测试的机密正文</good>'
  const source = `公开 <code>${privateSource}</code> 公开`
  const document = markdown.parse(source)
  const code = all(document.nodes).find(node => node.kind === 'html' && node.tag === 'code')
  const privateNode = code?.children?.find(node => node.kind === 'good')
  assert.equal(document.unparsedPrivateBoundary, false)
  assert.ok(privateNode)
  assert.equal(source.slice(privateNode.from, privateNode.to), privateSource)
})

nodeTest('rejects ambiguous privacy boundaries even when the renderer claimed a pair', () => {
  for (const source of [
    '<good extra="属性">机密</good>',
    '<good>机密</good extra="误作闭合">仍然机密',
    '<good>机密</good/>仍然机密',
    '<good/>仍然机密',
    '<good=畸形>仍然机密',
    '<span bad=<good>机密</span>',
    '<span bad==格式错误 title="<good>引号">机密</span>',
    '<span title="<good>未闭合的引号',
    '<aside><good>机密</aside>仍然机密</good>',
    '<good>机密<textarea></good>仍然机密</textarea>',
    '<good>机密<code></good></code>仍然机密</good>',
    '<code><good>机密</code>仍然机密',
    '<good>机密[引用](att://文本.txt "字面 </good> 仍然机密")',
    '<good>[引用文字中的机密</good>](att://文本.txt)',
    '<good>机密\n\n~~~\n</good>\n~~~\n仍然机密',
    '| A | B |\n| --- | --- |\n| <good> 机密 | 仍然机密 </good> |',
  ]) {
    assert.equal(markdown.parse(source).unparsedPrivateBoundary, true, source)
  }
})

nodeTest('installs an application syntax extension that projects a renderable custom node', () => {
  const custom = createMarkdown({
    modules: [],
    extensions: [{
      syntax: {
        defineNodes: [{ name: 'Mention' }],
        parseInline: [{
          name: 'Mention',
          parse(context, next, from) {
            return next === 64 && context.slice(from, from + 5) === '@demo'
              ? context.addElement(context.elt('Mention', from, from + 5))
              : - 1
          },
        }],
      },
      nodes: {
        Mention: ({ from, to }, source) => ({ kind: 'custom', tag: 'mention', from, to, text: source.slice(from, to) }),
      },
    }],
  })
  const source = '@demo [](att://禁用.txt) 的**『保留字面』词**'
  const tree = custom.language.language.parser.parse(source)
  assert.match(tree.toString(), /Mention/)
  assert.deepEqual(all(custom.project(source, tree).nodes).map(node => node.kind), ['paragraph', 'custom', 'text'])
  assert.deepEqual(custom.parse(source).references, [])
})
