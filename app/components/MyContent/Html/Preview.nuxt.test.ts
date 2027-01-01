import type { ContentAttachment, ContentStorySummary } from '@shared/types/content'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { projectAuthoredContentHtml, projectContentHtml } from '@shared/content-html-view'
import { parseArchive } from '@stupig/stml'
import { planArchiveFormat } from '@stupig/stml/format-fixes'
import { flushPromises } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import { h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { observe_table_widths } from '~/features/content/stml/preview/table-widths'
import DraftPreview from './DraftPreview.vue'
import Preview from './Preview.vue'

mockNuxtImport('useMyToast', () => () => ({ info: vi.fn() }))
vi.mock('@shared/content-html-view', { spy: true })
vi.mock('~/features/content/stml/preview/table-widths', { spy: true })

const prefix = '---\ntitle: 档案\n---\n'

it('uses the loaded catalog before ID lookup and only reports a missing card after lookup', async () => {
  const story: ContentStorySummary = {
    id: 1, title: '另一篇', desc: null, labels: [], event_precision: 'day', event_dates: [],
    created_at: '', updated_at: '', cover: null, cover_version: null, cover_url: null,
  }
  const wrapper = await mountSuspended(DraftPreview, {
    props: {
      kind: 'story', source: `${prefix}<p><content-card src="story-id://1" /><content-card src="story-id://2">图注</content-card></p>`,
      attachments: [], folders: [], stories: [story], publicView: true, pendingCards: 'initial',
    },
  })
  try {
    expect(wrapper.get('.story-card-title').text()).toBe('另一篇')
    expect(wrapper.get('[role="status"]').text()).toContain('正在加载档案')
    expect(wrapper.get('.carousel-caption').text()).toBe('图注')
    expect(wrapper.text()).not.toContain('档案不存在')
    await wrapper.setProps({ targets: [], pendingCards: ['story/1/', 'story/2/'] })
    expect(wrapper.get('.story-card-title').text()).toBe('另一篇')
    expect(wrapper.text()).not.toContain('档案不存在')
    await wrapper.setProps({ targets: [{ scheme: 'story', id: '1', name: story.title }], pendingCards: [] })
    expect(wrapper.get('.story-card-title').text()).toBe('另一篇')
    expect(wrapper.get('.content-placeholder-failed').text()).toContain('档案不存在')
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
  }
  finally {
    wrapper.unmount()
  }
})

it('waits for a pinned policy without flashing a missing version', async () => {
  const wrapper = await mountSuspended(DraftPreview, {
    props: {
      kind: 'legal', source: `${prefix}<p><content-card src="legal-id://7/2" /></p>`,
      attachments: [], folders: [], stories: [], publicView: true, targets: [], pendingCards: ['legal/7/2'],
    },
  })
  try {
    expect(wrapper.get('[role="status"]').text()).toContain('正在加载协议')
    expect(wrapper.text()).not.toContain('协议版本不存在')
    await wrapper.setProps({ targets: [{ scheme: 'legal', id: '7', key: 'terms', name: '用户协议', version: 2 }], pendingCards: [] })
    expect(wrapper.get('.story-card-title').text()).toBe('用户协议')
  }
  finally {
    wrapper.unmount()
  }
})

it.each(['image-card', 'iframe-card'])('preserves the caption under an invalid %s', async (tag) => {
  const view = { meta: { title: '档案' }, nodes: [{
    type: 'element' as const, tag, attrs: {}, block: false, resource: { status: 'invalid' as const },
    children: [{ type: 'text' as const, text: '保留图注' }],
  }] }
  const wrapper = await mountSuspended(Preview, { props: { view } })
  try {
    expect(wrapper.get('.content-placeholder-media').text()).toContain('渲染失败')
    expect(wrapper.get('.carousel-caption').text()).toBe('保留图注')
  }
  finally {
    wrapper.unmount()
  }
})

it.each(['', 'aaa'])('uses the media placeholder for missing policy cards with caption "%s"', async (caption) => {
  const document = parseArchive(`${prefix}<p><content-card src="legal-id://7/2">${caption}</content-card></p>`, { kind: 'legal', lintFormatting: false })
  const view = projectContentHtml(document, { canReadPrivate: false })!
  const wrapper = await mountSuspended(Preview, { props: { view } })
  try {
    const card = wrapper.get('.carousel-item')
    expect(card.get('.content-placeholder-media').text()).toBe('渲染失败：协议版本不存在')
    expect(card.find('.carousel-caption').exists()).toBe(!! caption)
    if (caption)
      expect(card.get('.carousel-caption').text()).toBe(caption)
    expect(wrapper.find('.story-card, .card-brand, a').exists()).toBe(false)
  }
  finally {
    wrapper.unmount()
  }
})

it('renders the shared policy summary and keeps each card’s fragment for the same edition', async () => {
  const document = parseArchive(`${prefix}<p><content-card src="legal-id://7/2#scope" /> <link-card src="legal-id://7/2#intro">查看</link-card></p>`, { kind: 'legal', lintFormatting: false })
  const view = projectContentHtml(document, {
    canReadPrivate: false,
    entryTargets: new Map([['legal/7/2', { id: '7', key: 'terms', title: '条款', description: '协议说明', policy: { kind: 'sharing', current: true, editing: true, effective_at: '2026-12-01T00:00:00Z' } }]]),
  })!
  const wrapper = await mountSuspended(Preview, { props: { view } })
  try {
    const card = wrapper.get('p > a.story-card')
    expect(card.attributes('href')).toBe('/legal/terms/2#scope')
    expect(card.get('.card-brand-label').text()).toBe('协议与政策')
    expect(card.get('.story-card-title').text()).toBe('条款')
    expect(card.get('.story-card-desc').text()).toBe('协议说明')
    expect(card.text()).toContain('正文 第 2 版')
    expect(card.text()).toContain('可选共享 / terms')
    expect(card.text()).toContain('有草稿')
    expect(card.get('.story-card-date').text()).toContain('生效')
    expect(card.find('div, p, a').exists()).toBe(false)
    const link = wrapper.get('a.link-chip')
    expect(link.attributes('href')).toBe('/legal/terms/2#intro')
    expect(link.text()).toContain('查看')
  }
  finally {
    wrapper.unmount()
  }
})

const secret = '机密原文不能进入公开视图'
const originalUrl = '/api/links/attachments/11?version=private'
const publicUrl = '/api/links/attachments/12?version=public'
const source = `${prefix}<h2>上半场</h2>\n<good><p>${secret}</p></good>\n<p><image-card src="att://赛后.png.good">公开图注</image-card></p>`
const attachments: ContentAttachment[] = [
  { id: 11, file_name: '赛后.png.good', is_private: true, redacted_url: publicUrl, mime_type: 'image/png', file_size: 10, url: originalUrl, is_image: true },
  { id: 12, file_name: '赛后.png', is_redaction: true, mime_type: 'image/png', file_size: 5, url: publicUrl, is_image: true },
]

it('distinguishes an empty draft from fatal errors across preview modes', async () => {
  const wrapper = await mountSuspended(DraftPreview, {
    props: { kind: 'story', source: '', attachments: [], folders: [], stories: [], publicView: true },
  })
  try {
    expect(wrapper.get('[role="status"]').text()).toBeTruthy()
    await wrapper.setProps({ source: prefix })
    expect(wrapper.get('[role="status"]').text()).toBeTruthy()

    await wrapper.setProps({ source: '---\ntitle: 档案\n' })
    expect(wrapper.get('[role="alert"]').text()).toBeTruthy()
    await wrapper.setProps({ source: `${prefix}<p>正文</p><good>机密内容` })
    expect(wrapper.get('[role="alert"]').text()).toBeTruthy()

    await wrapper.setProps({ publicView: false })
    expect(wrapper.get('[role="alert"]').text()).toContain('档案预览失败')
    expect(wrapper.find('.story-body').exists()).toBe(false)
    await wrapper.setProps({ source: '---\ntitle: ""\n---\n<p>正文</p>' })
    expect(wrapper.get('[role="alert"]').text()).toContain('档案预览失败')
    await wrapper.setProps({ kind: 'legal', source: '---\ntitle: 协议\n---\n<p>正文' })
    expect(wrapper.get('[role="alert"]').text()).toContain('协议预览失败')
    await wrapper.setProps({ source: '---\ntitle: 协议\n---\n<p>正文</p>', blocked: true })
    expect(wrapper.get('[role="alert"]').text()).toContain('协议预览失败')
    await wrapper.setProps({ kind: 'story', blocked: false, publicView: true, source: `${prefix}<p>正文</p>` })
    expect(wrapper.get('.story-body').text()).toBe('正文')
  }
  finally {
    wrapper.unmount()
  }
})

it.each(['catalog', 'lookup'])('waits for draft attachments when %s finishes first', async (first) => {
  const wrapper = await mountSuspended(DraftPreview, {
    props: {
      kind: 'story', publicView: true, attachments: [], folders: [], stories: [],
      source: `${prefix}<p><image-card src="att-id://11">图注</image-card></p>
<p><file-card src="att-id://12">文件说明</file-card></p>
<p><file-card src="att-id://13" /></p>
<p><link-card src="att-id://12">附件链接</link-card></p>`,
      attachmentsLoading: true, pendingCards: 'initial',
    },
  })
  try {
    expect(wrapper.findAll('.content-placeholder-pending')).toHaveLength(3)
    expect(wrapper.text()).toContain('文件说明')
    expect(wrapper.text()).toContain('图注')
    expect(wrapper.text()).toContain('附件链接')
    expect(wrapper.find('[data-invalid-link], .content-placeholder-failed, [data-image-error]').exists()).toBe(false)
    if (first === 'lookup') {
      await wrapper.setProps({ pendingCards: [], targets: [{ scheme: 'att', id: '13', name: '资料', folder: true }] })
      expect(wrapper.findAll('.content-placeholder-pending')).toHaveLength(3)
    }
    await wrapper.setProps({
      attachments, attachmentsLoading: false, folders: ['资料'],
      nodes: [{ id: 13, parent_id: 0, kind: 'folder', path: '资料', name: '资料', version: '1' }],
    })
    expect(wrapper.find('.content-placeholder-pending, .content-placeholder-failed').exists()).toBe(false)
    expect(wrapper.get('img').attributes('src')).toBe(publicUrl)
    expect(wrapper.html()).not.toContain(originalUrl)
    expect(wrapper.get('[data-folder-card]').attributes('data-folder-card')).toBe('资料')
    expect(wrapper.get('.file-card-body').attributes('href')).toBe(publicUrl)
    await wrapper.setProps({ pendingCards: [], targets: [], attachments: [], folders: [], nodes: [] })
    expect(wrapper.findAll('.content-placeholder-failed')).toHaveLength(3)
    expect(wrapper.find('[data-invalid-link]').exists()).toBe(true)
  }
  finally {
    wrapper.unmount()
  }
})

it('restores a draft link when its attachment returns to the catalog', async () => {
  const url = '/api/links/attachments/20?version=restored'
  const wrapper = await mountSuspended(DraftPreview, {
    props: {
      kind: 'story',
      source: `${prefix}<link-card src="att://report.txt">报告</link-card>`,
      attachments: [],
      folders: [],
      stories: [],
      publicView: false,
    },
  })
  try {
    expect(wrapper.get('a[data-invalid-link]').text()).toContain('报告')
    expect(wrapper.find('a[href]').exists()).toBe(false)

    await wrapper.setProps({
      attachments: [{ id: 20, file_name: 'report.txt', mime_type: 'text/plain', file_size: 10, url, is_image: false }],
    })
    expect(wrapper.get(`a[href="${url}"]`).text()).toContain('报告')
    expect(wrapper.find('[data-invalid-link]').exists()).toBe(false)
  }
  finally {
    wrapper.unmount()
  }
})

it('skips equal catalogs and keeps the preview view when changed catalogs project the same body', async () => {
  const { url, ... attachment } = attachments[1]!
  const story: ContentStorySummary = {
    id: 1, title: '另一篇', desc: null, labels: [], event_precision: 'day', event_dates: [],
    created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', cover: null, cover_version: null, cover_url: null,
  }
  const wrapper = await mountSuspended(DraftPreview, {
    props: {
      kind: 'story',
      source: `${prefix}<p><link-card src="att://赛后.png">报告</link-card></p>`,
      attachments: [{ ... attachment, url }], folders: ['照片'], stories: [story], publicView: false,
    },
  })
  try {
    const rendered = wrapper.getComponent(Preview)
    const initial_view = rendered.props('view')
    const initial_spans = rendered.props('flowSpans')
    const project = vi.mocked(projectAuthoredContentHtml)
    project.mockClear()

    await wrapper.setProps({
      attachments: [{ url, ... attachment }], folders: ['照片'], stories: [{ ... story, labels: [], event_dates: [] }],
    })
    expect(project).not.toHaveBeenCalled()
    expect(rendered.props('view')).toBe(initial_view)
    expect(rendered.props('flowSpans')).toBe(initial_spans)

    await wrapper.setProps({ stories: [{ ... story, desc: '与这篇正文无关的摘要更新' }] })
    expect(project).toHaveBeenCalledTimes(1)
    expect(rendered.props('view')).toBe(initial_view)
    expect(rendered.props('flowSpans')).toBe(initial_spans)

    const updated_url = '/api/links/attachments/12?version=updated'
    await wrapper.setProps({ attachments: [{ ... attachment, url: updated_url }] })
    expect(project).toHaveBeenCalledTimes(2)
    expect(rendered.props('view')).not.toBe(initial_view)
    expect(wrapper.get('a').attributes('href')).toBe(updated_url)
  }
  finally {
    wrapper.unmount()
  }
})

it('keeps the published body layout when a new server projection has equivalent nodes', async () => {
  const markup = `${prefix}<h2>正文</h2><table><tbody><tr><td>原值</td></tr></tbody></table>`
  const view = projectContentHtml(parseArchive(markup), { canReadPrivate: false })!
  const wrapper = await mountSuspended(Preview, { props: { view, viewerKey: 'public' } })
  try {
    const measure = vi.mocked(observe_table_widths)
    const initial_measurements = measure.mock.calls.length
    const table = wrapper.get('table').element

    await wrapper.setProps({ view: structuredClone(view) })
    await wrapper.setProps({ view: projectContentHtml(parseArchive(markup.replace('title: 档案', 'title: 摘要更新')), { canReadPrivate: false })! })
    expect(measure).toHaveBeenCalledTimes(initial_measurements)
    expect(wrapper.get('table').element).toBe(table)

    await wrapper.setProps({ view: projectContentHtml(parseArchive(markup.replace('原值', '新值')), { canReadPrivate: false })! })
    expect(wrapper.get('td').text()).toBe('新值')
    expect(measure).toHaveBeenCalledTimes(initial_measurements + 1)
  }
  finally {
    wrapper.unmount()
  }
})

it('renders literal HTML and Markdown in another archive’s description as text', async () => {
  const desc = '1 < 2，<strong>示例</strong>，&lt;，**强调**'
  const target = parseArchive(`---\ntitle: 另一篇\ndescription: ${desc}\n---\n<p>正文</p>`)
  const origin = parseArchive(`${prefix}<p><content-card src="story://另一篇" /></p>`)
  const view = projectContentHtml(origin, {
    canReadPrivate: false,
    stories: [{
      id: 1, title: '另一篇', visit_total: 123, desc: target.meta?.description ?? null, labels: [], event_precision: 'day', event_dates: [],
      created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', cover: null, cover_version: null, cover_url: null,
    }],
  })!
  const wrapper = await mountSuspended(Preview, { props: { view } })
  try {
    const summary = wrapper.get('.story-card-desc')
    expect(wrapper.get('.story-views').text()).toContain('123')
    expect(summary.text()).toBe(desc)
    expect(summary.element.children).toHaveLength(0)
  }
  finally {
    wrapper.unmount()
  }
})

it('renders native bookmarks and links without card actions, including unavailable destinations', async () => {
  const markup = `${prefix}<p><a id="marker" title="段首"><a href="https://example.test/inner">内层</a></a></p>
<p><a href="https://example.test/outer"><a id="label">标题</a></a></p>
<p><link-card src="https://example.test/card"><em><a href="att://未找到">无效地址</a></em></link-card></p>
<p><a href="https://example.test/story">外层<a href="story://未找到">未找到</a></a></p>
<p><a href="#marker" target="_self" rel="bookmark"><em>段首</em></a> <a href="https://example.test/notes" download="笔记.txt">下载</a> <a href="#" download>本页</a></p>
<a href="https://example.test/section"><p>整段链接</p></a>`
  const view = projectContentHtml(parseArchive(markup), { canReadPrivate: false })!
  const wrapper = await mountSuspended(Preview, { props: { view } })
  try {
    const paragraphs = wrapper.findAll('.story-body > p')
    expect(paragraphs[0]!.get('a#marker[title="段首"] + a').attributes('href')).toBe('https://example.test/inner')
    expect(paragraphs[1]!.get('a[href="https://example.test/outer"] + a#label').text()).toBe('标题')
    const group = paragraphs[2]!.get('.link-group')
    expect(group.attributes('data-card-frame')).toBe('bordered')
    expect(group.get('.link-group-action > a').attributes('href')).toBe('https://example.test/card')
    expect(group.get('.link-card-label em > a:not([href])').text()).toBe('无效地址')
    expect(paragraphs[3]!.get('a[href="https://example.test/story"]').text()).toBe('外层')
    expect(paragraphs[3]!.get('a:not([href])').text()).toBe('未找到')
    const plain = paragraphs[4]!
    expect(plain.get('a[href="#marker"][target="_self"][rel="bookmark"] > em').text()).toBe('段首')
    expect(plain.get('a[download="笔记.txt"]').attributes('target')).toBeUndefined()
    expect(plain.get('a[href="#"]').attributes('download')).toBe('')
    expect(plain.find('.link-card, .link-card-open').exists()).toBe(false)
    expect(wrapper.get('a[href="https://example.test/section"] > p').text()).toBe('整段链接')
    expect(wrapper.find('[data-invalid-link], [tabindex], a[role="link"]').exists()).toBe(false)
    expect(wrapper.find('a a').exists()).toBe(false)
  }
  finally {
    wrapper.unmount()
  }
})

it('only separates the outer link while its private inner action is visible', async () => {
  const markup = `${prefix}<p><a href="https://example.test/outer">外层 <good><a href="https://example.test/inner">内层</a></good></a></p>`
  const document = parseArchive(markup)
  const wrapper = await mountSuspended(Preview, { props: { view: projectContentHtml(document, { canReadPrivate: true })! } })
  try {
    expect(wrapper.get('.private-content-body a').attributes('href')).toBe('https://example.test/inner')
    expect(wrapper.get('p > a').text()).toBe('外层')
    expect(wrapper.find('.link-group, a a').exists()).toBe(false)

    await wrapper.setProps({ view: projectContentHtml(document, { canReadPrivate: false })! })
    const outer = wrapper.get('.story-body > p > a')
    expect(outer.attributes('href')).toBe('https://example.test/outer')
    expect(outer.find('.content-placeholder-private').exists()).toBe(true)
    expect(wrapper.findAll('a')).toHaveLength(1)
  }
  finally {
    wrapper.unmount()
  }
})

it('gives embedded players their own controls inside a link card', async () => {
  const src = 'https://player.bilibili.com/player.html?bvid=BV1'
  const markup = `${prefix}<link-card src="https://example.test/video"><iframe src="${src}"></iframe></link-card>
<link-card src="https://example.test/audio"><audio controls></audio></link-card>
<link-card src="https://example.test/silent"><audio></audio></link-card>`
  const view = projectContentHtml(parseArchive(markup), { canReadPrivate: false })!
  const wrapper = await mountSuspended(Preview, { props: { view } })
  try {
    expect(wrapper.get('.link-card-label iframe').attributes('src')).toBe(src)
    expect(wrapper.find('.link-card-label audio[controls]').exists()).toBe(true)
    expect(wrapper.findAll('.link-group-action > a').map(link => link.attributes('href'))).toEqual(['https://example.test/video', 'https://example.test/audio'])
    expect(wrapper.find('a[href="https://example.test/silent"] audio').exists()).toBe(true)
  }
  finally {
    wrapper.unmount()
  }
})

it('renders authorized projection nodes and drops the former audience’s gallery on a view change', async () => {
  const full = projectContentHtml(parseArchive(source), { canReadPrivate: true, attachments })!
  const visible = projectContentHtml(parseArchive(source), { canReadPrivate: false, attachments })!
  const wrapper = await mountSuspended(Preview, {
    props: { view: full, viewerKey: 'editor' },
    global: { stubs: { MyImagePreview: { props: ['visible', 'images'], template: '<div data-gallery :data-images="images.join(\',\')" />' } } },
  })
  try {
    expect(wrapper.get('.story-section > h2').text()).toBe('上半场')
    expect(wrapper.get('.private-block').text()).toContain(secret)
    const image = wrapper.get('.img-frame > img')
    expect(image.attributes('src')).toBe(originalUrl)
    Object.defineProperties(image.element, {
      complete: { value: true },
      naturalWidth: { value: 300 },
      naturalHeight: { value: 150 },
    })
    await image.trigger('load')
    await image.trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-gallery]').attributes('data-images')).toBe(originalUrl)

    await wrapper.setProps({ view: visible, viewerKey: 'public' })
    await flushPromises()
    expect(wrapper.find('[data-gallery]').exists()).toBe(false)
    expect(wrapper.html()).not.toContain(originalUrl)
    expect(wrapper.text()).not.toContain(secret)
    expect(wrapper.get('.content-placeholder-private').text()).toBe('你无权查看此处的机密内容')
    expect(wrapper.get('.img-frame > img').attributes('src')).toBe(publicUrl)
    expect(wrapper.get('.carousel-caption').text()).toBe('公开图注')
  }
  finally {
    wrapper.unmount()
  }
})

