// @vitest-environment happy-dom
import { projectAuthoredContentHtml } from '@shared/content-html-view'
import { expect, it, onTestFinished, vi } from 'vitest'
import { parseArchive } from '../../../../../prototypes/story-html/src/core'
import { flow_scroll_spans, measure_flow_scroll_anchors, monotonic_scroll_anchors } from './flow-scroll-anchors'

it('measures one inline flow even when source-ordered boxes have descending tops', () => {
  const body = document.createElement('div')
  document.body.append(body)
  onTestFinished(() => body.remove())
  body.innerHTML = `<!--archive-scroll:1:2--><span style="display:inline-flex"></span><!--/archive-scroll-->
    <!--archive-scroll:2:3--><span style="display:inline-flex"></span><!--/archive-scroll-->
    <!--archive-scroll:4:7--><div style="display:inline-block"></div><!--/archive-scroll-->
    <!--archive-scroll:8:9--><p style="display:block"></p><!--/archive-scroll-->`
  const boxes = [[114, 159], [54, 159], [29, 145], [171, 205]]
  for (const [index, element] of [... body.children].entries()) {
    const [top, bottom] = boxes[index]!
    vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, top, 96, bottom! - top!))
  }
  expect(measure_flow_scroll_anchors(body, 9)).toEqual([
    { line: 1, y: 20, edge: 'start' },
    { line: 7, y: 150, edge: 'end' },
    { line: 8, y: 162, edge: 'start' },
    { line: 9, y: 196, edge: 'end' },
  ])
})

it('keeps the next block entry at shared coordinates and discards reversed anchors', () => {
  const end = { line: 19, y: 370, edge: 'end' } as const
  expect(monotonic_scroll_anchors([
    { line: 3, y: 40, edge: 'start' },
    { line: 6, y: 31, edge: 'start' },
    { line: 7, y: 120, edge: 'end' },
    { line: 8, y: 120, edge: 'start' },
    { line: 12, y: 260, edge: 'start' },
    { line: 12, y: 230, edge: 'end' },
    { line: 18, y: 400, edge: 'end' },
  ], end)).toEqual([
    { line: 0, y: 0, edge: 'start' },
    { line: 3, y: 40, edge: 'start' },
    { line: 8, y: 120, edge: 'start' },
    { line: 11.5, y: 230, edge: 'end' },
    { line: 12, y: 260, edge: 'start' },
    end,
  ])
})

it('keeps both edges of a table followed immediately by another block', () => {
  expect(monotonic_scroll_anchors([
    { line: 2, y: 100, edge: 'start' },
    { line: 14, y: 420, edge: 'end' },
    { line: 14, y: 444, edge: 'start' },
    { line: 15, y: 470, edge: 'end' },
  ]).slice(1)).toEqual([
    { line: 2, y: 100, edge: 'start' },
    { line: 13.5, y: 420, edge: 'end' },
    { line: 14, y: 444, edge: 'start' },
    { line: 15, y: 470, edge: 'end' },
  ])
})

it('ignores hidden details descendants even if the browser reports their boxes', () => {
  const body = document.createElement('div')
  document.body.append(body)
  onTestFinished(() => body.remove())
  body.innerHTML = `<!--archive-scroll:1:6--><details style="display:block">
    <!--archive-scroll:2:3--><summary style="display:list-item">Summary</summary><!--/archive-scroll-->
    <!--archive-scroll:3:5--><p style="display:block">Details</p><!--/archive-scroll-->
    </details><!--/archive-scroll-->`
  const details = body.querySelector('details')!
  vi.spyOn(details, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 10, 96, details.open ? 60 : 20))
  vi.spyOn(details.querySelector('summary')!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 10, 96, 20))
  vi.spyOn(details.querySelector('p')!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 40, 96, 20))

  expect(measure_flow_scroll_anchors(body, 0)).toEqual([
    { line: 1, y: 10, edge: 'start' },
    { line: 6, y: 30, edge: 'end' },
  ])
  details.open = true
  expect(measure_flow_scroll_anchors(body, 0)).toContainEqual({ line: 3, y: 40, edge: 'start' })
})

it('marks whole tables, code blocks, and carousels inside a vertical container', () => {
  const source = `---
title: 档案
---
<section>
  <table>
    <caption>课程表</caption>
    <tr><th rowspan="2">上午</th><td>语文</td><td>数学</td></tr>
    <tr><td colspan="2">活动</td></tr>
  </table>
  <pre><code>一
  二</code></pre>
  <carousel><p>轮播内容</p></carousel>
</section>`
  const archive = parseArchive(source)
  const view = projectAuthoredContentHtml(archive, source, { canReadPrivate: true })!
  expect(archive.diagnostics.filter(issue => issue.severity === 'error')).toEqual([])
  expect([... flow_scroll_spans(source, archive, view)].map(([node, span]) => [node.type === 'element' && node.tag, span])).toEqual([
    ['section', { start: 0, end: 10 }],
    ['table', { start: 1, end: 6 }],
    ['pre', { start: 6, end: 8 }],
    ['carousel', { start: 8, end: 9 }],
  ])
})

it('keeps the author range for a redacted private node without giving it descendants', () => {
  const source = '---\r\ntitle: 档案\r\n---\r\n<image-card src="/图.png" />\r\n\r\n<good>\r\n  <p>私密正文</p>\r\n</good>\r\n\r\n正文'
  const archive = parseArchive(source)
  const view = projectAuthoredContentHtml(archive, source, { canReadPrivate: false })!
  const spans = flow_scroll_spans(source, archive, view)
  expect([... spans.entries()].map(([node, span]) => [node.type, span])).toEqual([
    ['element', { start: 0, end: 1 }],
    ['redacted', { start: 2, end: 5 }],
    ['text', { start: 6, end: 7 }],
  ])
  expect(JSON.stringify(view)).not.toContain('私密正文')
})
