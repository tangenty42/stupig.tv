<template>
  <section v-if="loading_fixture" class="p-4">
    <MyContentStoryCard :story="loading_story" />
    <MyContentStoryHeader title="Loading cover" :labels="[]" cover="/api/e2e-css-image?name=plain-cover" />
    <button type="button" @click="large_preview = true">
      打开测试大图
    </button>
    <ClientOnly>
      <MyImagePreview v-model:visible="large_preview" :images="[large_preview_source]" />
    </ClientOnly>
    <div class="h-[4000px]" aria-hidden="true" />
    <MyContentHtmlDraftPreview :source="lazy_source" :attachments="lazy_attachments" :folders="[]" :stories="[]" :public-view="false" />
  </section>
  <section v-else class="p-4">
    <button data-testid="layout-theme" @click="color_mode.preference = color_mode.value === 'dark' ? 'light' : 'dark'">
      切换主题
    </button>
    <button data-testid="layout-remount" @click="remount">
      重新挂载
    </button>
    <div data-testid="layout-preview" :style="{ width: narrow ? '288px' : '640px', maxWidth: '100%' }">
      <MyContentHtmlDraftPreview v-if="visible && (nested_links_fixture || spacing_fixture)" :source="nested_links_fixture ? nested_links_source : spacing_source" :attachments="attachments" :stories="stories" :folders="['empty']" :public-view="false" />
      <MyContentMarkdownPreview v-else-if="visible" :markdown="markdown" :attachments="attachments" :stories="stories" :folders="['empty']" can-read-private folder-openable />
    </div>
    <button data-testid="layout-narrow" @click="narrow = ! narrow">
      切换窄屏
    </button>
  </section>
</template>

<script setup lang="ts">
import type { ContentStoryAttachment, ContentStorySummary } from '@shared/types/content'

