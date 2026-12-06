import { expect } from '@playwright/test'
import { create_story, html_document, login, ready, start_case_timing, test } from '../support/e2e-browser'

test('fullscreen scroll interpolates across only the outer edges of a merged table', async ({ page }) => {
  const timing = start_case_timing(test.info().title)
  await login(page)
  timing.mark('login')
  const { id, title } = await create_story(page)
  timing.mark('create_story')
  await page.goto(`/content/${id}/edit`)
  await ready(page)
  timing.mark('editor_ready')
  const filler = Array.from({ length: 12 }, (_, index) => `<p>Text ${index}</p>`).join('\n\n')
  const source = html_document(title, `${filler}

<table>
  <caption class="archive-caption-bottom">Schedule</caption>
  <tbody>
    <tr>
      <th rowspan="2">Morning</th><td>Math</td>
    </tr>
    <tr><td>Art</td></tr>
    <tr><td colspan="2">Break</td></tr>
    <tr><td>Afternoon</td><td>Science</td></tr>
  </tbody>
</table>
<p>After table</p>

${filler}`)
  await page.getByRole('textbox', { name: '档案 STML 编辑器', exact: true }).fill(source)
  await page.getByRole('button', { name: '全屏编辑', exact: true }).click()
  const preview = page.locator('.editor-fullscreen .story-body')
  const table = preview.locator(':scope > table')
  await expect(table.locator('th[rowspan="2"]')).toHaveText('Morning')
  await expect(table.locator('td[colspan="2"]')).toHaveText('Break')
  timing.mark('preview_ready')
  const editor = page.locator('.editor-fullscreen .cm-scroller')
  await editor.evaluate((el) => {
    el.dispatchEvent(new WheelEvent('wheel'))
    el.scrollTop = (el.scrollHeight - el.clientHeight) / 3
  })
  const lines = source.split('\n')
  const start_line = lines.indexOf('<table>')
  const end_line = lines.indexOf('</table>') + 0.5
  const preview_edges = await table.evaluate((element) => {
    const pane = element.closest('.story-body')!.parentElement!
    const origin = pane.getBoundingClientRect().top - pane.scrollTop
    const box = element.getBoundingClientRect()
    return { top: box.top - origin, height: box.height }
  })

  const pane = preview.locator('..')
  for (const fraction of [0, 0.25, 0.5, 0.75, 1]) {
    const source_line = start_line + (end_line - start_line) * fraction
    const line_number = Math.floor(source_line) + 1
    // The attachment pane can make source rows wrap, so read their measured height.
    const gutter = editor.locator('.cm-lineNumbers .cm-gutterElement:visible').filter({ hasText: new RegExp(`^${line_number}$`) })
    const source_y = await gutter.evaluate((el, part) => {
      const scroller = el.closest('.cm-scroller')!
      const rect = el.getBoundingClientRect()
      return scroller.scrollTop + rect.top - scroller.getBoundingClientRect().top + part * rect.height
    }, source_line % 1)
    const preview_y = preview_edges.top + preview_edges.height * fraction
    await editor.evaluate((el, y) => {
      el.dispatchEvent(new WheelEvent('wheel'))
      el.scrollTop = y
    }, source_y)
    await expect.poll(() => pane.evaluate((el, y) => Math.abs(el.scrollTop - y), preview_y)).toBeLessThan(3)

    // Change the preview position before targeting the same fraction from that side.
    await pane.evaluate(async (el, y) => {
      el.dispatchEvent(new WheelEvent('wheel'))
      el.scrollTop = y + 12
      await new Promise(requestAnimationFrame)
      el.scrollTop = y
    }, preview_y)
    await expect.poll(() => editor.evaluate((el, y) => Math.abs(el.scrollTop - y), source_y)).toBeLessThan(5)
  }
  timing.finish('scroll_assertions')
})

