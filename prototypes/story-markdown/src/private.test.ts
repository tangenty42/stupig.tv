import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- The standalone package runs these tests with Node.
import { test as nodeTest } from 'node:test'
import { createMarkdown } from './core.ts'
import { redactPrivateMarkdown } from './private.ts'

const placeholder = '<good></good>'
const htmlScopes = [
  ['<code>', '</code>'],
  ['<pre>', '</pre>'],
  ['<kbd>', '</kbd>'],
  ['<samp>', '</samp>'],
  ['<table><tr><td>', '</td></tr></table>'],
] as const

nodeTest('redacts nested and adjacent blocks while preserving original public source and CRLF', () => {
  const source = '🚀  公开\r\n\r\n<GOOD>\r\n秘闻 <good>嵌套</good> 线索\r\n</GOOD><good>第二个</good>  下文\r\n'
  const markdown = `🚀  公开\r\n\r\n${placeholder}${placeholder}  下文\r\n`
  assert.deepEqual(redactPrivateMarkdown(source), { ok: true, markdown, redacted: true })
  assert.deepEqual(redactPrivateMarkdown(markdown), { ok: true, markdown, redacted: false })
})

nodeTest('redacts links and images in private markup and inside public captions and alert titles', () => {
  const source = [
    '![图注<good>[内部链接](att://藏起来.txt)</good>](att://场地.png)',
    '',
    '> [!NOTE] <good>机密标题</good>公开标题',
    '> 消息正文',
    '',
    '<span>公开<good>![](att://机密图.png)</good></span>',
  ].join('\n')
  const markdown = [
    `![图注${placeholder}](att://场地.png)`,
    '',
    `> [!NOTE] ${placeholder}公开标题`,
    '> 消息正文',
    '',
    `<span>公开${placeholder}</span>`,
  ].join('\n')
  const result = redactPrivateMarkdown(source)
  assert.deepEqual(result, { ok: true, markdown, redacted: true })
  assert.deepEqual(createMarkdown().parse(result.markdown).references.map(reference => reference.destination.value), ['att://场地.png'])
})

nodeTest('leaves literal markers untouched and ignores literal closers when redacting a real Good node', () => {
  const publicSource = [
    '`<good>公开代码</good>`',
    '',
    '`<code><good>公开代码</good></code>`',
    '',
    '`<code title="未闭合> <good>公开代码</good>`',
    '',
    '    <good>缩进代码</good>',
    '',
    '<!-- <good>公开注释</good> -->',
    '',
    '<span title="<good>公开属性</good>">公开文字</span>',
    '',
    '<span title="<pre class=>">公开属性</span> `<good>公开代码</good>`',
    '',
    '<code title="<good>公开属性</good>">&lt;good&gt;公开代码&lt;/good&gt;</code>',
    '',
    '<textarea><code title="未闭合> <good>公开字面文本</good></textarea>',
    '',
    '```md',
    '<good>围栏代码</good>',
    '<kbd><good>围栏中的 HTML 示例</good></kbd>',
    '<samp =非法><good>围栏中的不完整 HTML 示例</good></samp>',
    '```',
    '',
    String.raw`\<good>转义标记\</good>`,
  ].join('\n')
  const privateSource = '<good>开始 `</good>` <!-- </good> --> 继续保密</good>'
  assert.deepEqual(redactPrivateMarkdown(publicSource), { ok: true, markdown: publicSource, redacted: false })
  assert.deepEqual(redactPrivateMarkdown(`${publicSource}\n\n${privateSource} 下文`), {
    ok: true,
    markdown: `${publicSource}\n\n${placeholder} 下文`,
    redacted: true,
  })
})

nodeTest('redacts active good tags inside inline HTML that disables nested Markdown', () => {
  const forms = [
    ['<good>仅用于测试的机密正文</good>', placeholder],
    ['`<good>仅用于测试的机密正文</good>`', '`<good></good>`'],
    ['\\<good>仅用于测试的机密正文\\</good>', '\\<good></good>'],
  ]
  for (const [open, close] of htmlScopes) {
    for (const [privateSource, publicSource] of forms) {
      const source = `公开前文\n\n${open}${privateSource}${close}\n\n公开后文`
      const markdown = `公开前文\n\n${open}${publicSource}${close}\n\n公开后文`
      assert.deepEqual(redactPrivateMarkdown(source), { ok: true, markdown, redacted: true }, source)
    }
  }
})

nodeTest('does not expose good content wrapped in apparent Markdown fences inside HTML', () => {
  for (const [open, close] of htmlScopes) {
    const prefix = `公开前文\n\n${open}\n\n~~~md\n`
    const suffix = `\n~~~\n\n${close}\n\n公开后文`
    const source = `${prefix}<good>仅用于测试的机密正文</good>${suffix}`
    const result = redactPrivateMarkdown(source)
    if (result.ok) {
      assert.deepEqual(result, { ok: true, markdown: `${prefix}${placeholder}${suffix}`, redacted: true }, source)
    }
    else {
      assert.deepEqual(result, { ok: false, code: 'invalid-private-boundary', markdown: placeholder }, source)
    }
  }
})

nodeTest('does not use closing tags inside HTML declarations to end private content', () => {
  for (const literal of ['<![CDATA[</good>]]>', '<?demo </good>?>']) {
    const source = `公开前文 <good>机密起始 ${literal} 仍是机密`
    assert.deepEqual(redactPrivateMarkdown(source), { ok: false, code: 'invalid-private-boundary', markdown: placeholder }, source)
    assert.deepEqual(redactPrivateMarkdown(`${source}</good> 公开后文`), {
      ok: true,
      markdown: `公开前文 ${placeholder} 公开后文`,
      redacted: true,
    }, source)
  }
})

nodeTest('replaces the whole source on ambiguous or malformed privacy boundaries', () => {
  for (const source of [
    '公开文字 <good>机密未闭合',
    '公开文字 <good>机密</good data-attr>机密余下',
    '公开文字 <good>机密</good/>机密余下',
    '公开文字 <good=unexpected>机密',
    '公开文字 <b><good>机密</b>机密余下</good>',
    '公开文字 <good>机密\n\n跨段落</good>',
    '公开文字 <good>机密\n\n```\n</good>\n```\n机密余下',
    '公开文字 <good>机密 [引用](att://文件.txt "伪 </good>") 机密余下',
    '公开文字 <good>机密 <textarea></good> 机密余下</textarea>',
    '公开文字 <good>机密 <code></good></code> 机密余下</good>',
    '公开文字 <code><good>机密</code>机密余下',
    '公开文字 <code title="未闭合>\n\n~~~\n<good>机密示例</good>\n~~~\n\n</code> 公开文字',
    '公开文字 <code tabindex=> `<good>机密示例</good>` 公开文字',
    '公开文字 <span title="未闭合> `<good>机密示例</good>`',
  ]) {
    assert.deepEqual(redactPrivateMarkdown(source), { ok: false, code: 'invalid-private-boundary', markdown: placeholder }, source)
  }
})
