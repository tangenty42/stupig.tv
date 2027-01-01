<template>
  <section v-if="embedded_ratings" class="p-4">
    <div class="h-screen" />
    <MyContentHtmlDraftPreview kind="story" :source="embedded_source" :attachments="[]" :folders="[]" :stories="embedded_stories" :public-view="false" />
    <div class="h-screen" />
  </section>
  <section v-else-if="calendar_fixture" class="p-4">
    <MyContentStoryCalendar :stories="calendar_stories" initial_month="2026-12" />
    <MyContentStoryCalendar :stories="calendar_stories" initial_month="2026-12" :highlight_id="1" />
  </section>
  <section v-else-if="ratings_fixture" class="p-4">
    <MyContentStoryPublishedList :stories="rated_stories" :active-labels="new Set<string>()" :loading="false" :sort-by-rating="true" />
    <div v-if="long_list" class="h-screen" />
  </section>
  <section v-else-if="loading_fixture" class="p-4">
    <MyContentStoryPublishedList
      data-testid="loading-list" :stories="[loading_story]" :active-labels="new Set<string>()"
      :loading="false" :sort-by-rating="true"
    />
    <!-- The full-page header fade must not paint over the separate list-card sample. -->
    <div class="overflow-clip">
      <MyContentEntryHeader title="Loading cover" :labels="[]" cover="/api/e2e-css-image?name=plain-cover" />
    </div>
    <button type="button" @click="large_preview = true">
      打开测试大图
    </button>
    <ClientOnly>
      <MyImagePreview v-model:visible="large_preview" :images="[large_preview_source]" />
    </ClientOnly>
    <div class="h-[4000px]" aria-hidden="true" />
    <MyContentHtmlDraftPreview kind="story" :source="lazy_source" :attachments="lazy_attachments" :folders="[]" :stories="[]" :public-view="false" />
  </section>
  <section v-else class="p-4">
    <button data-testid="layout-theme" @click="color_mode.preference = color_mode.value === 'dark' ? 'light' : 'dark'">
      切换主题
    </button>
    <button data-testid="layout-remount" @click="remount">
      重新挂载
    </button>
    <div data-testid="layout-preview" :style="{ width: narrow ? '288px' : '640px', maxWidth: '100%' }">
      <MyContentHtmlDraftPreview v-if="visible" kind="story" :source="preview_source" :attachments="attachments" :stories="stories" :folders="['empty']" :public-view="false" />
    </div>
    <button data-testid="layout-narrow" @click="narrow = ! narrow">
      切换窄屏
    </button>
  </section>
</template>

<script setup lang="ts">
import type { ContentAttachment, ContentStorySummary } from '@shared/types/content'

