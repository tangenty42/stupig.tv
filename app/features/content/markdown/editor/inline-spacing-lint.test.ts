import { expect, it } from 'vitest'
import { inline_spacing_diagnostics } from './inline-spacing-lint'

const nested_link = '[[<good>对的对的</good> 这期神了](att://刀剑神域_16.5章.txt)](att://懒得编名字了.txt)'

it.each([
  ['前`代码`后', '`代码`', '行内代码前后'],
  ['前``含 ` 的代码``后', '``含 ` 的代码``', '行内代码前后'],
  ['前**粗体** 后', '**粗体**', '粗体前'],
  ['前 *斜体*后', '*斜体*', '斜体后'],
  ['前~~删除线~~后', '~~删除线~~', '删除线前后'],
  ['前[**链接**](https://example.com)后', '[**链接**](https://example.com)', '链接前后'],
  [`前${nested_link}后`, nested_link, '链接前后'],
  ['前[标题带[括号]和 `x[y]` **加粗**](att://文件.txt)后', '[标题带[括号]和 `x[y]` **加粗**](att://文件.txt)', '链接前后'],
  ['前[](att://文件.txt)后', '[](att://文件.txt)', '附件卡片前后'],
  ['前[](att://目录/)后', '[](att://目录/)', '附件卡片前后'],
  ['前[](<content://档案> "标题")后', '[](<content://档案> "标题")', '档案卡片前后'],
  ['前![图](att://照片.png)后', '![图](att://照片.png)', '图片卡片前后'],
  ['前![图][id]后\n\n[id]: https://example.com/image.webp', '![图][id]', '图片卡片前后'],
  ['前![]()后', '![]()', '图片卡片前后'],
  ['前![视频][id]后\n\n[id]: iframe://player.bilibili.com/player.html?bvid=BV1', '![视频][id]', '嵌入视频卡片前后'],
  ['前<good>`</good>` **机密**</good>后', '<good>`</good>` **机密**</good>', '机密标记前后'],
  ['前<carousel title="a > b">![](att://图.png)<good>内容</good>[链接](att://文件)</carousel>后', '<carousel title="a > b">![](att://图.png)<good>内容</good>[链接](att://文件)</carousel>', '轮播前后'],
  ['前<a href="https://example.com">[内层](att://文件)</a>后', '<a href="https://example.com">[内层](att://文件)</a>', '链接前后'],
  ['前[ ](att://文件.txt)后', '[ ](att://文件.txt)', '链接前后'],
  ['前[](https://example.com)后', '[](https://example.com)', '链接前后'],
  ['前<https://example.com>后', '<https://example.com>', '链接前后'],
  ['前「__粗体__! 后', '__粗体__', '粗体后'],
  ['前,_斜体_」后', '_斜体_', '斜体前'],
  ['前,**半角**!', '**半角**', '粗体前后'],
  ['Ｘ**全角字母**Ｙ', '**全角字母**', '粗体前后'],
  ['前**粗体**，后', '**粗体**', '粗体前'],
  ['前***组合***后', '***组合***', '斜体前后'],
  ['*前**内层**后*', '**内层**', '粗体前后'],
  ['前[**括号内格式**]后', '**括号内格式**', '粗体前后'],
])('finds missing spacing in %s', (source, span, message_prefix) => {
  const from = source.indexOf(span)
  expect(inline_spacing_diagnostics(source)).toEqual([{
    from,
    to: from + span.length,
    severity: 'warning',
    source: 'inline-spacing',
    message: `${message_prefix}应留空白（全角标点旁可省略）`,
  }])
})

it.each([
  '前\t`代码`\n后　**粗体**',
  '「**重点**」……*斜体*——《~~删除~~》',
  '起～`中段`～止',
  '前［`代码`］后，前“[链接](https://example.com)”后',
  '***组合***\n\n>[**链接**](https://example.com)',
  nested_link,
  `「${nested_link}」`,
  '>首行\n>**下一行**',
  '|**第一格**|`第二格`|\n| --- | --- |',
  '| 标题 |\n| --- |\n| 内容 |\n[**表格说明**]',
  '前[普通方括号]后，snake_case 和 ~字面文本~',
  '前\\*转义\\*后，前 `内含**符号**` 后',
  '```md\n前**围栏示例**后\n```\n\n    前`缩进示例`后',
  '<!-- 前**注释**后 -->\n\n<pre>前**代码**后</pre>',
  '<center>**居中粗体**</center>',
  '<carousel>\n![](att://a.png)![](att://b.png)\n\n[](att://one)[](att://two)\n</carousel>',
  '<carousel>\n![](att://a.png)[](att://one)[](content://档案)![](att://b.png)\n</carousel>',
  '<carousel>[一](att://one)[二](att://two)![](att://a.png)[](content://档案)</carousel>',
  '<good>**机密**</good>\n\n<good>\n机密\n</good>块后的独立段落',
  '<carousel>\n![](att://a.png)\n</carousel>块后的独立段落',
  '前！<good><good>内容</good></good>；![<good>说明</good>](att://a.png)　后面的空白',
  '[<carousel>![](att://a.png)</carousel>](att://文件)',
  '前![未定义][missing]后，前![拒绝的协议](javascript:bad)后',
  '前 `<good>内容</good>` 后，<!-- <carousel>![](att://a.png)</carousel> -->',
  '前 <span title="<good>字面内容</good>">属性中的标签</span> 后',
  '前<img src="https://example.com/image.png" alt="图片">后',
  '---\ntitle: 前<good>前置信息</good>后\n---\n\n正文',
])('accepts valid boundaries and literal syntax in %s', (source) => {
  expect(inline_spacing_diagnostics(source)).toEqual([])
})

