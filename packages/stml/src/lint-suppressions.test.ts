import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test -- The standalone package runs these tests with Node.
import { test } from 'node:test'
import { archiveHtmlParser, scanFrontMatter } from './core.ts'
import { archiveSuppressions } from './lint-suppressions.ts'

test('collects warning IDs from YAML and HTML comments by source line', () => {
  const source = [
    '\uFEFF---',
    '# suppress: E05 SE04 LE01 LW99 W02 SW01',
    'title: 样例 # suppress: W28',
    '---',
    '<p>正文<!-- suppress: W28 --> <!-- suppress: W18 SE04',
    '  W29 W99 --></p>',
    '<!--',
    '  suppress: W30',
    '-->',
  ].join('\r\n')
  const frontMatter = scanFrontMatter(source)
  const html = archiveHtmlParser.parse(source.slice(frontMatter.bodyFrom))
  for (const tree of [html, undefined]) {
    const at = archiveSuppressions(source, frontMatter, tree)
    assert.deepEqual([... at(source.indexOf('# suppress: E05'))!], ['SW01'])
    assert.deepEqual([... at(source.indexOf('title:'))!], ['W28'])
    assert.deepEqual([... at(source.indexOf('<p>正文'))!], ['W28', 'W18', 'W29'])
    assert.equal(at(source.indexOf('  W29 W99')), undefined)
    assert.equal(at(source.indexOf('<!--\r\n')), undefined)
    assert.deepEqual([... at(source.indexOf('  suppress: W30'))!], ['W30'])
  }
})

test('ignores directives inside YAML strings, HTML values, literal content and malformed comments', () => {
  const source = `---
title: "# suppress: W17"
description: |-
  # suppress: W18
# note: suppress: W19
---
<p># suppress: W20 &lt;!-- suppress: W21 --&gt;</p>
<p title="<!-- suppress: W22 -->">值</p>
<pre><span><!-- suppress: W23 --></span></pre>
<CODE><!-- suppress: W24 --></CODE>
<!-- note: suppress: W25 -->
<!-- suppress: W26 --!>
<!-- suppress: W27 X12 -->
<!-- suppress: W28`
  const at = archiveSuppressions(source, scanFrontMatter(source))
  for (const marker of source.matchAll(/suppress:/gu))
    assert.equal(at(marker.index), undefined)
})

test('uses closed comments from incomplete documents without scanning text as the wrong language', () => {
  const yamlOnly = '---\n# suppress: W28\n<!-- suppress: W29 -->'
  const yamlAt = archiveSuppressions(yamlOnly, scanFrontMatter(yamlOnly))
  assert.deepEqual([... yamlAt(yamlOnly.indexOf('#'))!], ['W28'])
  assert.equal(yamlAt(yamlOnly.indexOf('<!--')), undefined)
  const htmlOnly = '# suppress: W28\n<!-- suppress: W27 SE04 --><p>开放标签'
  const htmlAt = archiveSuppressions(htmlOnly, scanFrontMatter(htmlOnly))
  assert.equal(htmlAt(0), undefined)
  assert.deepEqual([... htmlAt(htmlOnly.indexOf('<p>'))!], ['W27'])
})
