import { expect, it } from 'vitest'
import { raw_anchor_link_ranges } from './raw-anchor-link-ranges'

it.each([
  ['<a href="https://example.test">', '链接 [标签](https://example.test/other)', '</a>'],
  ['<A title="a > b" HREF="/page">', '普通链接', '</A>'],
  ['<a href="/page">', '第一行\n第二行', '</a>'],
])('finds the original source bounds of an inline anchor with %s', (open, label, close) => {
  const source = `前${open}${label}${close}后`
  const from = source.indexOf(open)
  const to = source.indexOf(close) + close.length
  expect(raw_anchor_link_ranges(source)).toEqual([{ from, to, inner_from: from + open.length, inner_to: to - close.length }])
})

it('finds anchors in Markdown rendered in captions, HTML wrappers, and table cells', () => {
  const inline_link = '<a href="/page">链接</a>'
  const source = [
    `![说明${inline_link}结束](https://example.test/image.png)`,
    '',
    `<div>前${inline_link}后</div>`,
    '',
    '| 标题 |',
    '| --- |',
    `| 前${inline_link}后 |`,
  ].join('\n')
  const ranges = raw_anchor_link_ranges(source)
  expect(ranges.map(({ from, to }) => source.slice(from, to))).toEqual([inline_link, inline_link, inline_link])
  expect(ranges.map(({ from }) => from)).toEqual(Array.from(source.matchAll(/<a\b/g), ({ index }) => index))
})

it.each([
  '前<a name="section">书签</a>后',
  '前<a href="/page">未闭合',
  '前<a href="/page">跨段\n\n后续</a>后',
  '<a href="/page">\n块级链接\n</a>',
  '`<a href="/page">代码示例</a>`',
  '```html\n<a href="/page">代码示例</a>\n```',
  '<!-- <a href="/page">注释</a> -->',
  '<table><tr><td><a href="/page">HTML 表格</a></td></tr></table>',
])('skips literals, blocks, and unmatched or non-link anchors in %s', (source) => {
  expect(raw_anchor_link_ranges(source)).toEqual([])
})
