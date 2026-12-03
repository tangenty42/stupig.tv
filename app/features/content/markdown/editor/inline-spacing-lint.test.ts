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
  ['前![]()后', '![]()', '图片卡片前后'],
  ['前![视频](https://player.bilibili.com/player.html?bvid=BV1)后', '![视频](https://player.bilibili.com/player.html?bvid=BV1)', '嵌入视频卡片前后'],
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
  ['1**粗体**𠮷', '**粗体**', '粗体前后'],
  ['⌚︎**粗体**©', '**粗体**', '粗体前后'],
  ['的**『团队协作』模式**后', '**『团队协作』模式**', '粗体后'],
  ['前,_『词』模式_!后', '_『词』模式_', '斜体后'],
  ['前,*🔁词*后', '*🔁词*', '斜体后'],
  ['前**词🔁**!后', '**词🔁**', '粗体前'],
  ['前~~词👩🏽‍🚀~~!后', '~~词👩🏽‍🚀~~', '删除线前'],
  ['前`『代码』`后', '`『代码』`', '行内代码前后'],
  ['前[『链接』](https://example.com)后', '[『链接』](https://example.com)', '链接前后'],
  ['前![😀图😀](att://照片.png)后', '![😀图😀](att://照片.png)', '图片卡片前后'],
  ['前<good>『内容』</good>后', '<good>『内容』</good>', '机密标记前后'],
  ['前<carousel>『内容』</carousel>后', '<carousel>『内容』</carousel>', '轮播前后'],
])('finds missing spacing in %s', (source, span, message_prefix) => {
  const from = source.indexOf(span)
  expect(inline_spacing_diagnostics(source)).toEqual([{
    from,
    to: from + span.length,
    severity: 'warning',
    source: 'inline-spacing',
    message: `${message_prefix}应留空白（全角标点或 emoji 旁可省略）`,
  }])
})

