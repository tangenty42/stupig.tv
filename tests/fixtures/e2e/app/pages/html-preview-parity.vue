<template>
  <main class="mx-auto max-w-3xl p-6">
    <button type="button" data-testid="use-html" @click="html = true">
      HTML
    </button>
    <section data-testid="preview-parity" class="mt-4">
      <MyContentHtmlDraftPreview v-if="draft_source && ! html" :source="draft_source" :attachments="nested_surfaces_fixture || caption_padding_fixture ? surface_attachments : attachments" :folders="[]" :stories="caption_padding_fixture ? caption_stories : cover_fixture ? cover_stories : []" :public-view="carousel_fixture || default_fixture" />
      <MyContentHtmlPreview v-else :view="html_view" />
    </section>
  </main>
</template>

<script setup lang="ts">
import type { ContentHtmlElement, ContentHtmlNode, ContentHtmlResource, ContentHtmlView } from '@shared/content-html-view'
import type { ContentStoryAttachment, ContentStorySummary } from '@shared/types/content'

const route = useRoute()
const default_fixture = ! route.query.fixture
const cover_fixture = route.query.fixture === 'story-cover'
const iframe_fixture = route.query.fixture === 'iframe'
const carousel_fixture = route.query.fixture === 'wide-carousel'
const fit_width_fixture = route.query.fixture === 'fit-width'
const nested_surfaces_fixture = route.query.fixture === 'nested-surfaces'
const caption_padding_fixture = route.query.fixture === 'caption-padding'
const html = ref(iframe_fixture || (cover_fixture && route.query.renderer === 'html'))
const source = `---
title: 占位对照
---
<p>先读 <good>机密原文</good> 后读。</p>

<blockquote><p><image-card src="https://example.test/parity/ok.png">成功图注</image-card></p></blockquote>

<p><image-card src="https://example.test/parity/fail.png">加载失败图注</image-card></p>

<p><image-card src="att://missing.png">无效图注</image-card></p>

<p><image-card src="att://private.png.good">公开图注</image-card></p>

<p><file-card src="att://private.png.good" /></p>`

const carousel_source = `---
title: 宽表格和代码块
---
<carousel>
  <table id="wide-table">
    <thead><tr><th>时段</th><th colspan="2">周一、周二</th></tr></thead>
    <tbody>
      <tr><th rowspan="2">上午</th><td>语文</td><td>数学${'1'.repeat(120)}</td></tr>
      <tr><td>美术</td><td>音乐</td></tr>
      <tr><th>中午</th><td colspan="2">午休</td></tr>
      <tr><th>下午</th><td>体育</td><td>科学</td></tr>
    </tbody>
  </table>

  <p>111</p>
</carousel>

<carousel>
  <blockquote>
    <pre id="wide-code"><code>${'0123456789'.repeat(12)}</code></pre>
  </blockquote>

  <p>代码之后</p>
</carousel>`

const token = '0123456789'.repeat(24)
const fit_width_source = `---
title: 正文宽度
---
<good><p>${token}</p></good>

<p>文字 <good>${token}</good></p>

<p><link-card src="https://example.test/parity/link">${token}</link-card></p>

<blockquote var="error" title="提醒${token}"><p>正文</p></blockquote>

<blockquote id="media-width">
  <figure>
    <img id="wide-image" src="https://example.test/parity/large.svg" width="1200" height="480" />
    <figcaption>${token}</figcaption>
  </figure>

  <audio controls preload="none"></audio>

  <video controls preload="none" poster="https://example.test/parity/large.svg"></video>

  <p><file-card src="att://unavailable.txt" /></p>
</blockquote>`

const palette_table = '<table><thead><tr><th>时段</th><th>周一</th></tr></thead><tbody><tr><th scope="row">上午</th><td>音乐</td></tr></tbody></table>'
const nested_surfaces_source = `---
title: 正文嵌套配色
---
<h2 id="surface-section">正文标题</h2>

${palette_table}

<good id="surface-good">
  <h3 id="good-heading">机密框内标题</h3>
  <pre><code>const total = 1</code></pre>
  <p><code>total</code></p>
  <p><link-card src="https://example.test/palette">普通链接</link-card></p>
  <p><file-card src="att://palette.txt" /></p>
  <p><file-card src="att://missing.txt" /></p>
  ${palette_table}
</good>

<blockquote var="error">
  <h3 id="alert-heading">提示框内标题</h3>
  ${palette_table}
</blockquote>`

