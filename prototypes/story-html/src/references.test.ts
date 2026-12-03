import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- The standalone package runs these tests with Node.
import { test } from 'node:test'
import { parseArchive, publicArchive } from './core.ts'
import { archiveProtocol, canonicalArchiveReference, formatArchiveReference, parseArchiveReference, validArchiveAttachmentSegment, validArchiveTitle } from './references.ts'

test('normalizes archive targets without treating path segments as URL hosts', () => {
  assert.deepEqual(parseArchiveReference('ATT://%E7%9B%B8%E5%86%8C/Cafe%CC%81.png?view=#章'), {
    scheme: 'att', target: '相册/Cafe\u0301.png', key: 'att://相册/café.png', suffix: '?view=#章',
  })
  assert.deepEqual(parseArchiveReference('att://相册/'), { scheme: 'att', target: '相册', key: 'att://相册', suffix: '' })
  assert.deepEqual(parseArchiveReference('content://比赛规则#开局'), { scheme: 'content', target: '比赛规则', key: 'content://比赛规则', suffix: '#开局' })
  assert.equal(archiveProtocol('iframe://player.bilibili.com/player.html'), undefined)
  for (const value of ['att://', 'att:///闯入', 'att://../规则.txt', 'att://相册/%2520.png', 'att://坏/%E7', 'content://目录/标题', 'content:标题'])
    assert.equal(parseArchiveReference(value), null, value)
})

test('writes safe names literally and preserves reference suffixes exactly', () => {
  const attachment = '相册 [新版]/Alice\'s @稿 (定稿)=`A` 👩‍🔧.png'
  const title = 'Alice\'s: [草稿]*| @队 =`A` 🎉'
  assert.equal(formatArchiveReference('att', attachment), `att://${attachment}`)
  assert.equal(formatArchiveReference('content', title), `content://${title}`)
  assert.equal(parseArchiveReference(`att://${attachment}`)?.target, attachment)
  assert.equal(parseArchiveReference(`content://${title}`)?.target, title)
  assert.equal(canonicalArchiveReference('ATT://相册%20%5B新版%5D/Alice%27s%20%40稿.png?view=%2F&sort=A#页?B'), 'att://相册 [新版]/Alice\'s @稿.png?view=%2F&sort=A#页?B')
  assert.equal(canonicalArchiveReference('CoNtEnT://前线%20%3A%2A%7C#第%201页'), 'content://前线 :*|#第%201页')
})

test('rejects names that cannot be written safely as a literal attribute or attachment path', () => {
  for (const name of ['', ' 规则', '规则 ', '规\t则', '规\n则', '规\u0085则', '规\u00A0则', '规\u3000则', '规\u0000则', '规\uD800则']) {
    assert.equal(validArchiveTitle(name), false, name)
    assert.equal(validArchiveAttachmentSegment(name), false, name)
  }
  for (const separator of ['"', '&', '<', '>', '/', '\\', '?', '#', '%']) {
    const name = `规${separator}则`
    assert.equal(validArchiveTitle(name), false, name)
    assert.equal(validArchiveAttachmentSegment(name), false, name)
  }
  for (const segment of ['.隐藏', '名称.', 'CON.txt', 'NUL', 'coM9.backup.txt', '规则:稿', '规则*稿', '规则|稿']) {
    assert.equal(validArchiveTitle(segment), true, segment)
    assert.equal(validArchiveAttachmentSegment(segment), false, segment)
    assert.equal(formatArchiveReference('att', `相册/${segment}`), null, segment)
  }
  for (const value of ['att://相册%2F规则.txt', 'att://相册/规则%5C稿.txt', 'att://规则%252Etxt', 'content://规%26则', 'content://规%23则', 'content://规则%20', 'content://规则?view=1 2']) {
    assert.equal(canonicalArchiveReference(value), null, value)
  }
})

test('known missing targets produce range-accurate warnings without blocking public projection', () => {
  const source = '---\ntitle: 规则\ncover: att://不存在.png\n---\n<p><link-card src="content://规则&#x4E66;">规则书</link-card> <file-card src="att://示例.txt" /></p>'
  const document = parseArchive(source, {
    checkReference(reference, { tag }) {
      return tag === 'front-matter' || reference.scheme === 'content' ? false : undefined
    },
  })
  const references = document.diagnostics.filter(issue => issue.source === 'reference')
  assert.deepEqual(references.map(issue => [source.slice(issue.from, issue.to), issue.severity]), [
    ['att://不存在.png', 'warning'],
    ['content://规则&#x4E66;', 'warning'],
  ])
  assert.ok(publicArchive(document))
})