const color_mode = useColorMode()
const visible = ref(true)
const narrow = ref(false)
const wide_file = 'Week_11-1_Sample_Response_Essay_Media_Fear_Mongering__2___1__1.__docx'
const image = { revision: 1, width: 800, height: 320, lqip: null, has_original: false }
const attachments: ContentStoryAttachment[] = [
  { file_name: 'public.png', mime_type: 'image/png', file_size: 100, version: 'v1', is_image: true, url: '/api/links/attachments/9101?name=public', image },
  { file_name: 'private.png', mime_type: 'image/png', file_size: 100, version: 'v1', is_image: true, is_private: true, url: '/api/links/attachments/9102?name=private', image },
  { file_name: 'denied.png', mime_type: 'image/png', file_size: 100, version: 'v1', is_image: true, is_private: true, url: null },
  { file_name: 'redacted.png', mime_type: 'image/png', file_size: 100, version: 'v1', is_image: true, is_private: true, url: null, redacted_url: '/api/links/attachments/9103?name=redacted', redacted_image: image },
  { file_name: 'restricted.txt.good', mime_type: 'text/plain', file_size: 100, version: 'v1', is_image: false, is_private: true, url: '/api/links/attachments/9001?version=fixture', has_redacted: true, redacted_url: '/api/links/attachments/9002?version=fixture' },
  { file_name: 'restricted.txt', mime_type: 'text/plain', file_size: 50, version: 'v1', is_image: false, is_redaction: true, url: '/api/links/attachments/9002?version=fixture' },
  { file_name: 'private-note.txt.good', mime_type: 'text/plain', file_size: 50, version: 'v1', is_private: true, url: null },
  { file_name: wide_file, mime_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', file_size: 23552, version: 'v1', is_image: false, url: '/api/links/attachments/9200?version=fixture' },
  ... ['one', 'two', 'three', 'four', 'five', 'six'].map((name, index) => ({ file_name: `${name}.txt`, mime_type: 'text/plain', file_size: 1024, version: 'v1', is_image: false, url: `/api/links/attachments/${9201 + index}?version=fixture` })),
]
const stories: ContentStorySummary[] = [{ id: 999, title: 'Known', labels: [], desc: 'Story card', cover: null, cover_label: null, cover_version: null, cover_url: null, event_dates: [], event_precision: 'day', created_at: '', updated_at: '' }]
const loading_fixture = useRoute().query.loading === '1'
const spacing_fixture = useRoute().query.spacing === '1'
const nested_links_fixture = useRoute().query.nestedLinks === '1'
const large_preview = ref(false)
const large_preview_source = useRoute().query.preview === 'fade'
  ? '/api/e2e-css-image?name=fade-large'
  : '/api/e2e-css-image?name=broken-large'
const lqip = 'data:image/jpeg;base64,/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAACAAQDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABQf/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCEAHUh/9k='
const loading_story = { ... stories[0]!, title: 'Loading list cover', cover: '/api/e2e-css-image?name=lqip-cover', cover_image: { ... image, lqip } }
const lazy_attachments = [{ ... attachments[0]!, file_name: 'lazy.png', url: '/api/e2e-css-image?name=lazy-body', is_private: true }]
const lazy_source = '<image-card src="att://lazy.png" alt="Lazy body" />'
const spacing_source = `
<p><link-card src="att://one.txt"><code>测试</code></link-card><file-card src="att://${wide_file}" /></p>

<p><link-card src="att://two.txt">${'长链接在正文内应当随着内容折行'.repeat(16)}</link-card></p>

<p>Unwrapped media <image-card src="att://public.png" /><file-card src="att://one.txt" /></p>

<p><image-card src="att://denied.png" /> <image-card src="att://denied.png" /> <image-card src="att://denied.png" /></p>

<carousel><file-card src="att://one.txt" /><file-card src="att://two.txt" /> <file-card src="att://three.txt" /></carousel>

<carousel>
<file-card src="att://one.txt" />
<p>111<br>222<br>333</p>
<h2>轮播里的标题</h2>
<ul><li>列表甲</li><li>列表乙</li></ul>
<blockquote><p>轮播里的引用</p></blockquote>
<table><tbody><tr><td>表格甲</td><td>1</td></tr></tbody></table>
<pre><code>轮播里的代码</code></pre>
<carousel><p>内层轮播</p><file-card src="att://four.txt" /><file-card src="att://five.txt" /><file-card src="att://six.txt" /></carousel>
</carousel>

<p>起始 <carousel id="inline-carousel-fixture" class="author-carousel" title="A > B"><file-card src="att://four.txt" /><file-card src="att://five.txt" /><file-card src="att://six.txt" /></carousel> 结尾</p>
`
const markdown = `# Markdown layout

Before **normal prose**.

<carousel>
![Public **caption**](att://public.png) [](att://restricted.txt.good) [](att://restricted.txt) [](att://empty) [](content://Known) ![Private caption](att://private.png) ![Denied caption](att://denied.png) ![Redacted caption](att://redacted.png) ![Player caption](https://player.bilibili.com/player.html?bvid=fixture)
</carousel>

after *normal prose*.

[Private ordinary link](att://restricted.txt.good) [Redacted ordinary link](att://restricted.txt) [Public ordinary link](att://one.txt)

Inline prose ![Inline caption](att://public.png) stays outside the strip and wraps normally across the available width.

<carousel>
[](att://one.txt) [](att://two.txt) [](att://private-note.txt.good) [](att://three.txt)
</carousel>

<carousel>
[](att://four.txt) [](att://five.txt) [](att://six.txt)
</carousel>
`
const nested_links_source = '<p><link-card src="att://public.png"><strong>外层标题</strong> <link-card src="att://private.png">内层链接</link-card> 外层说明</link-card></p>'

async function remount() {
  visible.value = false
  await nextTick()
  visible.value = true
}
</script>

<style scoped>
:deep(.author-carousel) {
  width: 180px;
}
</style>
