import { referenced_attachment_keys } from '@shared/content/references/attachment-usage'
import { parseArchive } from '@stupig/stml'
import { parseArchiveForEditor } from '@stupig/stml/editor-archive'
import { isArchiveWarningSuppressed } from '@stupig/stml/lint-suppressions'
import { applyReferenceChanges, encodeReferenceReplacement, referenceOccurrences } from '@stupig/stml/reference-occurrences'
import { describe, expect, it } from 'vitest'
import { has_private_story_html, parse_story_html, read_story_labels, serialize_story_labels, story_html_references, story_html_template } from './content-story-html'

const limits = { title_max_length: 120, label_max_bytes: 255, desc_max_bytes: 255, cover_max_bytes: 255, source_max_bytes: 4096 }

function replace_references(source: string, ... addresses: string[]) {
  const occurrences = referenceOccurrences(source, parseArchive(source))
  expect(occurrences).toHaveLength(addresses.length)
  return applyReferenceChanges(source, occurrences.map((occurrence, index) => ({
    ... occurrence, insert: encodeReferenceReplacement(source, occurrence, addresses[index]!),
  })))
}

describe('archive source adapter', () => {
  it('keeps a new story undated until a date is provided', () => {
    const template = story_html_template()
    expect(template).not.toMatch(/^time:/m)
    expect(parse_story_html(template, limits).meta).toMatchObject({ event_precision: 'day', event_entries: [] })
    const result = parse_story_html('---\ntitle: 无日期档案\n---\n<p>正文</p>', limits)
    expect(result.issues).toEqual([])
    expect(result.meta).toMatchObject({ title: '无日期档案', event_precision: 'day', event_entries: [] })
  })

  it.each(['', '   ', 'unknown', '2026/2/30', '2026/8 ~ 2026/8/8', '2026/8/9 ~ 2026/8/8'])('rejects an invalid YAML time field (%s)', (time) => {
    const source = `---\ntitle: 时间测试\ntime: ${time}\n---\n<p>正文</p>`
    const result = parse_story_html(source, limits)
    expect(result.meta).toBeNull()
    expect(result.issues).toContainEqual(expect.objectContaining({ severity: 'error', source: 'front-matter' }))
  })

  it.each([
    ['2026/8/8', 'day', ['2026-08-08']],
    ['2026/8', 'month', ['2026-08']],
    ['2026/8/8 ~ 2026/8/10', 'day', ['2026-08-08', '2026-08-09', '2026-08-10']],
    ['2026/8 ~ 2026/9', 'month', ['2026-08', '2026-09']],
  ] as const)('keeps the original date precision when expanding %s', (time, event_precision, event_entries) => {
    const result = parse_story_html(`---\ntitle: 日期\ntime: ${time}\n---\n<p>正文</p>`, limits)
    expect(result.issues).toEqual([])
    expect(result.meta).toMatchObject({ event_precision, event_entries })
  })

  it('detects inline and nested private content and treats unclosed private regions as protected', () => {
    const header = '---\ntitle: 测试\n---\n'
    expect(has_private_story_html(`${header}<p><code>&lt;good&gt;</code></p><!-- <good>注释</good> -->`)).toBe(false)
    expect(has_private_story_html(`${header}<p>公开<good>机密</good></p>`)).toBe(true)
    expect(has_private_story_html(`${header}<carousel><good><p>机密</p></good></carousel>`)).toBe(true)
    expect(has_private_story_html(`${header}<good><p>未闭合</p>`)).toBe(true)
  })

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
    expect(meta).toMatchObject({ labels: ['#置顶', '#人上人', '比赛 记录'], event_precision: 'month', event_entries: ['2026-02', '2026-03'], cover: '相册/封面 (选定).png' })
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
    const source = `---\ntitle: 档案\ndescription: ${desc}\n---\n<p>正文</p>`
    const { meta, issues } = parse_story_html(source, limits)
    expect(issues).toEqual([])
    expect(meta?.description).toBe(desc)
  })

  it.each(['link-card', 'content-card'])('blocks normalized self references in %s and still warns about other missing archives', (tag) => {
    const source = `---\ntitle: Café\n---\n<p><${tag} src="story://CAFE%CC%81#top">当前档案</${tag}> <${tag} src="story://Missing" /></p>`
    const result = parse_story_html(source, { ... limits, existing_titles: [] })
    expect(result.meta).toBeNull()
    expect(result.issues.map(({ from, to, code, severity, message }) => [source.slice(from, to), code, severity, message])).toEqual([
      ['story://CAFE%CC%81#top', 'SE16', 'error', '不允许自我引用'],
      ['story://Missing', 'W11', 'warning', '引用目标『Missing』不可用'],
    ])
  })

  it('warns on missing or incompatible card targets and covers without blocking publication', () => {
    const source = [
      '---', 'title: 档案', 'cover: att://手册.pdf', '---',
      '<p><image-card src="att://相册/" /> <image-card src="att://子册/" /> <image-card src="att://手册.pdf" /></p>',
      '<p><link-card src="att://相册">打开目录</link-card> <file-card src="att://相册" /> <link-card src="att://子册/" /></p>',
      '<p><image-card src="ATT://相册/E%CC%81.PNG#top" /> <link-card src="att://手册.pdf">翻阅</link-card></p>',
      '<p><image-card src="att://缺失.png" /> <content-card src="story://其他档案" /></p>',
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
      ['W11', 'warning', 8, 'story://其他档案'],
    ])
  })

  it('distinguishes an unloaded catalog, a missing attachment and a non-image attachment', () => {
    const source = '---\ntitle: 档案\n---\n<p><image-card src="att://手册.pdf" /></p>'
    expect(parse_story_html(source, limits).issues).toEqual([])
    expect(parse_story_html(source, { ... limits, attachment_targets: [{ path: '手册.pdf', kind: 'file' }] }).issues).toMatchObject([{ code: 'W43', severity: 'warning' }])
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
<p><file-card src="att://说明.txt" /> <link-card src="story://另一篇" /> <iframe-card src="https://player.bilibili.com/player.html" /></p>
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
        ['E44', url, '<link-card> 的 src 仅支持 https://、att://、story://、页内锚点（#…）'],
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
      '<link-card src="story://目标#章节" />',
      '<p><a id="书签"></a> <a href="#章节">原生</a> <link-card src="#章节">卡片</link-card></p>',
    ].join('\n')
    const result = parse_story_html(source, limits)
    const errors = result.issues.filter(issue => issue.severity === 'error')
    expect(errors.map(({ line, code }) => [line, code])).toEqual([[3, 'E44'], [5, 'E44'], [5, 'E44'], [6, 'E44']])
    expect(errors.map(issue => source.slice(issue.from, issue.to))).toEqual(['#章节', '#章节', '#章节', '#章节'])
    expect(story_html_references(source, parseArchive(source)).map(occurrence => occurrence.destination)).toEqual(['story://目标#章节'])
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
    const source = `---\ntitle: 档案\nlabels:\n  - 甲\n  - 乙\ndescription: 说明\ncover: https://example.test/cover.png\n---\n<p>正文</p>`
    const { issues } = parse_story_html(source, { ... limits, label_max_bytes: 6, desc_max_bytes: 5, cover_max_bytes: 10 })
    expect(issues.map(issue => issue.message)).toEqual(['标签总长度超过 6 字节', '说明太长了，最多 5 字节', '封面太长了，最多 10 字节'])
    expect(issues[0]).toMatchObject({ code: 'SE11', line: 5, from: source.indexOf('乙'), to: source.indexOf('乙') + 1 })
  })

  it('points to the first conflicting rating, skipping ordinary labels and repeated ratings', () => {
    const source = ['---', 'title: 档案', 'labels:', '  - /置顶', '  - /人上人', '  - /人上人', '  - 甲', '  - /NPC', '  - /顶级', '---', '<p>正文</p>'].join('\r\n')
    const { issues } = parse_story_html(source, limits)
    expect(issues.filter(issue => issue.code === 'SE12')).toMatchObject([
      { line: 8, from: source.indexOf('/NPC'), to: source.indexOf('/NPC') + 4 },
    ])
  })

  it('locates cover size and attachment issues inside YAML quotes', () => {
    const source = `---\ntitle: 档案\ncover: 'att://手册.pdf' # 注释\n---\n<p>正文</p>`
    const { issues } = parse_story_html(source, { ... limits, cover_max_bytes: 2, attachment_targets: [{ path: '手册.pdf', kind: 'file' }] })
    expect(issues.map(({ code, from, to }) => [code, source.slice(from, to)])).toEqual([
      ['SE14', 'att://手册.pdf'], ['W43', 'att://手册.pdf'],
    ])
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
    const result = replace_references(source, 'att-id://12', 'att-id://12?mode=photo&size=full#top')
    expect(result).toBe(`---
title: 档案
cover: 'att-id://12' # 注释
---
<!-- <file-card src="att://O'Neil.png" /> -->
<pre><code>&lt;file-card src="att://O'Neil.png" /&gt;</code></pre>
<image-card src='att-id://12?mode=photo&amp;size=full#top'>O'Neil.png</image-card>
<a href="att://O'Neil.png" title="原样 [文字]">保留说明</a>`)
    expect(parse_story_html(result, limits).document?.meta?.cover).toBe('att-id://12')
  })

  it('includes folder descendants and redactable attachment twins in reference badges', () => {
    const source = '<file-card src="att://相册" /> <image-card src="att://secret.png.good">图片</image-card>'
    const attachments = [{ file_name: '相册/照片.png', is_image: true }, { file_name: 'secret.png.good', is_image: true, has_redacted: true }, { file_name: 'secret.png', is_image: true }, { file_name: 'unused.png', is_image: true }]
    expect([... referenced_attachment_keys(referenceOccurrences(source, parseArchive(source)), attachments, ['相册'])].sort()).toEqual(['secret.png', 'secret.png.good', '相册', '相册/照片.png'])
  })

  it('rewrites a story card’s destination without changing its authored caption', () => {
    const source = '<content-card src="story://旧标题#章节">旧标题</content-card>'
    const result = replace_references(source, 'story-id://6#章节')
    expect(result).toBe('<content-card src="story-id://6#章节">旧标题</content-card>')
  })

  it.each(['>-', '|-2'])('preserves the block cover style, header comment and blank lines when rewriting %s', (style) => {
    const source = ['---', 'title: 档案', `cover: ${style} # 封面说明`, '  att://旧.png', '', '# 下一字段的说明', 'description: 原说明', '---', '<p>正文</p>'].join('\r\n')
    const result = replace_references(source, 'att-id://12')
    expect(result).toBe(source.replace('att://旧.png', 'att-id://12'))
    expect(parse_story_html(result, limits).meta?.cover).toBe('att-id://12')
  })

  it('replaces every line of a folded cover while preserving adjacent blank lines', () => {
    const source = ['---', 'title: 档案', 'cover: >- # 封面说明', '  att://旧目录/旧', '  封面.png', '', '---', '<p>正文</p>'].join('\r\n')
    const result = replace_references(source, 'att-id://12')
    expect(result).toBe(source.replace('att://旧目录/旧\r\n  封面.png', 'att-id://12'))
    expect(parse_story_html(result, limits).meta?.cover).toBe('att-id://12')
  })

  it('counts nested cards and the cover as references and diagnoses project protocols on native elements', () => {
    const source = [
      '---', 'title: 档案', 'cover: att://cover.png', '---',
      '<p><a href="story://档案"><link-card src="story://另一篇" /></a></p>',
      '<img src="att://raw.png">',
      '<video src="att://clip.mp4" poster="att://raw.png"><source src="att://音轨.ogg"></video>',
      '<iframe src="iframe://player.bilibili.com/player.html"></iframe>',
    ].join('\n')
    const { meta, issues } = parse_story_html(source, { ... limits, attachment_targets: [{ path: 'cover.png', kind: 'image' }], existing_titles: [{ id: 2, title: '另一篇' }] })
    expect(meta).toBeNull()
    expect(issues.filter(issue => issue.source === 'reference').map(issue => [issue.code, source.slice(issue.from, issue.to)])).toEqual([
      ['E44', 'story://档案'], ['E44', 'att://raw.png'], ['E44', 'att://clip.mp4'], ['E44', 'att://raw.png'], ['E44', 'att://音轨.ogg'], ['SE17', 'iframe://player.bilibili.com/player.html'],
    ])
    expect(story_html_references(source, parseArchive(source)).map(occurrence => occurrence.destination)).toEqual(['att://cover.png', 'story://另一篇'])
  })
})