test('fullscreen editor aligns with content below the pinned heading stack', async ({ page }) => {
  const timing = start_case_timing(test.info().title)
  await login(page)
  timing.mark('login')
  const { id, title } = await create_story(page)
  timing.mark('create_story')
  await page.goto(`/content/${id}/edit`)
  await ready(page)
  timing.mark('editor_ready')
  const paragraphs = Array.from({ length: 90 }, (_, index) => `${index === 40 ? '<h2>Next section</h2>\n\n<h3>Next detail</h3>\n\n' : ''}<p>Paragraph ${index}</p>`).join('\n\n')
  await page.getByRole('textbox', { name: '档案 STML 编辑器', exact: true }).fill(html_document(title, `<h1>Chapter</h1>\n\n<h2>Subsection</h2>\n\n<h3>Detail</h3>\n\n${paragraphs}`))
  timing.mark('fill_editor')
  await page.getByRole('button', { name: '全屏编辑', exact: true }).click()
  timing.mark('open_fullscreen')
  const preview = page.locator('.editor-fullscreen .story-body')
  await expect(preview.locator('h3').first()).toBeVisible()
  timing.mark('preview_visible')

  await preview.evaluate((body) => {
    const pane = body.parentElement!
    const target = [... body.querySelectorAll('p')].find(item => item.textContent === 'Paragraph 25')!
    pane.dispatchEvent(new WheelEvent('wheel'))
    for (let i = 0; i < 3; i ++) {
      const heading_bottom = body.querySelector('h3')!.getBoundingClientRect().bottom
      pane.scrollTop += target.getBoundingClientRect().top - heading_bottom
    }
  })
  const editor = page.locator('.editor-fullscreen .cm-scroller')
  await expect.poll(async () => editor.evaluate((scroller) => {
    const top = scroller.getBoundingClientRect().top
    return [... scroller.querySelectorAll<HTMLElement>('.cm-line')]
      .find(line => line.getBoundingClientRect().bottom > top + 1)?.textContent
  })).toContain('Paragraph 25')

  await editor.evaluate((scroller) => {
    scroller.dispatchEvent(new WheelEvent('wheel'))
    scroller.scrollTop += 180
  })
  await expect.poll(async () => {
    const visible_line = await editor.evaluate((scroller) => {
      const top = scroller.getBoundingClientRect().top
      return [... scroller.querySelectorAll<HTMLElement>('.cm-line')]
        .find(line => line.getBoundingClientRect().bottom > top + 1 && line.textContent?.trim())?.textContent ?? ''
    })
    const match = /Paragraph \d+/.exec(visible_line)
    if (! match)
      return Number.POSITIVE_INFINITY
    return preview.evaluate((body, text) => {
      const paragraph = [... body.querySelectorAll('p')].find(item => item.textContent === text)
      const heading = body.querySelector('h3')
      return paragraph && heading ? Math.abs(paragraph.getBoundingClientRect().top - heading.getBoundingClientRect().bottom) : Number.POSITIVE_INFINITY
    }, match[0])
  }).toBeLessThan(45)
  timing.mark('initial_scroll_alignment')

  // Cross both heading changes while scrolling either pane up and down.
  // The opposite pane must not jump against the driver's direction.
  for (const driver of ['preview', 'editor'] as const) {
    for (const direction of [1, - 1]) {
      const samples = await page.evaluate(async ({ driver, direction }) => {
        const body = document.querySelector<HTMLElement>('.editor-fullscreen .story-body')!
        const pane = body.parentElement!
        const scroller = document.querySelector<HTMLElement>('.editor-fullscreen .cm-scroller')!
        const next = [... body.querySelectorAll<HTMLElement>('h2')].find(item => item.textContent === 'Next section')!
        pane.dispatchEvent(new WheelEvent('wheel'))
        body.classList.add('measuring')
        const boundary = next.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop
        body.classList.remove('measuring')
        pane.scrollTop = boundary + (direction > 0 ? - 220 : 120)
        await new Promise(requestAnimationFrame)
        await new Promise(requestAnimationFrame)
        const source = driver === 'preview' ? pane : scroller
        const target = driver === 'preview' ? scroller : pane
        const positions = [target.scrollTop]
        for (let i = 0; i < 80; i ++) {
          source.dispatchEvent(new WheelEvent('wheel'))
          source.scrollTop += 4 * direction
          await new Promise(requestAnimationFrame)
          await new Promise(requestAnimationFrame)
          positions.push(target.scrollTop)
        }
        return positions
      }, { driver, direction })
      const changes = samples.slice(1).map((position, index) => (position - samples[index]!) * direction)
      expect((samples.at(- 1)! - samples[0]!) * direction, `${driver} did not follow the scroll`).toBeGreaterThan(20)
      expect(Math.min(... changes), `${driver} caused reverse jumps`).toBeGreaterThanOrEqual(- 2)
      expect(Math.max(... changes), `${driver} caused a large jump`).toBeLessThan(30)
    }
  }

  await preview.evaluate((body) => {
    const pane = body.parentElement!
    pane.dispatchEvent(new WheelEvent('wheel'))
    pane.scrollTop = 0
  })
  await expect.poll(() => editor.evaluate(scroller => scroller.scrollTop)).toBeLessThanOrEqual(1)
  timing.finish('scroll_assertions')
})

