import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- The standalone package runs these tests with Node.
import { test } from 'node:test'
import { parseArchive, publicArchive } from './core.ts'
import { parseArchiveForEditor } from './editor-archive.ts'
import { formatDisplayReference, formatIdReference, parseDisplayReference, parseIdReference } from './id-references.ts'
import { applyReferenceChanges, encodeReferenceReplacement, referenceOccurrences } from './reference-occurrences.ts'

test('keeps unsigned IDs exact and round-trips fragments and original queries for editing', () => {
  for (const source of ['story-id://18446744073709551615?view=all#章节', 'att-id://10?role=auto#图', 'legal-id://77', 'legal-id://77/4294967295#范围', 'legal-id://2/1?q=1', 'legal-id://2/latest#标题']) {
    const reference = parseIdReference(source)
    assert(reference)
    assert.equal(formatIdReference(reference), source)
  }
  for (const invalid of ['att_id://1', 'ATT-ID://1', 'att-id://01', 'story-id://0', 'story-id://%31', 'story-id://18446744073709551616', 'story-id://1/2', 'story-id://1@2', 'story-id://1:2', 'legal-id://2/0', 'legal-id://2/4294967296', 'legal-id://2/1#含 空格', 'att-id://1#含 空格'])
    assert.equal(parseIdReference(invalid), null, invalid)
})

test('uses the exact policy key in editable paths and rejects titles as keys', () => {
  const value = { scheme: 'legal', name: 'terms_2', version: 3, suffix: '' } as const
  assert.equal(formatDisplayReference(value), 'legal://terms_2/3')
  assert.deepEqual(parseDisplayReference(formatDisplayReference(value)), value)
  assert.deepEqual(parseDisplayReference('legal://terms_2/3#top'), { ... value, suffix: '#top' })
  for (const key of ['用户协议/3', 'Terms/1', 'terms/03', 'terms/4294967296', 'terms%2F1', 'terms/1#含 空格'])
    assert.equal(parseDisplayReference(`legal://${key}`), null)
})

test('converts only authored destination ranges and keeps private reference data out of the public AST', () => {
  const source = '---\ntitle: 标题\ncover: "att://封面.png"\n---\n\n<p>att://示例.png</p>\n<!-- <file-card src="att://注释.txt" /> -->\n\n<file-card src="att://资料" />\n\n<good><p><link-card src="story://旧名?x=1&amp;y=2#目标">作者写的标题</link-card></p></good>\n'
  const occurrences = referenceOccurrences(source, parseArchive(source))
  assert.deepEqual(occurrences.map(({ context, confidential }) => [context, confidential]), [['cover', false], ['directory', false], ['link', true]])
  const changes = occurrences.map((occurrence, index) => ({ ... occurrence, insert: encodeReferenceReplacement(source, occurrence,
    ['att-id://1', 'att-id://2', 'story-id://3?x=1&y=2#目标'][index]!) }))
  const converted = applyReferenceChanges(source, changes)
  const doc = parseArchive(converted, { historicalReferences: true })
  assert.equal(doc.meta?.cover, 'att-id://1')
  assert.equal(converted, source.replace('att://封面.png', 'att-id://1').replace('att://资料', 'att-id://2').replace('story://旧名', 'story-id://3'))
  assert.ok(publicArchive(doc))
  assert(! JSON.stringify(publicArchive(doc)).includes('story-id://3'))
  assert.deepEqual(referenceOccurrences(converted, doc).map(item => item.destination), ['att-id://1', 'att-id://2', 'story-id://3?x=1&y=2#目标'])
})

test('keeps invalid card targets visible to the editor save guard', () => {
  const source = '---\ntitle: 标题\n---\n<file-card src="" />\n\n<content-card src="s" />\n\n<image-card src="att_id://10" />\n\n<p><a href="https://example.com">网页</a></p>'
  const doc = parseArchive(source)
  assert.deepEqual(referenceOccurrences(source, doc, true).map(item => item.destination), ['', 's', 'att_id://10'])
})

test('round-trips unversioned story IDs without treating a suffix as a version selector', () => {
  for (const suffix of ['', '#章节', '?view=all#章节']) {
    const address = `story-id://123${suffix}`
    assert.equal(parseIdReference(`story-id://123/latest${suffix}`), null)
    assert.equal(parseDisplayReference(`story://档案/latest${suffix}`), null)
    assert.equal(formatIdReference({ scheme: 'story', id: '123', suffix }), address)
    const ref = parseIdReference(address)
    assert.ok(ref)
    assert.equal(ref.version, undefined)
    assert.equal(ref.suffix, suffix)
    assert.equal(formatIdReference(ref), address)
    const path = formatDisplayReference({ ... ref, name: '档案' })
    assert.equal(path, `story://档案${suffix}`)
    assert.deepEqual(parseDisplayReference(path), { scheme: 'story', name: '档案', suffix })
  }
  for (const invalid of ['legal-id://1/latest/1', 'att-id://1/latest', 'story-id://1/', 'story-id://1/LATEST', 'story-id://1/latest/2', 'story-id://1/2/latest', 'story-id://1/latest#含 空格'])
    assert.equal(parseIdReference(invalid), null)
})

test('points to the unsupported versioned story address', () => {
  for (const tag of ['link-card', 'content-card']) {
    const address = 'story-id://123/latest#intro'
    const source = `---\ntitle: 文档\n---\n<${tag} src="${address}">图注</${tag}>`
    const issue = parseArchiveForEditor(source, { kind: 'story' }).diagnostics.find(item => item.code === 'W07')
    assert.ok(issue)
    assert.equal(source.slice(issue.from, issue.to), address)
    assert.match(issue.message, /story-id:\/\/编号，/u)
  }
})

test('accepts latest in display names and warns only for pinned legal links', () => {
  const latest = parseIdReference('legal-id://6/latest')
  assert.ok(latest)
  assert.equal(latest.version, undefined)
  assert.equal(formatIdReference(latest), 'legal-id://6/latest')
  assert.equal(formatDisplayReference({ ... latest, name: 'privacy' }), 'legal://privacy/latest')
  assert.deepEqual(parseDisplayReference('legal://privacy/latest'), { scheme: 'legal', name: 'privacy', latest: true, suffix: '' })
  const anchored = parseDisplayReference('legal://privacy/latest#范围')
  assert.ok(anchored)
  assert.equal(formatIdReference({ ... anchored, id: '6' }), 'legal-id://6/latest#范围')
  assert.equal(parseDisplayReference('legal://privacy')?.latest, undefined)
  assert.equal(parseDisplayReference('legal://privacy/1/latest'), null)
  for (const kind of ['story', 'legal'] as const) {
    for (const destination of ['legal://privacy/2', 'legal-id://1/2', 'legal-id://1/latest', 'legal://privacy/latest', 'legal://privacy', 'legal://privacy/2#scope', 'legal-id://1/2#scope', 'legal-id://1/latest#scope']) {
      const source = `---\ntitle: 文档\n---\n\n<link-card src="${destination}">协议</link-card>\n`
      const archive = parseArchiveForEditor(source, { kind })
      const warnings = archive.diagnostics.filter(issue => issue.code === 'W48')
      assert.equal(archive.diagnostics.some(issue => issue.code === 'E41'), kind === 'story', destination)
      assert.equal(warnings.length, kind === 'legal' && destination.includes('/2') ? 1 : 0, destination)
    }
  }
})