it('preserves plain and mixed preformatted text inside the code scroll area', async () => {
  const source = [
    '<pre id="plain">&#10;  首行&#13;次行\r\n末行&#10;</pre>',
    '<pre id="mixed">&#13;<em>中&#13;&#10;行</em>后</pre>',
    '<pre id="code"><code>\r\n  &#10;第一行\r\n  第二行\r\n</code></pre>',
  ].join('\n\n')
  const document = parseArchive(prefix + source)
  const wrapper = await mountSuspended(Preview, { props: { view: projectContentHtml(document, { canReadPrivate: false })! } })
  try {
    const plain = wrapper.get('pre#plain > .code-scroll').element
    expect(plain.children).toHaveLength(0)
    expect(plain.textContent).toBe('\n  首行\n次行\n末行\n')
    expect(wrapper.get('pre#mixed').element.textContent).toBe('\n中\n行后')
    expect(wrapper.get('pre#mixed > .code-scroll > em').element.textContent).toBe('中\n行')
    expect(wrapper.get('pre#code > .code-scroll > code').element.textContent).toBe('\n第一行\n第二行')
  }
  finally {
    wrapper.unmount()
  }
})

it('renders a trailing arrow on each nested link and on a link labeled with its URL', async () => {
  const url = 'https://example.test/link'
  const outerUrl = 'https://example.test/outer'
  const markup = `${prefix}<p><link-card src="${outerUrl}"><link-card src="${url}"><em>标签</em></link-card></link-card> <link-card src="${url}"> </link-card></p>`
  const view = projectContentHtml(parseArchive(markup), { canReadPrivate: false })!
  const wrapper = await mountSuspended(Preview, { props: { view } })
  try {
    const links = wrapper.findAll('a.link-chip')
    expect(links.map(link => link.text())).toEqual(['标签', url])
    const inner = wrapper.get('.link-group > .link-card-label > a')
    expect(inner.attributes('href')).toBe(url)
    expect(inner.get('em').text()).toBe('标签')
    for (const link of links)
      expect(link.get('.link-card-label + .link-card-open:last-child').attributes('aria-hidden')).toBe('true')
    const outer = wrapper.get('.link-group-action > a')
    expect(outer.attributes('href')).toBe(outerUrl)
    expect(outer.get('.link-card-open').attributes('aria-hidden')).toBe('true')
    expect(wrapper.find('.link-card-icon, .link-card-tag').exists()).toBe(false)
  }
  finally {
    wrapper.unmount()
  }
})

