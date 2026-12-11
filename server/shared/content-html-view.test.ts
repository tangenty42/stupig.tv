import type { ContentStoryAttachment, ContentStorySummary } from './types/content'
import { parseArchive } from '@stupig/stml'
import { describe, expect, it } from 'vitest'
import { projectAuthoredContentHtml, projectContentHtml } from './content-html-view'

function attachment(file_name: string, id: number, extra: Partial<ContentStoryAttachment> = {}): ContentStoryAttachment {
  return {
    file_name, id, url: `/api/links/attachments/${id}?version=file-${id}`, version: `file-${id}`,
    mime_type: 'image/png', is_image: true, file_size: 30, ... extra,
  }
}

const title = '---\ntitle: 档案\n---\n'
const deniedFile = attachment('vault.good/photo.png', 5, {
  is_private: true,
  url: '/api/links/attachments/5?version=private-version',
  image: { revision: 1, width: 300, height: 400, lqip: 'private-pixels', has_original: true },
})

describe('pure HTML viewer projection', () => {
  it('projects the frozen cutover’s generated quote heading without consuming ordinary quote content', () => {
    const source = title + [
      '<blockquote id="old" class="markdown-alert markdown-alert-caution"><p><strong>旧 &lt;标题&gt;</strong></p><p>正文</p></blockquote>',
      '<blockquote class="markdown-alert markdown-alert-caution" var="info" title="新标题"><p><strong>第一段</strong></p></blockquote>',
      '<blockquote class="markdown-alert markdown-alert-caution"><p><strong><good>机密内容</good></strong></p></blockquote>',
    ].join('')
    const document = parseArchive(source)
    const published = projectContentHtml(document, { canReadPrivate: false })
    expect(published?.nodes).toMatchObject([
      { attrs: { id: 'old', var: 'error', title: '旧 <标题>' }, children: [{ tag: 'p', children: [{ type: 'text', text: '正文' }] }] },
      { attrs: { var: 'info', title: '新标题' }, children: [{ tag: 'p', children: [{ tag: 'strong' }] }] },
      { children: [{ tag: 'p', children: [{ tag: 'strong', children: [{ type: 'redacted' }] }] }] },
    ])
    expect(JSON.stringify(published)).not.toContain('机密内容')
  })

  it('preserves each YAML label as a complete item in the public summary', () => {
    const source = `---\ntitle: 档案\nlabels:\n  - 现场 记录\n  - /置顶\n---\n<p>正文</p>`
    const view = projectContentHtml(parseArchive(source), { canReadPrivate: false })
    expect(view?.meta.labels).toEqual(['现场 记录', '/置顶'])
  })

  it('skips author formatting checks without changing the projected content', () => {
    const source = `---
title: 档案  # 摘要
labels:
    - 记录
---
<section>
  <pre><code>
    one
      two
  </code></pre>


  <table>
    <tr>
      <td colspan rowspan="3">单元格</td>
    </tr>
  </table>

  <p>公开 <good>机密</good></p>
</section>`
    const author = parseArchive(source)
    const reader = parseArchive(source, { lintFormatting: false })
    expect(author.diagnostics.map(issue => issue.code)).toEqual(expect.arrayContaining(['W03', 'W13', 'W15', 'W29']))
    expect(author.diagnostics.some(issue => issue.source === 'format')).toBe(true)
    expect(reader.diagnostics).toEqual([])
    expect(reader.nodes).toEqual(author.nodes)
    const options = { canReadPrivate: false, source }
    const view = projectContentHtml(reader, options)
    expect(view).toEqual(projectContentHtml(author, options))
    expect(JSON.stringify(view)).toContain('one\\n  two')
    expect(JSON.stringify(view)).not.toContain('机密')
  })

  it('removes the whole private subtree and preserves inline and block redaction placement', () => {
    const source = `${title}<p>公开文字 <good id="private-node"><image-card src="att://vault.good/photo.png">机密图注</image-card></good> 之后</p>
<good><p>机密段落</p><good>嵌套段落</good></good>
<p>下一段</p>`
    const document = parseArchive(source)
    const projected = projectContentHtml(document, { canReadPrivate: false, attachments: [deniedFile], source, sourceAnchors: true })
    expect(projected?.nodes[0]).toMatchObject({
      tag: 'p', children: [{ type: 'text', text: '公开文字 ' }, { type: 'redacted', placement: 'inline' }, { type: 'text', text: ' 之后' }],
    })
    expect(projected?.nodes[2]).toEqual({ type: 'redacted', placement: 'block' })
    expect(JSON.stringify(projected)).not.toMatch(/private-node|vault\.good|private-version|机密图注|机密段落|嵌套段落|"line"/)
    expect(projectContentHtml(document, { canReadPrivate: true, attachments: [deniedFile], source, sourceAnchors: true })?.nodes[2]).toMatchObject({ tag: 'good', block: true, line: 1 })
  })

  it.each(['audio', 'video'])('preserves direct %s sources and redacts the whole private player', (tag) => {
    const urls = ['https://example.test/first.ogg', 'https://example.test/second.mp4']
    const sources = urls.map(url => `<source src="${url}">`).join('')
    const source = `${title}<good><${tag} controls>${sources}备用文字</${tag}></good>`
    const document = parseArchive(source, { lintFormatting: false })
    expect(document.diagnostics).toEqual([])
    expect(projectContentHtml(document, { canReadPrivate: true })?.nodes).toMatchObject([{
      tag: 'good', children: [{
        tag,
        children: [... urls.map(url => ({ tag: 'source', resource: { status: 'ready', url } })), { type: 'text', text: '备用文字' }],
      }],
    }])
    expect(projectContentHtml(document, { canReadPrivate: false })?.nodes).toEqual([{ type: 'redacted', placement: 'block' }])
  })

  it('resolves matching card and cover references while dropping project protocols on native elements', () => {
    const file = attachment('photo.png', 6)
    const source = [
      '---', 'title: 档案', 'cover: att://photo.png', '---',
      '<link-card src="att://photo.png"><a href="att://photo.png">原生链接</a></link-card>',
      '<img src="att://photo.png">',
      '<audio src="att://photo.png"></audio>',
      '<video src="https://example.test/clip.mp4" poster="att://photo.png"><source src="att://photo.png"></video>',
      '<image-card src="att://photo.png" />',
    ].join('\n')
    const document = parseArchive(source)
    for (const canReadPrivate of [false, true]) {
      const options = { canReadPrivate, attachments: [file] }
      for (const view of [projectContentHtml(document, options), projectAuthoredContentHtml(document, source, options)]) {
        expect(view?.meta.cover).toMatchObject({ status: 'ready', url: file.url })
        const elements = view?.nodes.filter(node => node.type === 'element') ?? []
        expect(elements).toMatchObject([
          { tag: 'link-card', resource: { status: 'ready', url: file.url }, children: [{ tag: 'a', resource: { status: 'invalid' } }] },
          { tag: 'img', resource: { status: 'invalid' } },
          { tag: 'audio' },
          { tag: 'video', resource: { status: 'ready', url: 'https://example.test/clip.mp4' }, children: [{ tag: 'source' }] },
          { tag: 'image-card', resource: { status: 'ready', url: file.url } },
        ])
        expect(elements[2]?.resource).toBeUndefined()
        expect(elements[3]?.poster).toBeUndefined()
        expect(elements[3]?.children[0]).not.toHaveProperty('resource')
        expect(JSON.stringify(view)).not.toContain('att://')
      }
    }
  })

  it('projects cards with phrasing captions and redacted good within the same paragraph', () => {
    const src = 'https://player.bilibili.com/player.html?bvid=BV1'
    const secretSrc = 'https://player.bilibili.com/player.html?bvid=private-video'
    const source = `${title}<p><iframe-card src="${src}"><em>片段</em></iframe-card> <good>机密备注 <iframe-card src="${secretSrc}" /></good></p>

<iframe-card src="${src}"><p>整段图注</p></iframe-card>`
    const document = parseArchive(source)
    const visitor = projectContentHtml(document, { canReadPrivate: false, source })
    expect(visitor?.nodes).toMatchObject([
      { tag: 'p', block: true, children: [
        { tag: 'iframe-card', block: false, children: [{ tag: 'em' }], resource: { status: 'ready' } },
        { type: 'text', text: ' ' },
        { type: 'redacted', placement: 'inline' },
      ] },
      { type: 'text', text: '\n\n' },
      { tag: 'iframe-card', block: true, children: [{ tag: 'p', block: true }] },
    ])
    expect(JSON.stringify(visitor)).not.toMatch(/机密备注|private-video/u)
    const full = projectContentHtml(document, { canReadPrivate: true, source })
    expect(full?.nodes[0]).toMatchObject({ children: [
      { tag: 'iframe-card' }, { text: ' ' }, {
        tag: 'good', block: false, children: [{ text: '机密备注 ' }, { tag: 'iframe-card', block: false }],
      },
    ] })
  })

  it('keeps the publicly projected image caption and drops denied link, folder and resource details', () => {
    const source = `${title}<file-card src="att://vault.good" />
<link-card src="att://vault.good/photo.png" title="原件提示">机密链接标签</link-card>
<image-card src="att://vault.good/photo.png" alt="原件提示">图注 <link-card src="att://vault.good/photo.png">另一个机密链接</link-card> 结尾</image-card>
<a href="https://site.test/api/links/%61ttachments/%2B5?version=supplied">旧固定地址</a>`
    const view = projectContentHtml(parseArchive(source), { canReadPrivate: false, origin: 'https://site.test/', attachments: [deniedFile] })
    const elements = view?.nodes.filter(node => node.type === 'element')
    expect(elements).toMatchObject([
      { sourceKind: 'folder', resource: { status: 'denied' }, attrs: {}, children: [] },
      { sourceKind: 'link', resource: { status: 'denied' }, attrs: {}, children: [] },
      { resource: { status: 'denied' }, attrs: {}, children: [
        { text: '图注 ' },
        { resource: { status: 'denied' }, children: [] },
        { text: ' 结尾' },
      ] },
      { sourceKind: 'link', resource: { status: 'denied' }, children: [] },
    ])
    expect(JSON.stringify(view)).not.toMatch(/vault\.good|supplied|private-pixels|private-version|原件提示|机密链接|旧固定地址/)
    expect(JSON.stringify(projectContentHtml(parseArchive(source), { canReadPrivate: false, attachments: [deniedFile] }))).not.toContain('version=supplied')
  })

  it('selects the redacted URL and image metadata and only uses original versions for authorized body views', () => {
    const twin = attachment('photo.png', 6, {
      is_private: false,
      is_redaction: true,
      image: { revision: 2, width: 60, height: 70, lqip: 'public-pixels', has_original: false },
    })
    const original = attachment('photo.png.good', 7, {
      is_private: true, redacted_url: twin.url, redacted_image: twin.image, image: deniedFile.image,
    })
    const source = '---\ntitle: 档案\ncover: att://photo.png.good\n---\n<image-card src="att://photo.png.good?version=source#crop"></image-card>\n<file-card src="att://photo.png" />'
    const document = parseArchive(source)
    const attachments = [original, twin]
    const visible = projectContentHtml(document, { canReadPrivate: false, attachments })
    const full = projectContentHtml(document, { canReadPrivate: true, attachments })
    const representation = { status: 'ready', privacy: 'redacted', url: twin.url, image: twin.image }
    expect(visible?.meta.cover).toMatchObject(representation)
    expect(full?.meta.cover).toMatchObject(representation)
    expect(visible?.nodes[0]).toMatchObject({ resource: representation })
    expect(visible?.nodes[2]).toMatchObject({ resource: representation })
    expect(full?.nodes[0]).toMatchObject({ resource: { status: 'ready', privacy: 'private', url: `${original.url}#crop`, image: original.image } })
    expect(JSON.stringify(visible)).not.toMatch(/photo\.png\.good|private-pixels|file-7|version=source/)
    const cached = projectContentHtml(document, { canReadPrivate: false, attachments: [original] })
    expect(cached?.nodes[0]).toMatchObject({ resource: { ... representation, title: 'photo.png' } })
  })

  it('keeps legacy relative attachment links inert and still hides denied labels', () => {
    const source = `${title}<a href="/api/links/attachments/5">机密文件名</a>`
    const document = parseArchive(source)
    const options = { attachments: [deniedFile], origin: 'https://site.test' }
    for (const canReadPrivate of [false, true]) {
      const view = projectContentHtml(document, { ... options, canReadPrivate })
      expect(view?.nodes[0]).toMatchObject(canReadPrivate
        ? { resource: { status: 'invalid' }, children: [{ text: '机密文件名' }] }
        : { resource: { status: 'denied' }, children: [] })
    }
  })

  it('retains native attributes, resolves story cards and distinguishes invalid references', () => {
    const story: ContentStorySummary = {
      id: 8, title: '空 格', labels: [], event_precision: 'day', event_dates: [],
      created_at: '', updated_at: '', desc: null, cover: 'unchecked-cover.good', cover_url: null, cover_label: 'unchecked-alt', cover_version: null,
    }
    const source = `${title}<table><tr><td colspan="2" class="text-right">公开</td></tr></table>
<link-card src="content://空 格"></link-card>
<story-card src="content://空 格#章节"><p>作者写的图注</p></story-card>
<story-card src="content://找不到的档案" />
<image-card src="att://broken.png">仍可公开的说明</image-card>
<iframe-card src="https://player.bilibili.com/player.html?bvid=BV1">说明</iframe-card>`
    const result = projectContentHtml(parseArchive(source), { canReadPrivate: false, stories: [story] })
    const elements = result?.nodes.filter(node => node.type === 'element')
    expect(elements).toMatchObject([
      { tag: 'table', children: [{ tag: 'tr', children: [{ tag: 'td', attrs: { colspan: '2', class: 'text-right' } }] }] },
      { tag: 'link-card', sourceKind: 'link', resource: { status: 'ready', url: '/content/8', story: undefined } },
      {
        tag: 'story-card',
        sourceKind: 'story',
        block: true,
        resource: { status: 'ready', url: '/content/8#%E7%AB%A0%E8%8A%82', story: { id: 8, title: '空 格', cover: { status: 'invalid' } } },
        children: [{ tag: 'p', children: [{ text: '作者写的图注' }] }],
      },
      { tag: 'story-card', sourceKind: 'story', resource: { status: 'invalid' } },
      { tag: 'image-card', resource: { status: 'invalid' }, children: [{ text: '仍可公开的说明' }] },
      { tag: 'iframe-card', resource: { status: 'ready', url: 'https://player.bilibili.com/player.html?bvid=BV1' } },
    ])
    expect(JSON.stringify(result)).not.toMatch(/att:\/\/|content:\/\/|unchecked-/)
  })

  it('applies attachment checks to authored fixed links used as a related story cover', () => {
    const story: ContentStorySummary = {
      id: 8, title: '另一篇', labels: [], event_precision: 'day', event_dates: [],
      created_at: '', updated_at: '', desc: null, cover: deniedFile.url, cover_url: null, cover_label: 'unchecked-alt', cover_version: null,
    }
    const document = parseArchive(`${title}<story-card src="content://另一篇" />`)
    const view = projectContentHtml(document, { canReadPrivate: false, stories: [story], attachments: [deniedFile] })
    expect(view?.nodes[0]).toMatchObject({ resource: { status: 'ready', story: { cover: { status: 'denied' } } } })
    expect(JSON.stringify(view)).not.toMatch(/private-version|unchecked-alt/)
  })

  it('uses the displayed cover file name for a related story card', () => {
    const story: ContentStorySummary = {
      id: 8, title: '另一篇', labels: [], event_precision: 'day', event_dates: [],
      created_at: '', updated_at: '', desc: null, cover: 'https://example.test/album/cover.png',
      cover_url: null, cover_label: '旧封面说明', cover_version: null,
    }
    const document = parseArchive(`${title}<story-card src="content://另一篇" />`)
    const view = projectContentHtml(document, { canReadPrivate: false, stories: [story] })
    expect(view?.nodes[0]).toMatchObject({ resource: { status: 'ready', story: { coverAlt: 'cover.png', cover: { status: 'ready', url: story.cover } } } })
  })

  it('anchors a standalone carousel by its whole source range and skips horizontally positioned descendants', () => {
    const source = [
      '---',
      'title: 档案',
      '---',
      '<h2>开始</h2>',
      '<carousel>',
      '  <image-card src="/photo.png">图注</image-card>',
      '  <carousel>',
      '    <p>内层</p>',
      '  </carousel>',
      '</carousel>',
      '<p>前 <carousel><image-card src="/other.png"></image-card></carousel> 后</p>',
      '<ul>',
      '  <li>列表</li>',
      '</ul>',
      '<file-card src="att://档案.txt" />',
      '<carousel><image-card src="/last.png"></image-card></carousel>',
    ].join('\r\n')
    const document = parseArchive(source)
    const authorized = projectContentHtml(document, { canReadPrivate: true, source, sourceAnchors: true })
    const elements = authorized?.nodes.filter(node => node.type === 'element')
    expect(elements).toMatchObject([
      { tag: 'h2', line: 0 },
      { tag: 'carousel', block: true, line: 1, endLine: 7 },
      { tag: 'p', line: 7 },
      { tag: 'ul', line: 8 },
      { tag: 'file-card', line: 11 },
      { tag: 'carousel', block: true, line: 12, endLine: 13 },
    ])
    expect(JSON.stringify(elements?.[1]?.children)).not.toMatch(/"line"|"endLine"/)
    expect(elements?.[2]?.children[1]).toMatchObject({ tag: 'carousel', block: false })
    expect(elements?.[2]?.children[1]).not.toHaveProperty('line')
    expect(elements?.[2]?.children[1]).not.toHaveProperty('endLine')
    expect(elements?.[3]?.children[1]).toMatchObject({ tag: 'li', line: 9 })
    const visitor = projectContentHtml(document, { canReadPrivate: false, source, sourceAnchors: true })
    expect(visitor).not.toBeNull()
    expect(JSON.stringify(visitor)).not.toMatch(/"line"|"endLine"/)
    expect(JSON.stringify(projectContentHtml(document, { canReadPrivate: true, source }))).not.toMatch(/"line"|"endLine"/)
  })

  it('returns no public representation for malformed privacy boundaries or HTML with blocking errors', () => {
    const options = { canReadPrivate: false }
    expect(projectContentHtml(parseArchive(`${title}<good><p>机密未闭合</p>`), options)).toBeNull()
    expect(projectContentHtml(parseArchive(`${title}<p>亮点</p><script>javascript</script>`), options)).toBeNull()
  })

  it('anchors the public simulation to the author source while concealing the private subtree', () => {
    const source = `${title}<p>公开</p>\n<good>\n  <p>只在源码里</p>\n</good>\n<p>后续</p>`
    const document = parseArchive(source)
    const preview = projectAuthoredContentHtml(document, source, { canReadPrivate: false })
    expect(preview?.nodes[2]).toEqual({ type: 'redacted', placement: 'block', line: 1 })
    expect(preview?.nodes[4]).toMatchObject({ type: 'element', tag: 'p', line: 4 })
    expect(JSON.stringify(preview)).not.toContain('只在源码里')
    expect(projectContentHtml(document, { canReadPrivate: false, source, sourceAnchors: true })?.nodes[2]).toEqual({ type: 'redacted', placement: 'block' })
  })
})