describe('attachment usage in STML', () => {
  const files = [
    { reference_id: '1', file_name: 'docs/cover.png', is_image: true },
    { reference_id: '2', file_name: 'docs/sub/report.txt', is_image: false },
    { reference_id: '3', file_name: 'docs-old/cover.png', is_image: true },
    { reference_id: '4', file_name: 'unrelated.png', is_image: true },
  ]
  const folders = new Map([['5', 'docs'], ['6', 'docs/empty']])

  function used(body: string, cover?: string | null) {
    const source = `---\ntitle: 档案\ncover: att-id://1\n---\n${body}`
    return [... referenced_attachment_keys(referenceOccurrences(source, parseArchive(source)), files, [... folders.values()], cover, folders)].sort()
  }

  it('marks a folder card recursively while ignoring neighboring paths, code and comments', () => {
    const body = '<file-card src="att-id://5" /><p><code>att-id://4</code></p><!-- <image-card src="att-id://3" /> -->'
    expect(used(body)).toEqual(['docs', 'docs/cover.png', 'docs/empty', 'docs/sub', 'docs/sub/report.txt'])
    expect(used('<link-card src="att-id://5">目录</link-card>', null)).toEqual(['docs'])
  })

  it('uses the draft cover until a publication supplies its own cover and marks only direct file ancestors', () => {
    expect(used('')).toEqual(['docs', 'docs/cover.png'])
    const body = '<link-card src="att-id://2?download=1">报告</link-card>'
    const expected = ['docs', 'docs-old', 'docs-old/cover.png', 'docs/sub', 'docs/sub/report.txt']
    expect(used(body, 'att-id://3')).toEqual(expected)
    expect(used(body, 'docs-old/cover.png')).toEqual(expected)
    expect(used(body, null)).toEqual(['docs', 'docs/sub', 'docs/sub/report.txt'])
    expect(used('<image-card src="att-id://1" />', null)).toEqual(['docs', 'docs/cover.png'])
  })

  it('marks a paired redaction only when the full file is referenced and the public file exists', () => {
    const redaction = { reference_id: '7', file_name: 'docs.good/É.png', is_image: true }
    const full = { reference_id: '8', file_name: 'docs.good/e\u0301.png.GOOD', is_image: true, has_redacted: true }
    const keys = (id: string, attachments: (typeof redaction & { has_redacted?: boolean })[] = [redaction, full]) => {
      const source = `<image-card src="att-id://${id}" />`
      return [... referenced_attachment_keys(referenceOccurrences(source, parseArchive(source)), attachments, [])].sort()
    }
    expect(keys('8')).toEqual(['docs.good', 'docs.good/é.png', 'docs.good/é.png.good'])
    expect(keys('7')).toEqual(['docs.good', 'docs.good/é.png'])
    expect(keys('8', [full])).toEqual(['docs.good', 'docs.good/é.png.good'])
    expect(keys('8', [redaction, { ... full, has_redacted: false }])).toEqual(['docs.good', 'docs.good/é.png.good'])
  })
})