it('renders native table and pre elements', async () => {
  const markup = `${prefix}<table id="scores"><caption class="archive-caption-bottom">表题</caption><tr><td class="text-right">1</td></tr></table>
<pre><code class="language-js">code</code></pre>`
  const view = projectContentHtml(parseArchive(markup), { canReadPrivate: false })!
  const wrapper = await mountSuspended(Preview, { props: { view } })
  try {
    const table = wrapper.get('.story-body > table#scores')
    expect(table.get('caption').attributes('style')).toContain('caption-side: bottom')
    const cell = table.get('tbody > tr > td')
    expect(cell.classes()).toContain('text-right')
    expect(cell.attributes('style')).toBeUndefined()
    expect(wrapper.get('.story-body > pre > .code-scroll > code.language-js').text()).toBe('code')
  }
  finally {
    wrapper.unmount()
  }
})

it('renders optional quote attributes as a plain-text heading and keeps the first body paragraph', async () => {
  const markup = `${prefix}<blockquote id="plain"><p>普通引用</p></blockquote>
<blockquote id="title" title="仅有标题"><p>引用内容</p></blockquote>
<blockquote id="info" var="info"><p>说明正文</p></blockquote>
<blockquote id="warning" class="authored" var="warning" title="留意 &lt;b&gt;标签&lt;/b&gt;"><p>首段 <em>保留</em></p></blockquote>
<blockquote id="error" var="error"><p>错误说明</p></blockquote>
<blockquote id="tip" var="tip" title=""><p>小贴士正文</p></blockquote>`
  const view = projectContentHtml(parseArchive(markup), { canReadPrivate: false })!
  const wrapper = await mountSuspended(Preview, { props: { view } })
  try {
    expect(wrapper.get('#plain').classes()).not.toContain('markdown-alert')
    expect(wrapper.get('#plain').find('.markdown-alert-title').exists()).toBe(false)
    expect(wrapper.get('#title .markdown-alert-title').text()).toBe('仅有标题')
    expect(wrapper.get('#title').classes()).not.toContain('markdown-alert')
    expect(wrapper.get('#info.markdown-alert-note .markdown-alert-title').text()).toBe('提示')
    expect(wrapper.get('#warning.authored.markdown-alert-warning .markdown-alert-title').text()).toBe('留意 <b>标签</b>')
    expect(wrapper.find('#warning b').exists()).toBe(false)
    expect(wrapper.get('#warning > p > em').text()).toBe('保留')
    expect(wrapper.get('#error.markdown-alert-caution .markdown-alert-title').text()).toBe('错误')
    expect(wrapper.get('#tip.markdown-alert-tip > p').text()).toBe('小贴士正文')
    expect(wrapper.get('#tip').find('.markdown-alert-title').exists()).toBe(false)
  }
  finally {
    wrapper.unmount()
  }
})

