import { expect, it } from 'vitest'
import { private_markup_candidate, scan_private_markup } from './content-private-lexer'

it.each([
  '`</good>`',
  '``text ` </good>``',
  '<span title="</good>">text</span>',
  '<!-- </good> -->',
  '[label](/url "title </good>")',
  '\\</good>',
])('keeps literal markers inside an active element opaque: %s', (literal) => {
  const source = `<good>before ${literal} after</good>`
  const result = scan_private_markup(source)
  expect(result.tags.filter(tag => tag.name === 'good').map(tag => tag.from)).toEqual([0, source.lastIndexOf('</good>')])
})

it.each([
  '<good>\n```text\n</good>\n```\ntext\n</good>',
  '> <good>\n> ```text\n> </good>\n> ```\n> text\n> </good>',
  '123. <good>\n     ```text\n     </good>\n     ```\n     text\n     </good>',
  '<good>\n\n    </good>\n\ntext\n</good>',
  '<carousel>\n\n    </good>\n\n<good>text</good>\n</carousel>',
])('respects real Markdown block code without swallowing active marks: %s', (source) => {
  const tag_offsets = scan_private_markup(source).tags.filter(tag => tag.name === 'good').map(tag => tag.from)
  expect(tag_offsets).toEqual([source.indexOf('<good>'), source.lastIndexOf('</good>')])
})

it('keeps separate real paragraphs from sharing a code span or inline comment', () => {
  const source = '`unfinished\n\n<good>one</good>\n\n` and <!-- unfinished\n\n<good>two</good>\n\n-->'
  expect(scan_private_markup(source).tags.filter(tag => tag.name === 'good').map(tag => source.slice(tag.to, tag.to + 3)))
    .toEqual(['one', '\n\n`', 'two', '\n\n-'])
})

it('reads unescaped HTML tags in preformatted and table markup while skipping true raw-text bodies', () => {
  const source = '<script>const example = "<good>example</good>"</script>\n<pre>`<good>one</good>`</pre>\n<table><tr><td><good>two</good></td></tr></table>'
  const tags = scan_private_markup(source).tags.filter(tag => tag.name === 'good')
  expect(tags.filter(tag => ! tag.closing).map(tag => source.slice(tag.to, tag.to + 3))).toEqual(['one', 'two'])
  expect(tags).toHaveLength(4)
})

it('keeps exact caption offsets after a duplicate literal code example', () => {
  const image = '![😀 before <good>label</good> after](/image "title <good>")'
  const source = ['`', image, '` and ', image].join('')
  const result = scan_private_markup(source)
  expect(result.tags.map(tag => tag.from)).toEqual([source.lastIndexOf('<good>', source.lastIndexOf('</good>')), source.lastIndexOf('</good>')])
  expect(result.link_label_ranges.map(range => source.slice(range.from, range.to))).toEqual(['😀 before <good>label</good> after'])
})

it('does not promote a reference definition from an HTML comment', () => {
  const source = '<!--\n\n[<good>]: /valid\n\n-->\n\n[label][<good>]\ntext\n</good>'
  const result = scan_private_markup(source)
  expect(result.tags.map(tag => tag.from)).toEqual([source.lastIndexOf('<good>'), source.lastIndexOf('</good>')])
  expect(result.link_label_ranges).toEqual([])
})

it('reports malformed starts and ambiguous wrapper or attribute boundaries', () => {
  const malformed = scan_private_markup('<good="unfinished">text').tags[0]
  expect(malformed).toMatchObject({ name: 'good', malformed: true, closing: false })
  expect(private_markup_candidate.test('<good="unfinished">')).toBe(true)
  expect(private_markup_candidate.test('<good-example>')).toBe(false)
  const ambiguous = scan_private_markup('text <span title="quote\n\n<good>one</good>\n">x</span>')
  expect(ambiguous.tags[0]).toMatchObject({ name: 'span', malformed: true })
  expect(ambiguous.tags.filter(tag => tag.name === 'good')).toHaveLength(2)
  const crossing = scan_private_markup('<div>\n```text\n</div>\n\n<good>one</good>\n```')
  expect(crossing.tags).toContainEqual(expect.objectContaining({ name: 'div', closing: true, malformed: true }))
  expect(crossing.tags.filter(tag => tag.name === 'good')).toHaveLength(2)
  const safe = scan_private_markup('<div>\n\n```text\n</div>\n<good>example</good>\n```\n\n</div>')
  expect(safe.tags.filter(tag => tag.name === 'good')).toEqual([])
})

it('reports parsed list, quote, table cell and caption boundaries without consuming thematic breaks as metadata', () => {
  const source = '---\n\n<good>text</good>\n\n---\n\n> quote\n\n- item\n\n| first | second |\n| --- | --- |\n| one | two |\n[caption]'
  const result = scan_private_markup(source)
  expect(result.tags.map(tag => tag.name)).toEqual(['good', 'good'])
  expect(result.container_ranges.map(range => source.slice(range.from, range.to))).toEqual(['> quote', '- item', ' first ', ' second ', ' one ', ' two ', 'caption'])
})
