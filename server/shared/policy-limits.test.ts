import { expect, it, vi } from 'vitest'
import { new_policy_stml, parse_policy_stml, parse_stored_policy, policy_header_metadata, policy_kinds, policy_publication_reason, policy_source, stored_policy_text } from './policies'

vi.mock('./settings', async (original) => {
  const { settings } = await original<typeof import('./settings')>()
  const copy = structuredClone(settings)
  Object.assign(copy.app.content.kinds.legal, {
    titleMaxLength: 3, summaryMaxLength: 4, sourceMaxLength: 100, changeSummaryMaxLength: 5,
    scope: { audienceMaxLength: 1, fieldsMaxLength: 2, purposeMaxLength: 3, retentionMaxLength: 4 },
  })
  return { settings: copy }
})

function document(fields: string, body = '正文') {
  return `---\n${fields}\n---\n\n<p>${body}</p>\n`
}

it.each([
  ['title: 新建协议', 'LE13'],
  ['title: 文\nsummary: 一二三四五', 'LE04'],
  ['title: 文\ndescription: 一二三四五', 'LE04'],
  ['title: 文\nscope:\n  audience: 两字', 'LE02'],
  ['title: 文\nscope:\n  fields: 一二三', 'LE02'],
  ['title: 文\nscope:\n  purpose: 一二三四', 'LE02'],
  ['title: 文\nscope:\n  retention: 一二三四五', 'LE02'],
])('rejects new metadata while keeping historical evidence readable (%s)', (fields, code) => {
  const source = document(fields)
  expect(policy_header_metadata(source, 'document')).toBeNull()
  expect(() => parse_policy_stml(source, 'document')).toThrow(expect.objectContaining({ code }))
  const { metadata } = parse_stored_policy(source, 'document')
  expect(stored_policy_text.parse({ title: metadata.title, scope: metadata.scope, summary: metadata.summary, source, change_summary: '历史说明超过五字' }).source).toBe(source)
})

it('checks source and trimmed publication notes only against current authoring limits', () => {
  const fields = 'title: 新协议\nsummary: 一二三四'
  const source = document(fields).padEnd(100, ' ')
  expect(policy_source.parse(source)).toBe(source)
  expect(parse_policy_stml(source, 'document').metadata.title).toBe('新协议')
  expect(policy_source.safeParse(`${source} `).success).toBe(false)
  expect(() => parse_policy_stml(`${source} `, 'document')).toThrow(/100/)
  expect(parse_stored_policy(`${source} `, 'document').metadata.title).toBe('新协议')
  expect(policy_publication_reason.parse(' 一二三四五 ')).toBe('一二三四五')
  expect(policy_publication_reason.safeParse('一二三四五六').success).toBe(false)
})

it.each(policy_kinds)('creates a publishable %s template under tightened authoring limits', (kind) => {
  const source = new_policy_stml(kind)
  expect(source.length).toBeLessThanOrEqual(99)
  expect(parse_policy_stml(source, kind, true).metadata.title).toBeTruthy()
})