it('sizes native players from authored dimensions and keeps relative widths in their containing block', async () => {
  const url = 'https://player.bilibili.com/player.html?bvid=BV1'
  const markup = `${prefix}<iframe src="${url}" width="640" height="480" title="录像"></iframe>
<iframe src="${url}" width="600"></iframe>
<iframe src="${url}"></iframe>
<iframe src="${url}" width="100%" height="250"></iframe>`
  const view = projectContentHtml(parseArchive(markup), { canReadPrivate: false })!
  const wrapper = await mountSuspended(Preview, { props: { view } })
  try {
    const frames = wrapper.findAll('.native-iframe-frame')
    expect(frames.map(({ element }) => [(element as HTMLElement).style.width, (element as HTMLElement).style.getPropertyValue('--iframe-height')]))
      .toEqual([['640px', '75%'], ['600px', '25%'], ['300px', '50%']])
    expect(frames[0]!.get('iframe').attributes()).toMatchObject({ src: url, title: '录像', width: '640', height: '480' })
    expect(wrapper.get('.story-body > iframe').attributes()).toMatchObject({ width: '100%', height: '250' })
  }
  finally {
    wrapper.unmount()
  }
})

it('renders a file caption separately and keeps empty media slots uncaptioned', async () => {
  const source = `${prefix}<file-card src="att://说明.txt">文件说明 <a href="https://example.test/notes">笔记</a></file-card>

<image-card src="https://example.test/empty.png"> </image-card>

<iframe-card src="https://player.bilibili.com/player.html?id=1" />

<link-card src="#more" />`
  const view = projectContentHtml(parseArchive(source), {
    canReadPrivate: false,
    attachments: [{ ... attachments[1]!, id: 13, file_name: '说明.txt', mime_type: 'text/plain', is_image: false, is_redaction: false, url: '/api/links/attachments/13' }],
  })!
  const wrapper = await mountSuspended(Preview, { props: { view } })
  try {
    const card = wrapper.get('.file-card')
    expect(card.get('.file-card-body').attributes('href')).toBe('/api/links/attachments/13')
    expect(card.get('.carousel-caption a').attributes('href')).toBe('https://example.test/notes')
    expect(wrapper.findAll('.carousel-caption')).toHaveLength(1)
    expect(wrapper.get('img[src="https://example.test/empty.png"]').attributes('alt')).toBe('图片')
    expect(wrapper.get('iframe').attributes('src')).toBe('https://player.bilibili.com/player.html?id=1')
    expect(wrapper.find('.link-chip[href="#more"]').exists()).toBe(true)
  }
  finally {
    wrapper.unmount()
  }
})