it.each([
  '前\t`代码`\n后　**粗体**',
  '😀**粗体**👩🏽‍🚀',
  '的**『团队协作』模式**',
  '的***『词』***后',
  '的*（词）*后',
  '**『团队协作』**模式',
  '前,__「词」__!后',
  '前, **&#40;词** 后',
  '![<ul><li>的**『团队协作』模式**</li></ul>](att://足球01.png)',
  '🇨🇳<good>机密</good>1️⃣',
  '*️⃣`代码`❤️‍🔥',
  '©️[链接](https://example.com)\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}',
  '「**重点**」……*斜体*——《~~删除~~》',
  '起～`中段`～止',
  '前［`代码`］后，前“[链接](https://example.com)”后',
  '***组合***\n\n>[**链接**](https://example.com)',
  nested_link,
  `「${nested_link}」`,
  '>首行\n>**下一行**',
  '>首行\n>   **下一行**',
  '#   **标题**   #',
  '-   **列表项**',
  '首行 **粗体**  \n   **下一行**',
  '|**第一格**|`第二格`|\n| --- | --- |',
  '|  **第一格**  |  `第二格`  |\n| --- | --- |',
  '| 标题 |\n| --- |\n| 内容 |\n[**表格说明**]',
  '| 标题 |\n| --- |\n| 内容 |\n[  **表格说明**  ]',
  '[  **链接**  ](https://example.com)',
  '前[普通方括号]后，snake_case 和 ~字面文本~',
  '前\\*转义\\*后，前 `内含**符号**` 后',
  '```md\n前**围栏示例**后\n```\n\n    前`缩进示例`后',
  '<!-- 前**注释**后 -->\n\n<pre>前**代码**后</pre>',
  '<center>**居中粗体**</center>',
  '<carousel>\n![](att://a.png)![](att://b.png)\n\n[](att://one)[](att://two)\n</carousel>',
  '<carousel>\n![](att://a.png)[](att://one)[](content://档案)![](att://b.png)\n</carousel>',
  '<carousel>[一](att://one)[二](att://two)![](att://a.png)[](content://档案)</carousel>',
  '<carousel>![](att://a.png) [一](att://one)</carousel>',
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

it.each([
  ['字  **粗体**', 2, 3],
  ['**粗体**   字', 7, 9],
  ['， **粗体**', 1, 2],
  ['**粗体**　。', 6, 7],
  ['👩🏽‍🚀 **粗体**', 7, 8],
  ['**粗体**  🇨🇳', 6, 8],
  ['前\t **粗体**', 2, 3],
  ['**粗体** \t字', 6, 7],
  ['前\t **粗体**后', 2, 3],
  ['**甲**   **乙**', 6, 8],
  ['<carousel>![](a)   ![](b)</carousel>', 17, 19],
  ['的 **『团队协作』模式**', 1, 2],
  ['**『团队协作』** 模式', 10, 11],
  ['前, *🔁词* 后', 2, 3],
  ['前, ~~词👩🏽‍🚀~~ !后', 15, 16],
  ['前, **&#x1F680;词** 后', 2, 3],
  ['前, **&#x300E;词** 后', 2, 3],
  ['前, **&#x2764;&#xFE0F;词** 后', 2, 3],
  ['前, **1&#65039;&#8419;词** 后', 2, 3],
  [String.raw`前, **\#️⃣词** 后`, 2, 3],
  ['**甲** ~~『乙』~~', 5, 6],
  ['❤️  **🔁词**', 3, 4],
  ['前  _『词』_', 2, 3],
  ['前  __『词』__', 2, 3],
  ['前  ~~🔁词~~', 2, 3],
])('marks only redundant spaces in %s', (source, from, to) => {
  expect(inline_spacing_diagnostics(source).filter(item => item.message === '此处有多余空格')).toEqual([
    { from, to, severity: 'warning', source: 'inline-spacing', message: '此处有多余空格' },
  ])
})

it('looks through combined emphasis to check each inner space entity', () => {
  const source = '前, ***&nbsp;词&nbsp;*** !后'
  const spaces = [source.indexOf(' '), source.lastIndexOf(' ')]
  expect(inline_spacing_diagnostics(source)).toEqual(spaces.map(from => ({
    from, to: from + 1, severity: 'warning', source: 'inline-spacing', message: '此处有多余空格',
  })))
})

it('recognizes an emoji composed of entities at the closing edge', () => {
  const source = '前 **词&#x1F1E8;&#x1F1F3;** !后'
  const from = source.lastIndexOf(' ')
  expect(inline_spacing_diagnostics(source)).toEqual([
    { from, to: from + 1, severity: 'warning', source: 'inline-spacing', message: '此处有多余空格' },
  ])
})

it('applies the exemption to both sides of a shared emphasis gap', () => {
  expect(inline_spacing_diagnostics('**甲**~~『乙』~~')).toEqual([])
})

it.each([
  ['`甲`', '行内代码'],
  ['[甲](https://example.com)', '链接'],
])('respects the spacing required by %s next to emphasis', (box, format) => {
  expect(inline_spacing_diagnostics(`${box} ~~『乙』~~`)).toEqual([])
  expect(inline_spacing_diagnostics(`${box}~~『乙』~~`)).toEqual([
    expect.objectContaining({ from: 0, to: box.length, message: `${format}后应留空白（全角标点或 emoji 旁可省略）` }),
  ])
})

it.each([
  '**前面的 **『团队协作』模式**',
  '❤️ **🔁词**',
  '前, **⌚&#xFE0E;词** 后',
  String.raw`前, **\&nbsp;词** 后`,
  '前 _『词』_',
  '前 __『词』__',
  '前 ~~🔁词~~',
  '#**词**',
  '-**词**',
  '1.**词**',
])('keeps spacing when the suggested edit would change the syntax in %s', (source) => {
  expect(inline_spacing_diagnostics(source)).toEqual([])
})

it('reports missing and extra spacing independently on opposite sides', () => {
  expect(inline_spacing_diagnostics('字<good>机密</good> 🙂').map(({ from, to, message }) => [from, to, message])).toEqual([
    [1, 16, '机密标记前应留空白（全角标点或 emoji 旁可省略）'],
    [16, 17, '此处有多余空格'],
  ])
})

it('checks the prose inside nested private chips and keeps both full ranges', () => {
  const inner = '<good>机密</good>'
  const outer = `<good>甲${inner}乙</good>`
  const source = `前${outer}后`
  expect(inline_spacing_diagnostics(source).map(({ from, to, message }) => [source.slice(from, to), message])).toEqual([
    [outer, '机密标记前后应留空白（全角标点或 emoji 旁可省略）'],
    [inner, '机密标记前后应留空白（全角标点或 emoji 旁可省略）'],
  ])
})

it('checks only the outer text in a mixed run of cards', () => {
  const first = '[](att://文件)'
  const last = '<carousel>![](att://b.png)</carousel>'
  const source = `前${first}![](att://a.png)<good>机密</good>${last}后`
  expect(inline_spacing_diagnostics(source).map(({ from, to, message }) => [source.slice(from, to), message])).toEqual([
    [first, '附件卡片前应留空白（全角标点或 emoji 旁可省略）'],
    [last, '轮播后应留空白（全角标点或 emoji 旁可省略）'],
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

it('checks the text outside adjacent attachment and story cards', () => {
  const source = '前[](att://文件.txt)[](content://档案)后'
  expect(inline_spacing_diagnostics(source).map(({ from, to, message }) => [source.slice(from, to), message])).toEqual([
    ['[](att://文件.txt)', '附件卡片前应留空白（全角标点或 emoji 旁可省略）'],
    ['[](content://档案)', '档案卡片后应留空白（全角标点或 emoji 旁可省略）'],
  ])
})

it('checks prose within nested direct link labels', () => {
  const inner = '[内层](att://文件.txt)'
  const outer = `[标题${inner}末尾](att://外层.txt)`
  const source = `前${outer}后`
  expect(inline_spacing_diagnostics(source).map(({ from, to }) => source.slice(from, to))).toEqual([outer, inner])
})

it.each(['[图][id]', '[图][]', '[图]', '![图][id]', '![图][]', '![图]'])('does not give link or image spacing warnings for %s', (usage) => {
  expect(inline_spacing_diagnostics(`前${usage}后\n\n[id]: /image.png\n[图]: /image.png`)).toEqual([])
})

it('checks emphasis in ordinary brackets even when matching definition syntax is present', () => {
  const source = '[前**词**]\n\n[前**词**]: https://example.com'
  expect(inline_spacing_diagnostics(source).map(({ from, to }) => source.slice(from, to))).toEqual(['**词**', '**词**'])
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
