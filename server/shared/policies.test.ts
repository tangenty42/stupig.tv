import { expect, it } from 'vitest'
import { new_policy_stml, parse_policy_stml, parse_stored_policy, policy_answer, policy_choice_state, policy_kinds, render_policy } from './policies'

it('prompts for unanswered or renewed choices and respects prior refusals', () => {
  const empty = { answer: null, answered_epoch: null }
  expect(policy_choice_state('document', null, empty).pending).toBe(false)
  expect(policy_choice_state('notice', 1, empty).pending).toBe(true)
  expect(policy_answer.safeParse('deferred').success).toBe(false)
  const acknowledged = { answer: 'acknowledged', answered_epoch: 1 } as const
  expect(policy_choice_state('notice', 1, acknowledged)).toMatchObject({ pending: false, valid: true })
  expect(policy_choice_state('notice', 2, acknowledged)).toMatchObject({ pending: true, valid: false })
  const last = { answer: 'declined', answered_epoch: 1 } as const
  expect(policy_choice_state('agreement', 1, last).pending).toBe(false)
  expect(policy_choice_state('agreement', 2, last).pending).toBe(true)
  expect(policy_choice_state('sharing', 2, last)).toMatchObject({ off: true, pending: false })
  expect(policy_choice_state('sharing', 2, { ... last, answer: 'withdrawn' })).toMatchObject({ off: true, pending: false })
  expect(policy_choice_state('sharing', 2, { ... last, answer: 'accepted' })).toMatchObject({ paused: true, pending: true })
  expect(policy_choice_state('sharing', 2, empty)).toMatchObject({ off: false, paused: false, pending: true })
})

it('reads historical release notes only when repairing older publications', () => {
  const source = new_policy_stml('agreement').replace('scope:', 'changes: [首版]\nscope:')
  expect(parse_stored_policy(source, 'agreement', 1).metadata.title).toBe('新建协议')
  expect(() => parse_stored_policy(source, 'agreement')).toThrow(/changes/)
  expect(() => parse_stored_policy(source.replace('changes:', 'extra:'), 'agreement', 1)).toThrow(/extra/)
})