it('keeps block captions inside their authored paragraphs in SSR and the mounted preview', async () => {
  const image = '<image-card src="https://example.test/photo.png"><p>图注</p></image-card>'
  const markup = `${prefix}<p id="direct" class="photo" title="段落">前 ${image} 后</p>
<p id="nested"><em>${image}</em></p>
<p id="redacted"><image-card src="https://example.test/photo.png">
  <good>${secret}</good>
</image-card></p>
<p id="plain"><image-card src="https://example.test/photo.png">行内图注</image-card></p>`
  const view = projectAuthoredContentHtml(parseArchive(markup), markup, { canReadPrivate: false })!
  const template = document.createElement('template')
  template.innerHTML = await renderToString(h(Preview, { view }))
  const wrapper = await mountSuspended(Preview, { props: { view } })
  try {
    for (const body of [template.content.querySelector('.story-body')!, wrapper.get('.story-body').element]) {
      const direct = body.querySelector('div#direct.photo[role="paragraph"][title="段落"][data-line="0"]')
      expect(direct?.firstChild?.textContent).toBe('前 ')
      expect(direct?.querySelector('div.carousel-caption > p')?.textContent).toBe('图注')
      expect(direct?.lastChild?.textContent).toBe(' 后')
      expect(body.querySelector('div#nested[role="paragraph"] > em .carousel-caption > p')?.textContent).toBe('图注')
      expect(body.querySelector('div#redacted[role="paragraph"] .carousel-caption div.content-placeholder-private')).not.toBeNull()
      expect(body.textContent).not.toContain(secret)
      expect(body.querySelector('p#plain span.carousel-caption')?.textContent).toBe('行内图注')
      expect(body.children).toHaveLength(4)
    }
  }
  finally {
    wrapper.unmount()
  }
})

