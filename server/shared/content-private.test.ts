import { describe, expect, it } from 'vitest'
import { CONTENT_PRIVATE_BLOCK_PLACEHOLDER, CONTENT_PRIVATE_INLINE_PLACEHOLDER, has_private_content, private_content_boundary_scan, redact_private_content, redact_private_content_with_source_map } from './content-private'

const B = CONTENT_PRIVATE_BLOCK_PLACEHOLDER
const I = CONTENT_PRIVATE_INLINE_PLACEHOLDER

it.each([
  '<good>\nSECRET\n</good>\n\n# Heading',
  'before <good>SECRET\nmore</good> after\n\n# Heading',
  '<good>\nSECRET\n</good> tail\n\n# Heading',
  '<center>\n<good>\nSECRET\n</good>\n</center>\n\n# Heading',
])('preserves public output and maps its anchors to the original source: %s', (markdown) => {
  const result = redact_private_content_with_source_map(markdown)
  expect(result.markdown).toBe(redact_private_content(markdown))
  expect(result.markdown).not.toContain('SECRET')
  const preview_line = result.markdown.split('\n').findIndex(line => line === '# Heading')
  const original_line = markdown.split('\n').findIndex(line => line === '# Heading')
  expect(result.source_lines?.[preview_line]).toBe(original_line)
  expect(result.source_lines?.[result.markdown.split('\n').length]).toBe(markdown.split('\n').length)
})

describe('has_private_content', () => {
  it('is false for plain markdown', () => {
    expect(has_private_content('hello\n\nworld **bold**\n')).toBe(false)
  })

  it('is true for a block private element', () => {
    expect(has_private_content('a\n\n<good>\nx\n</good>\n\nb\n')).toBe(true)
  })

  it('is true for a one-line block private element', () => {
    expect(has_private_content('a\n\n<good>x</good>\n\nb\n')).toBe(true)
  })

  it('is true for an inline private element', () => {
    expect(has_private_content('before <good>x</good> after\n')).toBe(true)
  })

  it('ignores lookalikes inside code spans and fenced blocks', () => {
    expect(has_private_content('`<good>x</good>`\n')).toBe(false)
    expect(has_private_content('```\n<good>x</good>\n```\n')).toBe(false)
  })

  it('treats an unclosed private element as protected', () => {
    expect(has_private_content('a\n\n<good>\nx\n')).toBe(true)
    expect(has_private_content('before <good>x\n')).toBe(true)
  })
})

