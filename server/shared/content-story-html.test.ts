import { parseArchiveForEditor } from '@stupig/stml/editor-archive'
import { isArchiveWarningSuppressed } from '@stupig/stml/lint-suppressions'
import { describe, expect, it } from 'vitest'
import { map_story_html_refs, parse_story_html, read_story_labels, referenced_story_html_attachment_keys, serialize_story_labels, story_html_references } from './content-story-html'

const limits = { title_max_length: 120, label_max_bytes: 255, desc_max_bytes: 255, cover_max_bytes: 255, markdown_max_bytes: 4096 }

describe('archive source adapter', () => {
  it('materializes YAML labels, calendar entries, and the decoded cover path', () => {
    const source = `---
title: 春季 (记录)
labels:
  - /置顶
  - /人上人
  - 比赛 记录
time: 2026/2 ~ 2026/3
cover: att://相册/封面 (选定).png
---
<p>正文</p>`
    const { meta, issues } = parse_story_html(source, limits)
    expect(issues).toEqual([])
    expect(meta).toMatchObject({ labels: ['#置顶', '#人上人', '比赛 记录'], event_precision: 'month', event_entries: ['2026-02', '2026-03'], cover: '相册/封面 (选定).png', cover_label: null })
    expect(read_story_labels(serialize_story_labels(meta!.labels))).toEqual(meta!.labels)
  })

  it('expands YAML calendar ranges with four-digit years', () => {
    const entries = (time: string) => parse_story_html(`---\ntitle: 日期\ntime: ${time}\n---\n<p>正文</p>`, limits).meta?.event_entries
    expect(entries('0001/1/1 ~ 0001/1/2')).toEqual(['0001-01-01', '0001-01-02'])
    expect(entries('0999/12 ~ 1000/1')).toEqual(['0999-12', '1000-01'])
    expect(entries('9999/12/30 ~ 9999/12/31')).toEqual(['9999-12-30', '9999-12-31'])
  })

  it('preserves comparison signs, markup and entities as literal description text', () => {
    const desc = '1 < 2，3 > 2，<strong>示例</strong>，&lt;，**强调**'
    const source = `---\ntitle: 档案\ndesc: ${desc}\n---\n<p>正文</p>`
    const { meta, issues } = parse_story_html(source, limits)
    expect(issues).toEqual([])
    expect(meta?.desc).toBe(desc)
  })

  it.each(['link-card', 'story-card'])('blocks normalized self references in %s and still warns about other missing archives', (tag) => {
    const source = `---\ntitle: Café\n---\n<p><${tag} src="content://CAFE%CC%81#top">当前档案</${tag}> <${tag} src="content://Missing" /></p>`
    const result = parse_story_html(source, { ... limits, existing_titles: [] })
    expect(result.meta).toBeNull()
    expect(result.issues.map(({ from, to, code, severity, message }) => [source.slice(from, to), code, severity, message])).toEqual([
      ['content://CAFE%CC%81#top', 'E52', 'error', '不允许自我引用'],
      ['content://Missing', 'W11', 'warning', '档案『Missing』不可引用'],
    ])
  })

  it('warns on missing or incompatible card targets and covers without blocking publication', () => {
    const source = [
      '---', 'title: 档案', 'cover: att://手册.pdf', '---',
      '<p><image-card src="att://相册/" /> <image-card src="att://子册/" /> <image-card src="att://手册.pdf" /></p>',
      '<p><link-card src="att://相册">打开目录</link-card> <file-card src="att://相册" /> <link-card src="att://子册/" /></p>',
      '<p><image-card src="ATT://相册/E%CC%81.PNG#top" /> <link-card src="att://手册.pdf">翻阅</link-card></p>',
      '<p><image-card src="att://缺失.png" /> <story-card src="content://其他档案" /></p>',
      '<!-- <image-card src="att://注释.png" /> -->',
    ].join('\n')
    const result = parse_story_html(source, {
      ... limits,
      existing_titles: [],
      attachment_targets: [
        { path: '相册/é.png', kind: 'image' },
        { path: '子册/空目录', kind: 'folder' },
        { path: '手册.pdf', kind: 'file' },
      ],
    })
    expect(result.meta).not.toBeNull()
    expect(result.issues.map(({ code, severity, line, from, to }) => [code, severity, line, source.slice(from, to)])).toEqual([
      ['W43', 'warning', 3, 'att://手册.pdf'],
      ['W43', 'warning', 5, 'att://相册/'],
      ['W43', 'warning', 5, 'att://子册/'],
      ['W43', 'warning', 5, 'att://手册.pdf'],
      ['W44', 'warning', 6, 'att://相册'],
      ['W12', 'warning', 8, 'att://缺失.png'],
      ['W11', 'warning', 8, 'content://其他档案'],
    ])
  })

  it('checks attachment type only when the catalog includes the type', () => {
    const source = '---\ntitle: 档案\n---\n<p><image-card src="att://手册.pdf" /></p>'
    expect(parse_story_html(source, limits).issues).toEqual([])
    expect(parse_story_html(source, { ... limits, attachment_paths: ['手册.pdf'] }).issues).toEqual([])
    expect(parse_story_html(source, { ... limits, attachment_targets: [] }).issues).toMatchObject([{ code: 'W12', severity: 'warning' }])
  })

  it.each(['>-', '|-2'])('points block cover warnings to the actual URL for %s', (style) => {
    const source = ['---', 'title: 档案', `cover: ${style} # 封面说明`, '  att://手册.pdf', '', '---', '<p>正文</p>'].join('\r\n')
    const cases = [[[], 'W12'], [[{ path: '手册.pdf', kind: 'file' }], 'W43']] as const
    for (const [attachment_targets, code] of cases) {
      const { issues } = parse_story_html(source, { ... limits, attachment_targets })
      expect(issues.map(issue => [issue.code, issue.line, source.slice(issue.from, issue.to)])).toEqual([[code, 4, 'att://手册.pdf']])

      const suppressed = source.replace('# 封面说明', `# suppress: ${code}`)
      const parsed = parseArchiveForEditor(suppressed)
      const [issue] = parse_story_html(suppressed, { ... limits, attachment_targets }, parsed).issues
      expect(issue).toMatchObject({ code, line: 4 })
      expect(isArchiveWarningSuppressed(parsed.suppressions, issue!)).toBe(true)
    }
  })

  it('accepts HTTPS URLs, card protocols and same-page links with decoded fragments', () => {
    const source = `---
title: 档案
cover: https://example.test/cover.png
---
<h2 id="章节">章节</h2>
<p><a href="https&#58;//example.test/#外部章节">外链</a> <a href="&#35;章节">页内链接</a> <link-card src="#章节">页内卡片</link-card></p>
<p><file-card src="att://说明.txt" /> <link-card src="content://另一篇" /> <iframe-card src="https://player.bilibili.com/player.html" /></p>
<!-- <a href="/comment">注释</a> -->
<pre><code>&lt;img src="/sample.png"&gt;</code></pre>`
    expect(parse_story_html(source, limits).issues).toEqual([])
  })

  it.each(['example.test', '/other', '?page=2', 'https:example.test', 'https:///example.test', 'http://example.test', 'mailto:editor@example.test', 'tel:+12345678'])('rejects %s in an anchor and a link card', (url) => {
    const source = `---\ntitle: 档案\n---\n\n<p><a href="${url}">链接</a> <link-card src="${url}">卡片</link-card></p>\n`
    for (const parsed of [undefined, parseArchiveForEditor(source)]) {
      const result = parse_story_html(source, limits, parsed)
      expect(result.meta).toBeNull()
      expect(result.issues.map(({ code, from, to, message }) => [code, source.slice(from, to), message])).toEqual([
        ['E44', url, '<a> 的 href 仅支持 https://、页内锚点（#…）'],
        ['E44', url, '<link-card> 的 src 仅支持 https://、att://、content://、页内锚点（#…）'],
      ])
    }
  })

  it('checks the cover, media and video sources without relying on a valid title', () => {
    const source = `---
cover: old-cover.jpg
---
<video poster="/still.png" src="//example.test/video.mp4"></video>
<p><img src="http://example.test/a.png"> <iframe-card src="http://player.bilibili.com/player.html" /> <iframe-card src="" /></p>`
    const result = parse_story_html(source, limits)
    const urls = result.issues.filter(issue => issue.source === 'reference')
    expect(urls.map(({ from, to, severity }) => [source.slice(from, to), severity])).toEqual([
      ['old-cover.jpg', 'error'],
      ['/still.png', 'error'],
      ['//example.test/video.mp4', 'error'],
      ['http://example.test/a.png', 'error'],
      ['http://player.bilibili.com/player.html', 'error'],
      ['', 'error'],
    ])
  })

  it('limits bare fragments to navigation and preserves fragments on HTTPS and archive references', () => {
    const source = [
      '---', 'title: 导航', 'cover: "#章节"', '---',
      '<img src="#章节"><image-card src="#章节" />',
      '<video src="https://example.test/video.mp4#t=3" poster="#章节"></video>',
      '<link-card src="content://目标#章节" />',
      '<p><a id="书签"></a> <a href="#章节">原生</a> <link-card src="#章节">卡片</link-card></p>',
    ].join('\n')
    const result = parse_story_html(source, limits)
    const errors = result.issues.filter(issue => issue.severity === 'error')
    expect(errors.map(({ line, code }) => [line, code])).toEqual([[3, 'E44'], [5, 'E44'], [5, 'E44'], [6, 'E44']])
    expect(story_html_references(source).map(ref => ref.destination)).toEqual(['content://目标#章节'])
  })

  it('reports a misplaced media source in both the editor and publication checks', () => {
    const sourceTag = '<source src="https://example.test/clip.ogg" type="audio/ogg">'
    for (const body of [sourceTag, `<audio><good>${sourceTag}</good></audio>`, `<video><div>${sourceTag}</div></video>`]) {
      const source = `---\ntitle: 档案\n---\n${body}`
      const editor = parseArchiveForEditor(source)
      for (const result of [parse_story_html(source, limits, editor), parse_story_html(source, limits)]) {
        expect(result.meta).toBeNull()
        const errors = result.issues.filter(issue => issue.severity === 'error')
        expect(errors).toMatchObject([{ code: 'E35', source: 'schema', message: expect.stringContaining('<audio> 或 <video>') }])
        expect(source.slice(errors[0]!.from, errors[0]!.to)).toBe(sourceTag)
      }
    }
  })

  it('warns about malformed targets and blocks protocols used on the wrong card', () => {
    const source = `---\ntitle: 档案\n---\n<p><file-card src="att://相册 /合影.png" /> <link-card src="iframe://player.bilibili.com/player.html" /></p>`
    const result = parse_story_html(source, limits)
    expect(result.meta).toBeNull()
    expect(result.issues.map(({ severity, message }) => [severity, message])).toEqual([
      ['warning', '属性 src 需要有效的附件链接'],
      ['error', '属性 src 需要有效的链接'],
    ])
  })

  it('names the aggregate labels, description and cover in the size errors', () => {
    const source = `---\ntitle: 档案\nlabels:\n  - 甲\n  - 乙\ndesc: 说明\ncover: https://example.test/cover.png\n---\n<p>正文</p>`
    const { issues } = parse_story_html(source, { ... limits, label_max_bytes: 6, desc_max_bytes: 5, cover_max_bytes: 10 })
    expect(issues.map(issue => issue.message)).toEqual(['标签总长度超过 6 字节', '说明太长了，最多 5 字节', '封面太长了，最多 10 字节'])
  })

  it('patches only parsed YAML and HTML references, preserving code, comments and quoted attributes', () => {
    const source = `---
title: 档案
cover: 'att://O''Neil.png' # 注释
---
<!-- <file-card src="att://O'Neil.png" /> -->
<pre><code>&lt;file-card src="att://O'Neil.png" /&gt;</code></pre>
<image-card src='att://O&#39;Neil.png?mode=photo#top'>O'Neil.png</image-card>
<a href="att://O'Neil.png" title="原样 [文字]">保留说明</a>`
    const result = map_story_html_refs(source, destination => destination.replace('O\'Neil.png', 'D\'Angelo (选定).png'))
    expect(result.markdown).toBe(`---
title: 档案
cover: 'att://D''Angelo (选定).png' # 注释
---
<!-- <file-card src="att://O'Neil.png" /> -->
<pre><code>&lt;file-card src="att://O'Neil.png" /&gt;</code></pre>
<image-card src='att://D&#39;Angelo (选定).png?mode=photo#top'>D'Angelo (选定).png</image-card>
<a href="att://O'Neil.png" title="原样 [文字]">保留说明</a>`)
    expect(result.changes).toHaveLength(3)
    expect(parse_story_html(result.markdown, limits).document?.meta?.cover).toBe('att://D\'Angelo (选定).png')
  })

  it('includes folder descendants and redactable attachment twins in reference badges', () => {
    const source = '<file-card src="att://相册" /> <image-card src="att://secret.png.good">图片</image-card>'
    const attachments = [{ file_name: '相册/照片.png', is_image: true }, { file_name: 'secret.png.good', is_image: true, has_redacted: true }, { file_name: 'secret.png', is_image: true }, { file_name: 'unused.png', is_image: true }]
    expect([... referenced_story_html_attachment_keys(source, attachments, ['相册'])].sort()).toEqual(['secret.png', 'secret.png.good', '相册', '相册/照片.png'])
  })

  it('rewrites a story card’s destination without changing its authored caption', () => {
    const source = '<story-card src="content://旧标题#章节">旧标题</story-card>'
    const result = map_story_html_refs(source, destination => destination.replace('旧标题', '新标题'))
    expect(result.markdown).toBe('<story-card src="content://新标题#章节">旧标题</story-card>')
    expect(result.changes).toHaveLength(1)
  })

  it.each(['>-', '|-2'])('preserves the block cover style, header comment and blank lines when rewriting %s', (style) => {
    const source = ['---', 'title: 档案', `cover: ${style} # 封面说明`, '  att://旧.png', '', '# 下一字段的说明', 'desc: 原说明', '---', '<p>正文</p>'].join('\r\n')
    const result = map_story_html_refs(source, () => 'att://新 封面.png')
    expect(result.markdown).toBe(source.replace('att://旧.png', 'att://新 封面.png'))
    expect(parse_story_html(result.markdown, limits).meta?.cover).toBe('新 封面.png')
  })

  it('preserves folded cover line breaks when the rewritten path still has their spaces', () => {
    const source = ['---', 'title: 档案', 'cover: >- # 封面说明', '  att://旧目录/旧', '  封面.png', '', '---', '<p>正文</p>'].join('\r\n')
    const result = map_story_html_refs(source, () => 'att://新目录/新 封面.png')
    expect(result.markdown).toBe(source.replace('att://旧目录/旧', 'att://新目录/新'))
    expect(parse_story_html(result.markdown, limits).meta?.cover).toBe('新目录/新 封面.png')

    const spaced = 'att://新目录/新  封面.png#锚点'
    const preserved = map_story_html_refs(source, () => spaced)
    expect(preserved.markdown).toBe(source.replace('att://旧目录/旧\r\n  封面.png', 'att://新目录/新 \r\n  封面.png#锚点'))
    expect(story_html_references(preserved.markdown)[0]?.destination).toBe(spaced)

    const compact = map_story_html_refs(source, () => 'att://新.png')
    expect(compact.markdown).toBe(source.replace('att://旧目录/旧\r\n  封面.png', 'att://新.png'))
    expect(parse_story_html(compact.markdown, limits).meta?.cover).toBe('新.png')
  })

  it('counts nested cards and the cover as references and diagnoses project protocols on native elements', () => {
    const source = [
      '---', 'title: 档案', 'cover: att://cover.png', '---',
      '<p><a href="content://档案"><link-card src="content://另一篇" /></a></p>',
      '<img src="att://raw.png">',
      '<video src="att://clip.mp4" poster="att://raw.png"><source src="att://音轨.ogg"></video>',
      '<iframe src="iframe://player.bilibili.com/player.html"></iframe>',
    ].join('\n')
    const { meta, issues } = parse_story_html(source, { ... limits, attachment_paths: ['cover.png'], existing_titles: [{ id: 2, title: '另一篇' }] })
    expect(meta).toBeNull()
    expect(issues.filter(issue => issue.source === 'reference').map(issue => [issue.code, source.slice(issue.from, issue.to)])).toEqual([
      ['E44', 'content://档案'], ['E44', 'att://raw.png'], ['E44', 'att://clip.mp4'], ['E44', 'att://raw.png'], ['E44', 'att://音轨.ogg'], ['E43', 'iframe://player.bilibili.com/player.html'],
    ])
    expect(story_html_references(source).map(ref => ref.destination)).toEqual(['att://cover.png', 'content://另一篇'])
  })
})