test('different source lines in one inline flow do not jump when scrolling past a private block', async ({ page }) => {
  const timing = start_case_timing(test.info().title)
  await page.route('https://archive-scroll.test/**', (route) => {
    const height = route.request().url().endsWith('tall.svg') ? 224 : 128
    return route.fulfill({
      contentType: 'image/svg+xml',
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="${height}"><rect width="100%" height="100%" fill="navy"/></svg>`,
    })
  })
  timing.mark('fixture_route')
  await login(page)
  timing.mark('login')
  const { id, title } = await create_story(page)
  timing.mark('create_story')
  await page.goto(`/content/${id}/edit`)
  await ready(page)
  timing.mark('editor_ready')
  const filler = (side: string) => Array.from({ length: 24 }, (_, index) => `<p>${side} ${index}</p>`).join('\n\n')
  const cards = [
    '<image-card src="https://archive-scroll.test/tall.svg" alt="Tall fixture" />',
    '<image-card src="https://archive-scroll.test/short.svg" alt="Short fixture" />',
    '',
    '<good>',
    '  <p>Private A</p>',
    '',
    '  <p>Private B</p>',
    '',
    '  <p>Private C</p>',
    '',
    '  <p>Private D</p>',
    '',
    '  <p>Private E</p>',
    '</good>',
  ].join('\n')
  const source = html_document(title, `${filler('Before')}\n\n${cards}\n\n${filler('After')}`)
  await page.getByRole('textbox', { name: '档案 STML 编辑器', exact: true }).fill(source)
  await page.getByRole('button', { name: '全屏编辑', exact: true }).click()
  const preview = page.locator('.editor-fullscreen .story-body')
  const secret = preview.locator('.private-block').filter({ hasText: 'Private A' })
  await secret.scrollIntoViewIfNeeded()
  await expect(preview.locator('.carousel-item .img-frame[data-image-loaded]')).toHaveCount(2)
  await preview.locator('.img-frame').evaluateAll(async (frames) => {
    await document.fonts.ready
    await Promise.allSettled(frames.flatMap(frame => frame.getAnimations().map(animation => animation.finished)))
  })
  timing.mark('preview_ready')

  const geometry = await preview.evaluate((body) => {
    const boxes = [
      body.querySelector('img[alt="Tall fixture"]')!.closest('.carousel-item')!,
      body.querySelector('img[alt="Short fixture"]')!.closest('.carousel-item')!,
      body.querySelector('.private-block')!,
    ]
    const [tall, short, good] = boxes.map(box => box.getBoundingClientRect())
    return {
      share_row: tall!.right <= short!.left && short!.right <= good!.left && short!.top < good!.bottom,
      reversed_tops: short!.top > good!.top + 4,
      inner_anchors: boxes.filter(box => box.matches('[data-line]') || box.querySelector('[data-line]')).length,
    }
  })
  expect(geometry).toEqual({ share_row: true, reversed_tops: true, inner_anchors: 0 })

  for (const driver of ['preview', 'editor'] as const) {
    for (const direction of [1, - 1]) {
      const samples = await preview.evaluate(async (body, { driver, direction }) => {
        const pane = body.parentElement!
        const editor = document.querySelector<HTMLElement>('.editor-fullscreen .cm-scroller')!
        const first = body.querySelector('img[alt="Tall fixture"]')!.closest('.carousel-item')!.getBoundingClientRect()
        const last = body.querySelector('.private-block')!.getBoundingClientRect()
        const base = pane.scrollTop - pane.getBoundingClientRect().top
        const frame = () => new Promise(requestAnimationFrame)
        pane.dispatchEvent(new WheelEvent('wheel'))
        pane.scrollTop = base + (direction > 0 ? Math.min(first.top, last.top) - 22 : Math.max(first.bottom, last.bottom) + 22)
        await frame()
        await frame()

        const source = driver === 'preview' ? pane : editor
        const target = driver === 'preview' ? editor : pane
        const positions = [target.scrollTop]
        for (let i = 0; i < 64; i ++) {
          source.dispatchEvent(new WheelEvent('wheel'))
          source.scrollTop += 5 * direction
          await frame()
          await frame()
          positions.push(target.scrollTop)
        }
        return positions
      }, { driver, direction })
      const label = `${driver}, direction ${direction}`
      const changes = samples.slice(1).map((position, index) => (position - samples[index]!) * direction)
      expect((samples.at(- 1)! - samples[0]!) * direction, `${label} did not follow the scroll`).toBeGreaterThan(40)
      expect(Math.min(... changes), `${label} caused reverse jumps`).toBeGreaterThanOrEqual(- 2)
      expect(Math.max(... changes), `${label} caused a large jump`).toBeLessThan(35)
    }
  }
  timing.finish('scroll_assertions')
})