it('keeps list caption structure and the image’s accessible name across source line breaks', async () => {
  const first = `<li>甲 <strong>球员</strong><good>${secret}</good></li>`
  const second = '<li>乙</li>'
  const compact = `<ul>${first}${second}</ul>`
  const expanded = `<ul>\n  ${first}\n  ${second}\n</ul>`
  const viewFor = (caption: string) => projectContentHtml(
    parseArchive(`${prefix}<div><image-card src="att://赛后.png.good">${caption}</image-card></div>`),
    { canReadPrivate: false, attachments },
  )!
  const wrapper = await mountSuspended(Preview, { props: { view: viewFor(compact) } })
  try {
    for (const caption of [compact, expanded]) {
      await wrapper.setProps({ view: viewFor(caption) })
      const image = wrapper.get(`img[src="${publicUrl}"]`)
      expect(image.attributes('alt')).toBe('甲 球员 乙')
      expect(image.attributes('aria-label')).toBe('预览：甲 球员 乙')

      const items = wrapper.get('.carousel-caption > ul').findAll('li')
      expect(items).toHaveLength(2)
      expect(items[0]!.get('strong').text()).toBe('球员')
      expect(items[0]!.find('.content-placeholder-private').exists()).toBe(true)
      expect(items[1]!.text()).toBe('乙')
      expect(wrapper.html()).not.toContain(secret)
    }
  }
  finally {
    wrapper.unmount()
  }
})

