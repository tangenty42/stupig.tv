import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- The standalone package runs these tests with Node.
import { test } from 'node:test'
import { decodeHTML } from 'entities'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { parseArchive, publicArchive } from './core.ts'
import { ArchivePreview } from './preview.ts'

const prefix = '---\ntitle: 原型档案\nlabels:\n  - 测试 示例\n  - /置顶\ncover: https://example.test/cover.png\n---\n\n'

test('renders independent nested links, an image caption, and source-mapped sticky headings', async () => {
  const source = prefix + [
    '<h2>标题</h2>',
    '<p><link-card src="https://example.test/outer">外层 <link-card src="#inner">内层</link-card></link-card></p>',
    '<image-card src="https://example.test/image.png">图片说明 <a href="#caption">说明链接</a></image-card>',
  ].join('\n')
  const document = parseArchive(source)
  assert.deepEqual(document.diagnostics, [])

  const preview = createSSRApp({
    render: () => h(ArchivePreview, { document, stickyHeadings: true, sourceAnchors: true }),
  })
  const rendered = await renderToString(preview)
  assert.match(rendered, /<h1>原型档案<\/h1>/u)
  assert.match(rendered, /<li>测试 示例<\/li><li>\/置顶<\/li>/u)
  assert.match(rendered, /src="https:\/\/example\.test\/cover\.png"/u)
  assert.match(rendered, /data-html-level="2"/u)
  assert.ok(rendered.includes(`data-from="${source.indexOf('<h2>')}"`))
  assert.match(rendered, /<a [^>]*href="https:\/\/example\.test\/outer"[^>]*><\/a><span class="html-link-content">外层 /u)
  assert.match(rendered, /<a [^>]*href="#inner"[^>]*><\/a><span class="html-link-content">内层/u)
  assert.match(rendered, /<button [^>]+><img src="https:\/\/example\.test\/image\.png"[^>]*><\/button><span class="html-image-caption">图片说明 /u)
  assert.match(rendered, /<a href="#caption">说明链接<\/a>/u)
})

test('renders a public projection without dispatching image resolution or overrides for its redacted subtree', async () => {
  const source = prefix + [
    '<h2>标题</h2>',
    '<good title="内部标识"><p>内部文字</p><image-card src="att://内部.png">内部图注</image-card></good>',
    '<p><strong>公开内容</strong></p>',
  ].join('\n')
  const document = publicArchive(parseArchive(source))
  assert.ok(document)
  const destinations: string[] = []
  const preview = createSSRApp({
    render: () => h(ArchivePreview, {
      document,
      sourceAnchors: true,
      stickyHeadings: true,
      resolveDestination: (source) => {
        destinations.push(source)
        return source
      },
      renderers: {
        good: () => assert.fail('Private tag reached the renderer'),
        strong: context => h('strong', { class: 'from-registry' }, context.renderChildren()),
      },
    }),
  })
  const rendered = await renderToString(preview)
  assert.match(rendered, /你无权查看此处的机密内容/u)
  assert.match(rendered, /<strong class="from-registry">公开内容<\/strong>/u)
  assert.doesNotMatch(rendered, /内部文字|内部\.png|内部图注|内部标识|data-from/u)
  assert.deepEqual(destinations, ['https://example.test/cover.png'])
})

test('uses trusted attachment destinations and rejects unsupported resolver protocols', async () => {
  const document = parseArchive(prefix + [
    '<link-card src="att://说明.txt">打开说明</link-card>',
    '<image-card src="att://图.png"></image-card>',
    '<link-card src="content://相关档案">打开档案</link-card>',
    '<story-card src="content://相关档案">档案图注 <a href="#关于">关于</a></story-card>',
    '<link-card src="https://example.test/path">普通链接</link-card>',
  ].join('\n'))
  assert.deepEqual(document.diagnostics, [])
  const preview = createSSRApp({
    render: () => h(ArchivePreview, {
      document,
      resolveDestination: (source, kind) => {
        if (source === 'https://example.test/path')
          return 'data:text/plain,unsupported'
        if (source === 'content://相关档案')
          return 'blob:https://example.com/story'
        if (kind === 'image' || source === 'att://说明.txt')
          return 'blob:https://example.com/demo'
        return source
      },
    }),
  })
  const rendered = await renderToString(preview)
  assert.match(rendered, /href="blob:https:\/\/example\.com\/demo"/u)
  assert.match(rendered, /src="blob:https:\/\/example\.com\/demo"/u)
  assert.match(rendered, /href="blob:https:\/\/example\.com\/story"/u)
  assert.match(rendered, /<span class="html-resource-kind">档案<\/span>相关档案/u)
  assert.match(rendered, /<span class="html-file-caption">档案图注 <a href="#关于">关于<\/a><\/span>/u)
  assert.match(rendered, /普通链接<small class="html-resource-status">资源无法打开/u)
  assert.doesNotMatch(rendered, /data:text\/plain/u)
})