describe('redact_private_content', () => {
  it('returns markdown without private content unchanged', () => {
    const doc = 'hello\n\nworld **bold**\n'
    expect(redact_private_content(doc)).toBe(doc)
  })

  it('replaces a block element with the block placeholder', () => {
    expect(redact_private_content('a\n\n<good>\nsecret **bold**\n</good>\n\nb\n'))
      .toBe(`a\n\n${B}\n\nb\n`)
  })

  it('replaces a one-line block element', () => {
    expect(redact_private_content('a\n\n<good>secret</good>\n\nb\n'))
      .toBe(`a\n\n${B}\n\nb\n`)
  })

  it('replaces an inline element and keeps the surrounding text', () => {
    expect(redact_private_content('before <good>secret</good> after\n'))
      .toBe(`before ${I} after\n`)
  })

  it('treats a whole-line single-line element as a block', () => {
    expect(redact_private_content('<good>a</good>\n'))
      .toBe(`${B}\n`)
  })

  it('treats a line-start element with trailing content as inline', () => {
    expect(redact_private_content('<good>a</good> mid <good>b</good> end\n'))
      .toBe(`${I} mid ${I} end\n`)
  })

  it('replaces every inline element mid-line', () => {
    expect(redact_private_content('x <good>a</good> mid <good>b</good> end\n'))
      .toBe(`x ${I} mid ${I} end\n`)
  })

  it('replaces nested private elements as one outer range', () => {
    expect(redact_private_content('<good>\nouter\n\n<good>\ninner\n</good>\n\n</good>\n\nafter\n'))
      .toBe(`${B}\n\nafter\n`)
  })

  it('leaves trailing text after the close tag outside the placeholder', () => {
    // Only the element's children are private; text trailing the close tag is
    // ordinary content and survives on the next line.
    expect(redact_private_content('<good>\nx\n</good> tail text\n\nafter\n'))
      .toBe(`${B}\n tail text\n\nafter\n`)
  })

  it('leaves code spans and fenced blocks untouched', () => {
    expect(redact_private_content('`<good>x</good>` and <good>y</good>\n'))
      .toBe(`\`<good>x</good>\` and ${I}\n`)
    expect(redact_private_content('```\n<good>x</good>\n```\n'))
      .toBe('```\n<good>x</good>\n```\n')
  })

  it('covers an unclosed private element through the end of the document', () => {
    const doc = 'a\n\n<good>\nsecret\n'
    expect(redact_private_content(doc)).toBe(`a\n\n${B}`)
    expect(redact_private_content('before <good>secret\n')).toBe(`before ${I}`)
    expect(private_content_boundary_scan(doc).diagnostics).toEqual([
      { from: doc.indexOf('good'), to: doc.indexOf('good') + 4, message: '缺少闭合标签 </good>' },
    ])
  })

  it('replaces private elements inside html wrappers', () => {
    expect(redact_private_content('<center>\n<good>x</good>\n</center>\n'))
      .toBe(`<center>\n${I}\n</center>\n`)
  })

  it('is idempotent', () => {
    const doc = 'a\n\n<good>\nx\n</good>\n\nb <good>y</good> c\n'
    expect(redact_private_content(redact_private_content(doc))).toBe(redact_private_content(doc))
  })

  it('never leaves a private marker or private source behind', () => {
    const doc = 'a\n\n<good>\nsecret x\n</good>\n\nb <good>secret y</good> c\n'
    expect(has_private_content(doc)).toBe(true)
    const redacted = redact_private_content(doc)
    expect(redacted).not.toContain('good')
    expect(redacted).not.toContain('secret')
  })
})