it.each([true, false])('blocks a retired player URL even with an otherwise valid caption (private: %s)', (canReadPrivate) => {
  const source = `${prefix}<iframe-card src="iframe://player.bilibili.com/player.html?id=1">旧视频说明</iframe-card>`
  const document = parseArchive(source)
  expect(document.diagnostics).toContainEqual(expect.objectContaining({ code: 'SE17', severity: 'error' }))
  expect(projectAuthoredContentHtml(document, source, { canReadPrivate })).toBeNull()
})

it('preserves authored card attributes and click targets with or without a block caption', async () => {
  const markup = `${prefix}<link-card src="att://说明.txt" id="plain-file" class="plain-file" title="打开附件" />

<file-card src="att://说明.txt" id="captioned-file" class="captioned-file" title="附件说明">
  <p>文件说明 <a href="https://example.test/notes">笔记</a></p>
</file-card>`
  const download = '/api/links/attachments/13'
  const view = projectContentHtml(parseArchive(markup), {
    canReadPrivate: true, source: markup, sourceAnchors: true,
    attachments: [{ ... attachments[1]!, id: 13, file_name: '说明.txt', mime_type: 'text/plain', is_image: false, is_redaction: false, url: download }],
  })!
  const wrapper = await mountSuspended(Preview, { props: { view } })
  try {
    const plain = wrapper.get('a#plain-file.file-card.plain-file')
    const card = wrapper.get('div#captioned-file.file-card.captioned-file')
    expect(plain.attributes()).toMatchObject({ 'href': download, 'title': '打开附件', 'data-line': '0' })
    expect(plain.find('span.file-card-body').exists()).toBe(true)
    expect(card.attributes()).toMatchObject({ 'title': '附件说明', 'data-line': '2' })
    expect(card.attributes('href')).toBeUndefined()
    const body = card.get('a.file-card-body')
    const caption = card.get('div.carousel-caption')
    expect(body.element.parentElement).toBe(card.element)
    expect(caption.element.parentElement).toBe(card.element)
    const note = caption.get('p > a')

    await plain.trigger('click')
    await body.trigger('click')
    await caption.trigger('click')
    await note.trigger('click')
    expect(wrapper.emitted('activate')).toMatchObject([
      [{ url: download }, expect.any(MouseEvent)],
      [{ url: download }, expect.any(MouseEvent)],
    ])
  }
  finally {
    wrapper.unmount()
  }
})

it('renders story cards with independent caption links and a missing-story fallback', async () => {
  const markup = `${prefix}<content-card src="story://另一篇" id="plain-story" />

<content-card src="story://另一篇" id="captioned-story" title="查看另一篇">
  <p>档案说明 <a href="https://example.test/notes">笔记</a></p>
</content-card>

<content-card src="story://未找到" id="missing-story">保留图注</content-card>

<p><a href="#plain-story" id="outer-story-link">相关档案 <content-card src="story://另一篇" id="nested-story" /></a></p>

<p><link-card src="story://另一篇" id="empty-link" /> <link-card src="story://另一篇" id="named-link">看另一篇</link-card></p>`
  const view = projectContentHtml(parseArchive(markup), {
    canReadPrivate: false,
    stories: [{
      id: 42, title: '另一篇', desc: '另一篇的摘要', labels: ['#顶级'], event_precision: 'day', event_dates: [],
      created_at: '', updated_at: '', cover: null, cover_version: null, cover_url: null,
    }],
  })!
  const wrapper = await mountSuspended(Preview, { props: { view } })
  try {
    const plain = wrapper.get('a#plain-story.story-card')
    expect(plain.attributes('href')).toBe('/story/42')
    expect(plain.attributes('data-card-frame')).toBe('bordered')
    expect(plain.find('.carousel-caption').exists()).toBe(false)
    expect(plain.get('.card-brand + .story-card-summary > .story-watermark').attributes('data-rating')).toBe('4')

    const card = wrapper.get('div#captioned-story.story-card')
    expect(card.attributes('data-card-frame')).toBe('bordered')
    expect(card.attributes('title')).toBe('查看另一篇')
    const body = card.get('a.story-card-body')
    expect(body.attributes()).toMatchObject({ href: '/story/42', target: '_blank' })
    expect(body.get('.card-brand-label').text()).toBe('蠢猪档案')
    expect(body.get('.story-card-desc').text()).toBe('另一篇的摘要')
    expect(body.get('.card-brand + .story-card-summary > .story-watermark').attributes('data-rating')).toBe('4')
    const caption = card.get('div.carousel-caption')
    expect(body.element.parentElement).toBe(card.element)
    expect(caption.element.parentElement).toBe(card.element)
    const note = caption.get('p > a')
    expect(note.attributes('href')).toBe('https://example.test/notes')
    expect(card.find('a a').exists()).toBe(false)
    await body.trigger('click')
    await note.trigger('click')
    expect(wrapper.emitted('activate')).toMatchObject([[{ url: '/story/42' }, expect.any(MouseEvent)]])

    const missing = wrapper.get('#missing-story')
    expect(missing.attributes('data-card-frame')).toBe('')
    expect(missing.get('.content-placeholder-failed.content-placeholder-media').text()).toBe('渲染失败：档案不存在')
    expect(missing.get('.carousel-caption').text()).toBe('保留图注')
    expect(missing.find('a').exists()).toBe(false)
    expect(wrapper.get('a#outer-story-link + a#nested-story').attributes('href')).toBe('/story/42')

    const emptyLink = wrapper.get('a#empty-link.link-chip')
    const namedLink = wrapper.get('a#named-link.link-chip')
    expect(emptyLink.attributes('href')).toBe('/story/42')
    expect(emptyLink.get('.link-card-label').text()).toBe('/story/42')
    expect(namedLink.attributes('href')).toBe('/story/42')
    expect(namedLink.get('.link-card-label').text()).toBe('看另一篇')
  }
  finally {
    wrapper.unmount()
  }
})