test('shows an attachment name while passing its full logical destination to the resolver', async () => {
  const target = 'att://相册/O\'Neil [终稿].txt'
  const destination = `${target}?download=1&view=full#正文`
  const document = parseArchive(`${prefix}<file-card src="${destination.replaceAll('&', '&amp;')}" />`)
  assert.deepEqual(document.diagnostics, [])

  const destinations: string[] = []
  const rendered = await renderToString(createSSRApp({
    render: () => h(ArchivePreview, {
      document,
      resolveDestination: (source) => {
        destinations.push(source)
        return source === destination ? '/download?download=1&view=full#正文' : source
      },
    }),
  }))
  assert.deepEqual(destinations, ['https://example.test/cover.png', destination])
  assert.ok(decodeHTML(rendered).includes('相册/O\'Neil [终稿].txt'))
  assert.doesNotMatch(rendered, /终稿\]\.txt\?download/u)
  assert.match(rendered, /href="\/download\?download=1&amp;view=full#正文"/u)
})

test('renders a rich file caption below the attachment label and omits empty media captions', async () => {
  const document = parseArchive(`${prefix}<file-card src="att://说明.txt">下载后参考 <a href="#notes">笔记</a></file-card>

<image-card src="https://example.test/photo.png" />

<iframe-card src="https://player.bilibili.com/player.html?aid=1"> </iframe-card>

<link-card src="#more" />`)
  assert.ok(document.structureValid, JSON.stringify(document.diagnostics))
  const rendered = await renderToString(createSSRApp({
    render: () => h(ArchivePreview, { document, resolveDestination: source => source === 'att://说明.txt' ? '/download' : source }),
  }))
  assert.match(rendered, /html-file-captioned[^>]*>.*href="\/download".*说明\.txt.*html-file-caption[^>]*>下载后参考 .*href="#notes"/su)
  assert.match(rendered, /src="https:\/\/example\.test\/photo\.png"/u)
  assert.match(rendered, /src="https:\/\/player\.bilibili\.com\/player\.html\?aid=1"/u)
  assert.match(rendered, /href="#more"/u)
  assert.doesNotMatch(rendered, /html-image-caption|html-iframe-caption/u)
})

test('normalizes iframe-card players without a resolver and renders a rich caption independently', async () => {
  const document = parseArchive(prefix + [
    '<p>片段 <iframe-card src="https://player.bilibili.com/player.html?aid=3"><em>预告</em></iframe-card> 结束</p>',
    '<iframe-card src="https://player.bilibili.com/player.html?aid=1&amp;page=2#video" title="演示"><p>相关 <a href="#notes">笔记</a></p></iframe-card>',
    '<iframe src="https://player.bilibili.com/player.html?aid=2"></iframe>',
  ].join('\n'))
  assert.deepEqual(document.diagnostics, [])
  const resolved: string[] = []
  const preview = createSSRApp({
    render: () => h(ArchivePreview, {
      document,
      resolveDestination: (source) => {
        resolved.push(source)
        return source
      },
    }),
  })
  const rendered = await renderToString(preview)
  assert.match(rendered, /<p>片段 <span class="html-iframe-card"><iframe[^>]*src="https:\/\/player\.bilibili\.com\/player\.html\?aid=3"[^>]*><\/iframe><span class="html-iframe-caption"><em>预告<\/em><\/span><\/span> 结束<\/p>/u)
  assert.match(rendered, /<figure [^>]*class="html-iframe-card"[^>]*><iframe class="html-iframe-player"[^>]*src="https:\/\/player\.bilibili\.com\/player\.html\?aid=1&amp;page=2#video"[^>]*loading="lazy"[^>]*title="演示"[^>]*allowfullscreen[^>]*referrerpolicy="no-referrer"/u)
  assert.match(rendered, /<\/iframe><figcaption class="html-iframe-caption">\s*<p>相关 <a href="#notes">笔记<\/a>/u)
  assert.match(rendered, /<iframe src="https:\/\/player\.bilibili\.com\/player\.html\?aid=2"/u)
  assert.deepEqual(resolved, ['https://example.test/cover.png'])
})

test('keeps an invalid iframe-card caption and emits no iframe when showing the public preview', async () => {
  const archive = parseArchive(`${prefix}<p><iframe-card src="https://player.bilibili.com.example.test/player.html">视频说明</iframe-card></p>`)
  assert.ok(archive.diagnostics.some(diagnostic => diagnostic.severity === 'warning'))
  const document = publicArchive(archive)
  assert.ok(document)
  const rendered = await renderToString(createSSRApp({ render: () => h(ArchivePreview, { document }) }))
  assert.match(rendered, /<p><span class="html-iframe-card"><span class="html-resource-status html-iframe-placeholder">嵌入内容不可用<\/span><span class="html-iframe-caption">视频说明<\/span><\/span><\/p>/u)
  assert.doesNotMatch(rendered, /<iframe\s|bilibili\.com\.example\.test/u)
})