describe('authoritative privacy boundaries', () => {
  it.each([
    '<good>\n`</good>`\nPRIVATE_SENTINEL\n</good>',
    '<good>\n```html\n</good>\n```\nPRIVATE_SENTINEL\n</good>',
    '> <good>\r\n> ```html\r\n> </good>\r\n> ```\r\n> PRIVATE_SENTINEL\r\n> </good>',
    '100. <good>\n     ```html\n     </good>\n     ```\n     PRIVATE_SENTINEL\n     </good>',
    '<good>\n<!-- </good> -->\nPRIVATE_SENTINEL\n</good>',
    '<good>\n<span title="</good>">PRIVATE_SENTINEL</span>\n</good>',
    '<good>\n[示例](/doc "literal </good>") PRIVATE_SENTINEL\n</good>',
    '<center title="有 > 的引号">\n    <good>PRIVATE_SENTINEL</good>\n</center>',
    '<pre><good>PRIVATE_SENTINEL</good></pre>',
    '<table><tr><td><good>PRIVATE_SENTINEL</good></td></tr></table>',
    '| 甲 | 乙 |\n| --- | --- |\n| <good>PRIVATE_SENTINEL</good> | <good>PRIVATE_SENTINEL</good> |',
    '![甲 <good>PRIVATE_SENTINEL</good>](a.png)![甲 <good>PRIVATE_SENTINEL</good>](a.png)',
    '[[内层<good>PRIVATE_SENTINEL</good>](a.txt)](b.txt)',
  ])('redacts all real private text while retaining later public prose: %#', (body) => {
    const source = `${body}\n\nPublic tail`
    const analysis = private_content_boundary_scan(source)
    expect(analysis.diagnostics).toEqual([])
    expect(has_private_content(source)).toBe(true)
    const visible = redact_private_content_with_source_map(source)
    expect(visible.markdown).not.toContain('PRIVATE_SENTINEL')
    expect(visible.markdown).toContain('Public tail')
    const line = visible.markdown.split('\n').indexOf('Public tail')
    expect(visible.source_lines?.[line]).toBe(source.split('\n').indexOf('Public tail'))
  })

  it('keeps a literal image example without missing the same syntax in real captions', () => {
    const caption = '![same <good>sample</good>](x.png)'
    expect(redact_private_content(`\`${caption}\` ${caption} ${caption}`))
      .toBe(`\`${caption}\` ![same ${I}](x.png) ![same ${I}](x.png)`)
  })

  it('does not treat rules around body content as a second public summary', () => {
    const source = '---\ntitle: public\n---\n---\n\n<good>\nPRIVATE_SENTINEL\n\n---\n\nmore private\n</good>\nPublic tail'
    expect(private_content_boundary_scan(source).diagnostics).toEqual([])
    expect(redact_private_content(source)).toBe(`---\ntitle: public\n---\n---\n\n${B}\nPublic tail`)
  })

  it('keeps protection open across a literal close inside indented code', () => {
    const source = '<good>\n\n    </good>\n\nPRIVATE_SENTINEL'
    expect(private_content_boundary_scan(source).diagnostics).toEqual([
      { from: 1, to: 5, message: '缺少闭合标签 </good>' },
    ])
    expect(redact_private_content(source)).toBe(B)
  })

  it.each([
    'PRIVATE_SENTINEL</good>',
    '<good id="unsupported">PRIVATE_SENTINEL</good>',
    '<good/>PRIVATE_SENTINEL',
    '<good="unsupported">PRIVATE_SENTINEL',
    '<div><good>PRIVATE_SENTINEL</div></good>',
    '<good><div title="bad </good> PRIVATE_SENTINEL',
    '[<good>PRIVATE_SENTINEL](/link) tail</good>',
    '| 甲 | 乙 |\n| --- | --- |\n| <good>PRIVATE_SENTINEL | also private</good> |',
    '> <good>PRIVATE_SENTINEL\n\nalso private</good>',
  ])('covers the whole body when a privacy boundary is ambiguous: %#', (body) => {
    const summary = '---\r\ntitle: public\r\n---\r\n'
    const source = summary + body
    expect(private_content_boundary_scan(source).diagnostics.length).toBeGreaterThan(0)
    expect(redact_private_content(source)).toBe(summary + B)
  })

  it.each([
    '<!-- <good>literal</good> -->',
    '<span title="<good>literal</good>">public</span>',
    '\\<good>literal\\</good>',
    '    <good>literal</good>',
    '<textarea><good>literal</good></textarea>',
  ])('preserves literal examples outside a private range: %#', (body) => {
    expect(private_content_boundary_scan(body).diagnostics).toEqual([])
    expect(has_private_content(body)).toBe(false)
    expect(redact_private_content(body)).toBe(body)
  })
})

describe('private elements nested in links and image captions', () => {
  it('has_private_content sees a private element inside an image caption', () => {
    expect(has_private_content('![before <good>secret</good> after](x.png)\n')).toBe(true)
  })

  it('has_private_content sees a private element inside a link label', () => {
    expect(has_private_content('[a <good>secret</good> b](https://example.com)\n')).toBe(true)
  })

  it('redacts a private element inside an image caption', () => {
    const redacted = redact_private_content('![before <good>secret</good> after](x.png)\n')

    expect(redacted).toBe(`![before ${CONTENT_PRIVATE_INLINE_PLACEHOLDER} after](x.png)\n`)
    expect(redacted).not.toContain('secret')
  })

  it('redacts a private element inside a link label', () => {
    const redacted = redact_private_content('[a <good>secret</good> b](https://example.com)\n')

    expect(redacted).toContain(CONTENT_PRIVATE_INLINE_PLACEHOLDER)
    expect(redacted).not.toContain('secret')
  })

  it('redacts active private markup in text that used to be a reference definition', () => {
    const source = '[link][id]\n\n[id]: /url "<good>secret</good>"'
    expect(redact_private_content(source)).toBe(`[link][id]\n\n[id]: /url "${CONTENT_PRIVATE_INLINE_PLACEHOLDER}"`)
  })
})