it('checks the prose inside nested private chips and keeps both full ranges', () => {
  const inner = '<good>机密</good>'
  const outer = `<good>甲${inner}乙</good>`
  const source = `前${outer}后`
  expect(inline_spacing_diagnostics(source).map(({ from, to, message }) => [source.slice(from, to), message])).toEqual([
    [outer, '机密标记前后应留空白（全角标点旁可省略）'],
    [inner, '机密标记前后应留空白（全角标点旁可省略）'],
  ])
})

it('checks only the outer text in a mixed run of cards', () => {
  const first = '[](att://文件)'
  const last = '<carousel>![](att://b.png)</carousel>'
  const source = `前${first}![](att://a.png)<good>机密</good>${last}后`
  expect(inline_spacing_diagnostics(source).map(({ from, to, message }) => [source.slice(from, to), message])).toEqual([
    [first, '附件卡片前应留空白（全角标点旁可省略）'],
    [last, '轮播后应留空白（全角标点旁可省略）'],
  ])
})

it('locates repeated containers in captions and table cells, skipping identical examples', () => {
  const carousel = '<carousel>图</carousel>'
  const source = [
    `\`前${carousel}后\` ![前${carousel}后](att://image.png) ![前${carousel}后](att://image.png)`,
    '',
    `|前${carousel}后|前${carousel}后|`,
    '| --- | --- |',
    `[前${carousel}后]`,
  ].join('\r\n')
  const positions = [... source.matchAll(/<carousel>/g)].slice(1).map(({ index }) => index)
  const diagnostics = inline_spacing_diagnostics(source)
  expect(diagnostics.map(({ from }) => from)).toEqual(positions)
  expect(diagnostics.map(({ from, to }) => source.slice(from, to))).toEqual(positions.map(() => carousel))
})

it('checks the text outside adjacent cards and resolves cards written with reference labels', () => {
  const source = '前[][file][][story]后\n\n[file]: att://文件.txt\n[story]: content://档案'
  expect(inline_spacing_diagnostics(source).map(({ from, to, message }) => [source.slice(from, to), message])).toEqual([
    ['[][file]', '附件卡片前应留空白（全角标点旁可省略）'],
    ['[][story]', '档案卡片后应留空白（全角标点旁可省略）'],
  ])
})

it('checks prose within nested link labels and resolves the outer reference-style link', () => {
  const inner = '[内层](att://文件.txt)'
  const outer = `[标题${inner}末尾][id]`
  const source = `前${outer}后\n\n[id]: att://外层.txt`
  expect(inline_spacing_diagnostics(source).map(({ from, to }) => source.slice(from, to))).toEqual([outer, inner])
})

it('checks resolved reference-style links and skips the definition itself', () => {
  const source = '前[链接][id]后，前[链接][]后，前[链接]后，前[未定义]后\n\n[id]: https://example.com "**标题**"\n[链接]: https://example.com'
  expect(inline_spacing_diagnostics(source).map(({ from, to }) => source.slice(from, to)))
    .toEqual(['[链接][id]', '[链接][]', '[链接]'])
})

it('keeps the original positions inside wrappers, image captions and repeated table cells', () => {
  const source = [
    '<good>',
    '😀前~~机密~~后',
    '</good>',
    '',
    '<div>',
    '前**正文**后',
    '</div>',
    '',
    '<carousel>',
    '![说明**重点**结尾](att://image.png)',
    '</carousel>',
    '',
    '|甲**乙**丙|甲**乙**丙|',
    '| --- | --- |',
  ].join('\n')
  const spans = ['~~机密~~', '**正文**', '**重点**', '**乙**']
  const diagnostics = inline_spacing_diagnostics(source)
  expect(diagnostics.map(({ from, to }) => source.slice(from, to))).toEqual([... spans, spans[3]])
  expect(diagnostics.map(({ from }) => from)).toEqual([
    ... spans.map(span => source.indexOf(span)),
    source.lastIndexOf('**乙**'),
  ])
})