const color_mode = useColorMode()
const visible = ref(true)
const narrow = ref(false)
const wide_file = 'Week_11-1_Sample_Response_Essay_Media_Fear_Mongering__2___1__1.__docx'
const image = { revision: 1, width: 800, height: 320, lqip: null, has_original: false }
const attachments: ContentAttachment[] = [
  { file_name: 'public.png', mime_type: 'image/png', file_size: 100, is_image: true, url: '/api/links/attachments/9101?name=public', image },
  { file_name: 'private.png', mime_type: 'image/png', file_size: 100, is_image: true, is_private: true, url: '/api/links/attachments/9102?name=private', image },
  { file_name: 'denied.png', mime_type: 'image/png', file_size: 100, is_image: true, is_private: true, url: null },
  { file_name: 'redacted.png', mime_type: 'image/png', file_size: 100, is_image: true, is_private: true, url: null, redacted_url: '/api/links/attachments/9103?name=redacted', redacted_image: image },
  { file_name: 'restricted.txt.good', mime_type: 'text/plain', file_size: 100, is_image: false, is_private: true, url: '/api/links/attachments/9001?version=fixture', has_redacted: true, redacted_url: '/api/links/attachments/9002?version=fixture' },
  { file_name: 'restricted.txt', mime_type: 'text/plain', file_size: 50, is_image: false, is_redaction: true, url: '/api/links/attachments/9002?version=fixture' },
  { file_name: 'private-note.txt.good', mime_type: 'text/plain', file_size: 50, is_private: true, url: null },
  { file_name: wide_file, mime_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', file_size: 23552, is_image: false, url: '/api/links/attachments/9200?version=fixture' },
  ... ['one', 'two', 'three', 'four', 'five', 'six'].map((name, index) => ({ file_name: `${name}.txt`, mime_type: 'text/plain', file_size: 1024, is_image: false, url: `/api/links/attachments/${9201 + index}?version=fixture` })),
]
const stories: ContentStorySummary[] = [{ id: 999, title: 'Known', labels: [], desc: 'Story card', cover: null, cover_version: null, cover_url: null, event_dates: [], event_precision: 'day', created_at: '', updated_at: '' }]
const loading_fixture = useRoute().query.loading === '1'
const ratings_fixture = useRoute().query.ratings === '1'
const long_list = useRoute().query.tail === '1'
const embedded_ratings = useRoute().query.embeddedRatings === '1'
const embedded_stories = [{ ... stories[0]!, labels: ['#顶级', '回忆', '随笔'] }]
const embedded_source = `---
title: 正文评分
---

<p><content-card src="story://Known" /></p>

<content-card src="story://Known">档案图注</content-card>
`
const rated_stories = Array.from({ length: 11 }, (_, id) => ({
  ... stories[0]!, id: id + 1, title: `Story ${id + 1}`, labels: [['#夯', '#顶级', '#人上人', '#NPC', '#拉完了'][id % 5]!],
}))
const calendar_fixture = useRoute().query.calendar === '1'
const calendar_stories = [
  { ... stories[0]!, id: 1, title: '冬季运动会', event_dates: ['2026-11-30', '2026-12-08'] },
  { ... stories[0]!, id: 2, title: '校园艺术节', event_dates: ['2026-12-05', '2026-12-10'] },
  { ... stories[0]!, id: 3, title: '元旦晚会', event_dates: ['2026-12-31', '2027-01-01'] },
  { ... stories[0]!, id: 4, title: '寒假活动', event_dates: ['2027-01-31', '2027-03-01'] },
]
const spacing_fixture = useRoute().query.spacing === '1'
const nested_links_fixture = useRoute().query.nestedLinks === '1'
const large_preview = ref(false)
const large_preview_source = useRoute().query.preview === 'fade'
  ? '/api/e2e-css-image?name=fade-large'
  : '/api/e2e-css-image?name=broken-large'
const lqip = 'data:image/jpeg;base64,/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAACAAQDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABQf/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCEAHUh/9k='
const loading_story = {
  ... stories[0]!, title: 'Loading list cover', labels: ['必看', '#人上人'], visit_total: 17, event_dates: ['2026-12-12'],
  cover: '/api/e2e-css-image?name=lqip-cover', cover_image: { ... image, width: 320, height: 800, lqip },
}
const lazy_attachments = [{ ... attachments[0]!, file_name: 'lazy.png', url: '/api/e2e-css-image?name=lazy-body', is_private: true }]
const lazy_source = '---\ntitle: 正文图片加载\n---\n\n<image-card src="att://lazy.png" alt="Lazy body" />'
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
const source = `<h1>STML layout</h1>

<p>Before <strong>normal prose</strong>.</p>

<carousel>
  <image-card src="att://public.png">Public <strong>caption</strong></image-card>
  <file-card src="att://restricted.txt.good" />
  <file-card src="att://restricted.txt" />
  <file-card src="att://empty" />
  <content-card src="story://Known" />
  <image-card src="att://private.png">Private caption</image-card>
  <image-card src="att://denied.png">Denied caption</image-card>
  <image-card src="att://redacted.png">Redacted caption</image-card>
  <iframe-card src="https://player.bilibili.com/player.html?bvid=fixture">Player caption</iframe-card>
</carousel>

<p>after <em>normal prose</em>.</p>

<p>
  <link-card src="att://restricted.txt.good">Private ordinary link</link-card>
  <link-card src="att://restricted.txt">Redacted ordinary link</link-card>
  <link-card src="att://one.txt">Public ordinary link</link-card>
</p>

<p>Inline prose <image-card src="att://public.png">Inline caption</image-card> stays outside the strip and wraps normally across the available width.</p>

<carousel>
  <file-card src="att://one.txt" />
  <file-card src="att://two.txt" />
  <file-card src="att://private-note.txt.good" />
  <file-card src="att://three.txt" />
</carousel>

<carousel>
  <file-card src="att://four.txt" />
  <file-card src="att://five.txt" />
  <file-card src="att://six.txt" />
</carousel>
`
const nested_links_source = '<p><link-card src="att://public.png"><strong>外层标题</strong> <link-card src="att://private.png">内层链接</link-card> 外层说明</link-card></p>'

const preview_source = `---\ntitle: 布局测试\n---\n${nested_links_fixture ? nested_links_source : spacing_fixture ? spacing_source : source}`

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
