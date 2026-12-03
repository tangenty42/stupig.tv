import type { LegacyArchiveFacts, MigrationCatalog, MigrationDestination } from './markdown-migration-audit.ts'
import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- The standalone prototype tests run in Node.
import { test } from 'node:test'
import { parseArchive } from './core.ts'
import { auditArchiveMigration } from './markdown-migration-audit.ts'

const header = '---\ntitle: 迁移示例\n---\n'
const attachment = (target: string, suffix = '', placement: MigrationDestination['placement'] = 'link'): MigrationDestination => ({ scheme: 'att', target, placement, suffix })

function legacy(references: readonly MigrationDestination[], options: Partial<LegacyArchiveFacts> = {}): LegacyArchiveFacts {
  return { references, publicReferences: references, privateRegions: 0, ambiguousPrivacy: false, ... options }
}

test('compares repeated targets by normalized identity, placement, and suffix', () => {
  const catalog: MigrationCatalog = {
    attachments: [{ id: '25', path: '组/Résumé.txt' }],
    stories: [{ id: '42', title: '记录' }],
  }
  const story: MigrationDestination = { scheme: 'content', placement: 'link', target: '记录', suffix: '' }
  const old = legacy([attachment('组/RE\u0301SUME\u0301.txt', '?download=1#x'), story, attachment('组/Résumé.txt')])
  const converted = parseArchive(`${header}<p><link-card src="att://组/résumé.txt?download=1#x">下载</link-card> <link-card src="content://记录">档案</link-card> <file-card src="att://组/Résumé.txt" /></p>`)
  assert.deepEqual(auditArchiveMigration(converted, old, catalog).issues, [])
  const altered = parseArchive(`${header}<p><link-card src="att://组/résumé.txt?download=2#x">下载</link-card> <link-card src="content://记录">档案</link-card></p>`)
  const problems = auditArchiveMigration(altered, old, catalog).issues
  assert.equal(problems.find(issue => issue.code === 'reference-missing-after-conversion')?.count, 2)
  assert.equal(problems.find(issue => issue.code === 'reference-added-after-conversion')?.count, 1)
})

test('counts public redactions and blocks a private reference moved into the public projection', () => {
  const catalog: MigrationCatalog = { attachments: [{ id: 7, path: '示例.png' }], stories: [] }
  const old = legacy([attachment('示例.png', '', 'image')], { privateRegions: 1, publicReferences: [] })
  const converted = parseArchive(`${header}<good><image-card src="att://示例.png"></image-card></good>`)
  assert.deepEqual(auditArchiveMigration(converted, old, catalog).issues, [])
  const exposed = parseArchive(`${header}<good></good>\n<image-card src="att://示例.png"></image-card>`)
  assert.deepEqual(auditArchiveMigration(exposed, old, catalog).issues, [{ code: 'public-reference-added-after-conversion', severity: 'blocked', count: 1 }])
  const malformed = parseArchive(`${header}<good>示例`)
  const problems = auditArchiveMigration(malformed, { ... old, ambiguousPrivacy: true }, catalog).issues.map(issue => issue.code)
  assert.ok(problems.includes('public-projection-unavailable'))
  assert.ok(problems.includes('legacy-private-boundary-ambiguous'))
})

test('flags catalog ambiguity and records the permission-aware attachment resolver dependency', () => {
  const catalog: MigrationCatalog = {
    attachments: [
      { id: 1, path: '材料.good/示例.png.good', isPrivate: true, hasRedacted: true },
      { id: 2, path: '材料.good/示例.png' },
      { id: 3, path: '同名.txt' },
      { id: 4, path: '同名.TXT' },
      { id: 5, path: '材料.good/无删减.txt' },
    ],
    stories: [],
  }
  const old = legacy([attachment('材料.good/示例.png.good', '', 'image'), attachment('同名.txt'), attachment('材料.good/无删减.txt')])
  const converted = parseArchive(`${header}<image-card src="att://材料.good/示例.png.good"></image-card>\n<file-card src="att://同名.txt" />\n<file-card src="att://材料.good/无删减.txt" />`)
  const report = auditArchiveMigration(converted, old, catalog)
  assert.deepEqual(report.issues, [
    { code: 'legacy-reference-unresolved', severity: 'warning', count: 1 },
    { code: 'reference-name-ambiguous', severity: 'blocked', count: 1 },
    { code: 'public-private-attachment-resolver-required', severity: 'blocked', count: 2 },
  ])
  assert.equal(report.publicPrivateReferencesWithRedaction, 1)
  assert.equal(report.publicPrivateReferencesWithoutRedaction, 1)
})
