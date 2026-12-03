import { describe, expect, it } from 'vitest'
import { content_fullwidth_emphasis_plugin, content_fullwidth_emphasis_ranges } from './content-fullwidth-emphasis'
import { create_direct_content_markdown_parser } from './content-markdown-syntax'
import { content_private_plugin } from './content-private'

const stock = create_direct_content_markdown_parser()
const md = create_direct_content_markdown_parser().use(content_private_plugin).use(content_fullwidth_emphasis_plugin)

describe('fullwidth punctuation within asterisk emphasis', () => {
  it.each([
    ['的**『团队协作』模式**', '的<strong>『团队协作』模式</strong>'],
    ['**模式『团队协作』**的', '<strong>模式『团队协作』</strong>的'],
    ['的*『团队协作』*的', '的<em>『团队协作』</em>的'],
    ['的***『团队协作』***的', '的<em><strong>『团队协作』</strong></em>的'],
    ['的**『团队 *成员* 协作』**的', '的<strong>『团队 <em>成员</em> 协作』</strong>的'],
    ['的**『队友 [网页](/link) 内容』**的', '的<strong>『队友 <a href="/link">网页</a> 内容』</strong>的'],
    ['的**『队友 [文字] 内容』**的', '的<strong>『队友 [文字] 内容』</strong>的'],
    ['[的**『团队』模式**](/link)', '<a href="/link">的<strong>『团队』模式</strong></a>'],
    ['<li>的**『团队』模式**</li>', '<li>的<strong>『团队』模式</strong></li>'],
    ['[字**『标题][id] 外部**字', '[字<strong>『标题][id] 外部</strong>字'],
  ])('supplements the outer pair in %s', (source, html) => {
    expect(md.renderInline(source)).toBe(html)
  })

  it.each([
    '。**字*。*',
    '字**(halfwidth)**字',
    '字__『下划线』__字',
    '字~~『删除』~~字',
    '字****『过长』****字',
    '字`**『代码』**`字',
    '<code>字**『代码』**字</code>',
    '<li>字**『第一项</li><li>第二项**字</li>',
    '<ul><li>字**『第一项<li>第二项</li>尾部**字</ul>',
    '[字**『标题](/link) 外部**字',
  ])('leaves the stock result intact in %s', (source) => {
    expect(md.renderInline(source)).toBe(stock.renderInline(source))
  })

  it('limits the change to the instance that installs the plugin', () => {
    const source = '的**『团队协作』模式**'
    expect(stock.renderInline(source)).toBe(source)
    expect(md.use(content_fullwidth_emphasis_plugin).renderInline(source)).toBe('的<strong>『团队协作』模式</strong>')
  })

  it('maps repaired link labels and nested image captions to UTF-16 source ranges', () => {
    const source = '😀 [字**『链接』**字](/a) ![前😀 ![字**『说明』**字](/b) 后](/c)'
    const ranges = content_fullwidth_emphasis_ranges(md, source)
    for (const [index, markup] of ['**『链接』**', '**『说明』**'].entries()) {
      const from = source.indexOf(markup)
      const to = from + markup.length
      expect(ranges[index]).toEqual({ from, to, open_end: from + 2, close_start: to - 2 })
    }
    expect(ranges).toHaveLength(2)
  })

  it('maps recursively rendered inline containers inside a caption', () => {
    const source = '😀 ![前 <good><carousel>字***『内容』***字</carousel></good> 后](/img)'
    const from = source.indexOf('***')
    const close_start = source.lastIndexOf('***')
    expect(content_fullwidth_emphasis_ranges(md, source)).toEqual([{ from, to: close_start + 3, open_end: from + 3, close_start }])
  })
})