it.each(policy_kinds)('starts a %s with valid metadata and sample body text', (kind) => {
  const source = new_policy_stml(kind)
  expect(source).not.toMatch(/["']/)
  expect(source.includes('scope:')).toBe(kind !== 'document')
  expect(source.includes('summary:')).toBe(kind !== 'document')
  expect(source.endsWith('\n---\n\n<p>协议正文</p>\n')).toBe(true)
  const { metadata } = parse_policy_stml(source, kind, true)
  if (kind !== 'document')
    expect(metadata.scope).toMatchObject({ purpose: '用途', fields: '涉及的信息', audience: '适用对象', retention: '保留方式' })
  expect(metadata.title).toBe('新建协议')
  expect(source).not.toContain('changes:')
})

it.each([
  ['', '', 'LE01', 3, 'summary'],
  ['摘要', '', 'LE02', 5, 'scope.audience'],
  ['摘要', '访客', 'LE05', 10, '正文'],
] as const)('locates policy errors in the authored field or body (%s, %s)', (summary, audience, code, line, field) => {
  const source = `---
title: 协议
summary: "${summary}"
scope:
  audience: "${audience}"
  fields: 数据
  purpose: 用途
  retention: 一年
---
<p></p>`
  expect(() => parse_policy_stml(source, 'notice')).toThrow(expect.objectContaining({ code, line, reason: expect.stringContaining(field) }))
})

it('renders an STML body without archive metadata', () => {
  const nodes = render_policy('<h2>范围</h2>\n<p>仅供 <strong>本人</strong> 使用。<a href="https://example.org/terms">全文</a></p>')
  expect(JSON.stringify(nodes)).toContain('https://example.org/terms')
  expect(nodes[0]).toMatchObject({ type: 'element', tag: 'h2' })
})
it('accepts numbered editions and explicit latest policy IDs in policy content cards', () => {
  const check = (src: string) => parse_policy_stml(`---\ntitle: 条款\n---\n<content-card src="${src}" />`, 'document')
  expect(() => check('legal-id://7/2')).not.toThrow()
  expect(() => check('legal-id://7/latest')).not.toThrow()
  expect(() => check('legal-id://7/2#scope')).not.toThrow()
  expect(() => check('legal-id://7/latest#scope?details')).not.toThrow()
  for (const src of ['legal-id://7', 'legal-id://7#scope', 'story-id://7', 'att-id://7'])
    expect(() => check(src)).toThrow()
})

it.each(['legal-id://7/latest?x=1#scope', 'legal-id://7/3&#63;x=1', 'legal://terms/latest?', 'att-id://42?download=1'])('explains the unsupported query at %s, without suggesting HTTPS', (address) => {
  const source = `---\ntitle: 条款\n---\n<p><link-card src="${address}">详情</link-card></p>`
  expect(() => parse_policy_stml(source, 'document')).toThrow(expect.objectContaining({
    code: 'E42', from: source.indexOf(address), reason: expect.stringMatching(/查询参数.*# 锚点/u),
  }))
})

it.each([
  ['<p><content-card src="|legal-id://8">aaa</content-card></p>', 'LE06'],
  ['<p><content-card src="|legal-id://8#intro">aaa</content-card></p>', 'LE06'],
  ['<p><content-card src="|legal-id://8/0#intro">aaa</content-card></p>', 'E41'],
  ['<p>legal-id://8<link-card\n  src=\'|legal-id://8\'>条款</link-card></p>', 'LE06'],
  ['<p><a href="|https://127.0.0.1">内部</a></p>', 'LE08'],
  ['<p><link-card src="|https://example.org/%FF">错误编码</link-card></p>', 'E41'],
])('locates %s at the address value', (marked, code) => {
  const input = `---\ntitle: 条款\n---\n\n${marked}`
  const from = input.indexOf('|')
  const source = input.replace('|', '')
  expect(() => parse_policy_stml(source, 'document', false, 'https://example.org')).toThrow(expect.objectContaining({
    code, from, line: input.slice(0, from).split('\n').length, column: from - input.lastIndexOf('\n', from),
  }))
})

it.each(['', '   ', '<good>机密</good>', '<script>alert(1)</script>', '<p onclick="x()">内容</p>', '<a href="javascript:alert(1)">危险</a>', '<iframe src="https://example.org"></iframe>', '<a href="att://test">附件</a>', '<a href="https://127.0.0.1">内部</a>', '<content-card src="story://test" />'])('rejects unsafe or empty policies %s', (source) => {
  expect(() => render_policy(source)).toThrow()
})

it('formats STML syntax errors like story publication and preserves the source position', () => {
  const source = '---\ntitle: 条款\n---\n<p'
  expect(() => parse_policy_stml(source, 'document')).toThrow(expect.objectContaining({
    message: expect.stringMatching(/^E25：/), line: 4, column: 1,
  }))
})

it.each(['a', 'link-card'])('checks fixed attachment routes against the publication origin only for %s', (tag) => {
  const source = (host: string) => `---\ntitle: 条款\n---\n<${tag} ${tag === 'a' ? 'href' : 'src'}="https://${host}/api/links/attachments/12?version=v">说明</${tag}>`
  const publish = (host: string) => parse_policy_stml(source(host), 'document', false, 'https://example.org')
  expect(() => publish('example.org')).toThrow(expect.objectContaining({
    message: expect.stringMatching(/^LE09：.*att-id/), line: 4, from: source('example.org').indexOf('https://'),
  }))
  expect(publish('external.example.org').metadata.title).toBe('条款')
  expect(parse_policy_stml(source('example.org'), 'document').metadata.title).toBe('条款')
})

it.each(['legal://terms', 'legal://terms/latest', 'legal-id://1'])('rejects unversioned policy links and legacy latest links (%s)', (ref) => {
  const source = new_policy_stml('notice').replace('<p>协议正文</p>', `<link-card src="${ref}">用户协议</link-card>`)
  expect(() => parse_policy_stml(source, 'notice')).toThrow(/^LE06：.*版号或 \/latest/u)
})

it('keeps historical story links readable without allowing a new publication', () => {
  const source = '---\ntitle: 说明\n---\n<link-card src="story-id://7">档案</link-card>'
  expect(parse_stored_policy(source, 'document').document.nodes[0]).toMatchObject({ attrs: { src: 'story-id://7' } })
  expect(() => parse_policy_stml(source, 'document')).toThrow(/^E41：协议不能引用档案/u)
})

it('keeps explicit latest links readable after a policy is published', () => {
  const source = '---\ntitle: 说明\n---\n<link-card src="legal-id://7/latest">用户协议</link-card>'
  expect(parse_policy_stml(source, 'document').metadata.title).toBe('说明')
  expect(parse_stored_policy(source, 'document').metadata.title).toBe('说明')
})