const caption_padding_source = `---
title: 图注内的表格
---
<iframe-card src="https://example.test/unsupported">
  <table id="caption-table">
    <thead><tr><th>时段</th><th>课程</th></tr></thead>
    <tbody><tr><td>上午</td><td>数学${token}</td></tr></tbody>
  </table>
</iframe-card>

<p><iframe-card src="https://example.test/unsupported">单行图注</iframe-card></p>

<p><file-card id="captioned-file" src="att://palette.txt">文件说明</file-card></p>

<p><file-card id="captioned-private-file" src="att://restricted.txt.good">机密文件说明</file-card></p>

<p><file-card id="captioned-redacted-file" src="att://restricted.txt">删减版说明</file-card></p>

<p><file-card id="captioned-missing-file" src="att://missing.txt">保留的文件说明</file-card></p>

<p><story-card id="captioned-story" src="content://示例档案">档案图注 <a href="#captioned-file">附件说明</a></story-card></p>

<p><link-card id="plain-story-link" src="content://示例档案" /></p>`
const surface_attachments: ContentStoryAttachment[] = [
  { id: 2, file_name: 'palette.txt', version: 'fixture', mime_type: 'text/plain', file_size: 42, is_image: false, is_private: false, url: 'https://example.test/palette.txt' },
  { id: 3, file_name: 'restricted.txt.good', version: 'fixture', mime_type: 'text/plain', file_size: 42, is_image: false, is_private: true, url: 'https://example.test/restricted-original.txt' },
  { id: 4, file_name: 'restricted.txt', version: 'fixture', mime_type: 'text/plain', file_size: 20, is_image: false, is_redaction: true, url: 'https://example.test/restricted.txt' },
]

const attachments: ContentStoryAttachment[] = [{
  id: 1, file_name: 'private.png.good', version: 'fixture', mime_type: 'image/png', file_size: 500, is_image: true, is_private: true, url: null,
}]

const text = (value: string): ContentHtmlNode => ({ type: 'text', text: value })
const paragraph = (... children: ContentHtmlNode[]): ContentHtmlElement => ({ type: 'element', tag: 'p', block: true, attrs: {}, children })
const image = (caption: string, resource: ContentHtmlResource): ContentHtmlElement => ({ type: 'element', tag: 'image-card', block: false, attrs: {}, children: [text(caption)], resource })
const view: ContentHtmlView = {
  meta: { title: '占位对照' },
  nodes: [
    paragraph(text('先读 '), { type: 'redacted', placement: 'inline' }, text(' 后读。')),
    { type: 'element', tag: 'blockquote', block: true, attrs: {}, children: [paragraph(image('成功图注', { status: 'ready', url: 'https://example.test/parity/ok.png' }))] },
    paragraph(image('加载失败图注', { status: 'ready', url: 'https://example.test/parity/fail.png' })),
    paragraph(image('无效图注', { status: 'invalid' })),
    paragraph(image('公开图注', { status: 'denied' })),
    paragraph({ type: 'element', tag: 'file-card', sourceKind: 'file', block: false, attrs: {}, children: [], resource: { status: 'denied' } }),
  ],
}

const lqip = 'data:image/jpeg;base64,/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAACAAQDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABQf/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCEAHUh/9k='
const covers = [
  { title: 'Standard', width: 1600, height: 900, lqip },
  { title: 'Wide', width: 800, height: 320, lqip },
  { title: 'Portrait', width: 320, height: 800, lqip },
  { title: 'WithoutLqip', width: 1200, height: 900, lqip: null },
]
const cover_stories = covers.map(({ title, width, height, lqip }, index) => ({
  id: index + 100,
  title,
  labels: [],
  desc: null,
  cover: `https://example.test/parity/story-${index}.png`,
  cover_image: { revision: 1, width, height, lqip, has_original: false },
  cover_label: null,
  cover_version: null,
  cover_url: `https://example.test/parity/story-${index}.png`,
  event_dates: [],
  event_precision: 'day' as const,
  created_at: '',
  updated_at: '',
})) satisfies ContentStorySummary[]
const caption_stories: ContentStorySummary[] = [{
  ... cover_stories[0]!,
  title: '示例档案',
  desc: '档案摘要',
  cover: null,
  cover_image: null,
}]
const cover_source = cover_stories.map(story => `<story-card src="content://${story.title}" />`).join('\n\n')
const draft_source = computed(() => carousel_fixture
  ? carousel_source
  : fit_width_fixture
    ? fit_width_source
    : nested_surfaces_fixture
      ? nested_surfaces_source
      : caption_padding_fixture
        ? caption_padding_source
        : cover_fixture ? cover_source : source)
const cover_view: ContentHtmlView = {
  meta: { title: '档案封面对照' },
  nodes: cover_stories.map(story => paragraph({
    type: 'element', tag: 'story-card', sourceKind: 'story', block: false, attrs: {}, children: [],
    resource: {
      status: 'ready',
      url: `/content/${story.id}`,
      story: { ... story, cover: { status: 'ready', url: story.cover, image: story.cover_image } },
    },
  })),
}

const iframe = (children: ContentHtmlNode[], resource: ContentHtmlResource): ContentHtmlElement => ({ type: 'element', tag: 'iframe-card', block: false, attrs: {}, children, resource })
const iframe_view: ContentHtmlView = {
  meta: { title: '视频占位' },
  nodes: [
    paragraph(iframe([text('不可用图注')], { status: 'invalid' })),
    paragraph(iframe([
      text('视频图注 '),
      { type: 'element', tag: 'a', block: false, attrs: {}, children: [text('播放说明')], resource: { status: 'ready', url: '#player-notes' } },
    ], { status: 'ready', url: 'https://player.bilibili.com/player.html?e2e=iframe' })),
  ],
}
const html_view = iframe_fixture ? iframe_view : cover_fixture ? cover_view : view
</script>