it('emits body-line anchors for a whole carousel and keeps source positions out of public markup', async () => {
  const markup = `${prefix}<h2>章节</h2>\n<carousel>\n  <image-card src="https://example.test/a.png">图注</image-card>\n</carousel>\n<p>下一段</p>`
  const document = parseArchive(markup)
  const sourceView = projectContentHtml(document, { canReadPrivate: true, sourceAnchors: true, source: markup })!
  const readerView = projectContentHtml(document, { canReadPrivate: false, sourceAnchors: true, source: markup })!
  const wrapper = await mountSuspended(Preview, { props: { view: sourceView } })
  try {
    expect(wrapper.get('h2').attributes('data-line')).toBe('0')
    expect(wrapper.get('div.carousel-shell > .image-carousel').attributes('data-line')).toBe('1')
    expect(wrapper.get('.carousel-end-anchor').attributes('data-line')).toBe('4')
    expect(wrapper.find('.image-carousel [data-line]').exists()).toBe(false)
    expect(wrapper.get('.story-section > p').attributes('data-line')).toBe('4')
    const next = wrapper.get('.carousel-next')
    const strip = wrapper.get<HTMLElement>('.image-carousel')
    expect(next.attributes('data-hint')).toBe('true')
    strip.element.scrollLeft = 50
    await strip.trigger('scroll')
    expect(next.attributes('data-hint')).toBeUndefined()
    await wrapper.setProps({ view: readerView })
    expect(wrapper.find('.carousel-end-anchor').exists()).toBe(false)
    expect(wrapper.find('[data-line]').exists()).toBe(false)
  }
  finally {
    wrapper.unmount()
  }
})

it('restores identical carousels independently after the preview remounts', async () => {
  const carousel = '<carousel><span>相同</span><span>另一项</span></carousel>'
  const viewFor = (revision: number) => projectContentHtml(parseArchive(`${prefix}<h1>重挂</h1>\n${carousel}\n${carousel}\n<p>Revision ${revision}</p>`), { canReadPrivate: true })!
  const mount = (revision: number) => mountSuspended(Preview, { props: { view: viewFor(revision) } })
  const original = await mount(0)
  try {
    const strips = original.findAll('.image-carousel')
    for (const [index, left] of [420, 125].entries()) {
      strips[index]!.element.scrollLeft = left
      await strips[index]!.trigger('scroll')
    }
    await original.setProps({ view: viewFor(1) })
  }
  finally {
    original.unmount()
  }

  const restored = await mount(1)
  try {
    const strips = restored.findAll('.image-carousel')
    expect(strips.map(strip => strip.element.scrollLeft)).toEqual([420, 125])
    expect(restored.findAll('.carousel-next[data-hint]')).toHaveLength(0)
  }
  finally {
    restored.unmount()
  }
})

it('renders carousel prose and block items with gaps only between items', async () => {
  const source = `${prefix}<carousel> <p><em>一</em> 二</p><image-card src="https://example.test/a.png"></image-card><blockquote><p>三</p></blockquote> </carousel>`
  const view = projectContentHtml(parseArchive(source), { canReadPrivate: true, source })!
  const wrapper = await mountSuspended(Preview, { props: { view } })
  try {
    const items = wrapper.findAll('.image-carousel > *')
    expect(items.map(item => item.classes())).toEqual([
      ['carousel-content-item'],
      ['carousel-space'],
      ['carousel-item'],
      ['carousel-content-item'],
    ])
    expect(items[0]!.text()).toBe('一 二')
    expect(items[0]!.get('em').text()).toBe('一')
    expect(items[3]!.get('blockquote').text()).toBe('三')
  }
  finally {
    wrapper.unmount()
  }
})

it('preserves the visible gaps between block links in a carousel when formatting for publication', async () => {
  const links = ['甲', '乙', '丙'].map((label, index) => `<a href="https://example.test/${index}"><blockquote><p>${label}</p></blockquote></a>`)
  const markup = `${prefix}\n<carousel>${links[0]}${links[1]} ${links[2]}</carousel>\n\n<p>正文甲</p><p>正文乙</p>`
  const formatted = planArchiveFormat(markup).source
  expect(formatted).toContain('<p>正文甲</p>\n\n<p>正文乙</p>')

  const viewFor = (text: string) => projectAuthoredContentHtml(parseArchive(text), text, { canReadPrivate: false })!
  const wrapper = await mountSuspended(Preview, { props: { view: viewFor(markup) } })
  try {
    for (const text of [markup, formatted]) {
      await wrapper.setProps({ view: viewFor(text) })
      const items = wrapper.findAll('.image-carousel > *')
      expect(items.map(item => item.classes('carousel-space') ? null : item.get('a > blockquote').text()))
        .toEqual(['甲', '乙', null, '丙'])
    }
  }
  finally {
    wrapper.unmount()
  }
})
