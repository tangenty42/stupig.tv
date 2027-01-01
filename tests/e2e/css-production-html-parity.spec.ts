import type { Locator } from '@playwright/test'
import { expect } from '@playwright/test'
import sharp from 'sharp'
import { create_story, login, logout, ready, test } from '../support/e2e-browser'

async function expect_wrapped_text(locator: Locator) {
  const geometry = await locator.evaluate((element) => {
    const range = document.createRange()
    range.selectNodeContents(element)
    const bounds = element.getBoundingClientRect()
    const fragments = [... range.getClientRects()].filter(rect => rect.width > 0)
    return {
      lines: new Set(fragments.map(rect => rect.top)).size,
      fits: fragments.every(rect => rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1),
    }
  })
  expect(geometry.lines).toBeGreaterThan(1)
  expect(geometry.fits).toBe(true)
}

async function expect_table_widths(body: Locator) {
  const { available, small, wide, long_cell } = await body.evaluate(element => ({
    available: element.clientWidth,
    small: element.querySelector(':scope > table#small')!.getBoundingClientRect().width,
    wide: element.querySelector(':scope > table#wide')!.getBoundingClientRect().width,
    long_cell: element.querySelector('#long-cell')!.getBoundingClientRect().width,
  }))
  expect(small).toBeLessThan(available - 24)
  expect(Math.abs(wide - available)).toBeLessThanOrEqual(1)
  expect(long_cell).toBeGreaterThan(available / 2)
  await expect_wrapped_text(body.locator('#long-cell'))
}

async function expect_table_alignment(body: Locator) {
  const small = body.locator(':scope > table#small')
  for (const [label, alignment] of [['小组内部座位表', 'center'], ['甲', 'left'], ['乙', 'left'], ['丙', 'right']] as const) {
    const cell = small.getByText(label, { exact: true })
    await expect(cell).toHaveCSS('text-align', alignment)
    await expect(cell).not.toHaveAttribute('style', /text-align/u)
  }
  await expect(body.locator(':scope > table#wide').getByRole('columnheader', { name: '时段' })).toHaveCSS('text-align', 'left')
}

async function expect_borderless_table(table: Locator) {
  await expect(table).toHaveCSS('outline-style', 'none')
  for (const side of ['top', 'right', 'bottom', 'left'])
    await expect(table).toHaveCSS(`border-${side}-style`, 'hidden')
}

async function expect_table_grid_pixels(table: Locator, theme: { page: string, head: string, border: string, head_border: string }) {
  await table.scrollIntoViewIfNeeded()
  const grid = await table.evaluate((element: HTMLTableElement) => {
    const bounds = element.getBoundingClientRect()
    const body_row = element.tBodies[0]!.rows[0]!
    const cell = body_row.cells[0]!.getBoundingClientRect()
    const head = element.tHead!
    const last_header_row = head.rows[head.rows.length - 1]!
    const seam = (last_header_row.getBoundingClientRect().bottom + body_row.getBoundingClientRect().top) / 2
    // Playwright encloses the element's fractional bounds in whole CSS pixels.
    const left = Math.floor(bounds.left + scrollX) - scrollX
    const top = Math.floor(bounds.top + scrollY) - scrollY
    return {
      column: Math.round(cell.right - left),
      row: Math.round(cell.bottom - top),
      body_middle: Math.round((cell.top + cell.bottom) / 2 - top),
      header_bottom: Math.round(seam - top),
    }
  })
  const { data, info: { width, height, channels } } = await sharp(await table.screenshot({ scale: 'css' }))
    .removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const surface = theme.page.match(/\d+/g)!.map(Number)
  const line = theme.border.match(/\d+/g)!.map(Number)
  const header_line = theme.head_border.match(/\d+/g)!.map(Number)
  const expected_delta = surface.map((channel, index) => Math.abs(channel - line[index]!))
  function pixel(x: number, y: number) {
    const offset = (y * width + x) * channels
    return [... data.subarray(offset, offset + channels)]
  }
  function stroke(x: number, y: number, axis: 'x' | 'y') {
    // A one-pixel stroke can be rasterized across neighboring pixels at fractional coordinates.
    const band = [- 2, - 1, 0, 1, 2].map(offset => axis === 'x' ? pixel(x + offset, y) : pixel(x, y + offset))
    return surface.map((channel, index) => band.reduce((delta, sample) => delta + Math.abs(sample[index]! - channel), 0))
  }

  const interior_x = Math.round(width * 0.75)
  for (const offset of [- 2, - 1, 0, 1, 2, 3]) {
    const seam = Array.from({ length: 9 }, (_, index) => pixel(interior_x + index - 4, grid.header_bottom + offset))
    for (const ink of [header_line, line]) {
      const divider = seam.every(sample => sample.every((channel, index) => Math.abs(channel - ink[index]!) <= 2))
      expect(divider, 'the header meets the body without a horizontal grid line').toBe(false)
    }
  }
  expect(pixel(interior_x, grid.header_bottom + 2)).toEqual(surface)
  for (const x of [1, width - 2]) {
    expect(pixel(x, grid.header_bottom - 2), 'the header fill reaches each square bottom corner').not.toEqual(surface)
    expect(pixel(x, grid.header_bottom + 2), 'the table body begins immediately below each header corner').toEqual(surface)
  }

  const header_channel = header_line[0]!
  const body_channel = line[0]!
  const header_surface = Number(theme.head.match(/\d+/)![0])
  const vertical_channel = (offset: number) => {
    const background = offset < 0 ? header_surface : surface[0]!
    const row = [- 2, - 1, 0, 1, 2].map(x => pixel(grid.column + x, grid.header_bottom + offset)[0]!)
    return row.reduce((ink, channel) => ink + channel - background, background)
  }
  expect(Math.abs(vertical_channel(- 6) - header_channel), 'the vertical line above the join keeps the header ink').toBeLessThanOrEqual(2)
  expect(Math.abs(vertical_channel(6) - body_channel), 'the vertical line below the join keeps the body ink').toBeLessThanOrEqual(2)
  const ink_progress = (offset: number) => (vertical_channel(offset) - header_channel) / (body_channel - header_channel)
  const header_mix = ink_progress(- 2)
  const body_mix = ink_progress(1)
  expect(header_mix, 'the ink starts blending on the header side').toBeGreaterThan(0.1)
  expect(body_mix, 'the ink continues blending on the body side').toBeLessThan(0.9)
  expect(body_mix - header_mix, 'the ink progresses toward the body color across the join').toBeGreaterThan(0.2)

  const vertical = stroke(grid.column, grid.body_middle, 'x')
  const horizontal = stroke(interior_x, grid.row, 'y')
  for (const delta of [vertical, horizontal]) {
    for (const [index, expected] of expected_delta.entries())
      expect(Math.abs(delta[index]! - expected), 'the interior stroke retains the theme color').toBeLessThan(expected * 0.25)
  }

  const bottom = height - 2
  const fades = [
    [stroke(1, grid.row, 'y'), stroke(5, grid.row, 'y')],
    [stroke(width - 2, grid.row, 'y'), stroke(width - 6, grid.row, 'y')],
    [stroke(grid.column, bottom, 'x'), stroke(grid.column, height - 6, 'x')],
  ] as const
  for (const [end, transition] of fades) {
    for (const [index, expected] of expected_delta.entries()) {
      expect(end[index]!, 'stroke contrast fades near the table edge').toBeLessThan(expected * 0.6)
      expect(transition[index]!, 'stroke contrast recovers gradually').toBeGreaterThan(end[index]! + expected * 0.2)
      expect(transition[index]!, 'stroke contrast recovers gradually').toBeLessThan(expected * 0.9)
    }
  }
  for (const x of [1, width - 2])
    expect(pixel(x, grid.row + 3), 'the surface beside a faded horizontal line stays opaque').toEqual(surface)
  expect(pixel(grid.column - 4, bottom), 'the surface beside a faded vertical line stays opaque').toEqual(surface)
}

async function expect_code_scroll(code: Locator) {
  const scroll = code.locator(':scope > .code-scroll')
  await expect(scroll).toHaveCSS('white-space', 'pre')
  await expect(scroll).toHaveCSS('overflow-x', 'auto')
  expect(await scroll.evaluate((element) => {
    element.scrollLeft = element.scrollWidth
    const offset = element.scrollLeft
    element.scrollLeft = 0
    return offset
  })).toBeGreaterThan(0)
}

test('published HTML sizes tables to their contents and fits players and preformatted text', async ({ page }, info) => {
  test.skip(! info.config.metadata.productionCss, 'Run with tests/css-production.config.ts')
  const url = 'https://player.bilibili.com/player.html?e2e=sizing'
  await page.route(url, route => route.fulfill({ contentType: 'text/html', body: '<title>播放器</title>' }))
  const line = '0123456789'.repeat(30)
  const cells = Array.from({ length: 32 }, (_, i) => `<td>${i + 1}</td>`).join('')
  await login(page)
  const { id } = await create_story(page, [
    `<iframe id="player" src="${url}" width="640" height="480"></iframe>`,
    '<table id="small"><thead><tr><th colspan="3" class="text-center">小组内部座位表</th></tr></thead><tbody><tr><td class="text-left">甲</td><td>乙</td><td class="text-right">丙</td></tr></tbody></table>',
    `<table id="wide"><caption class="archive-caption-bottom">表题</caption><thead><tr><th>时段</th><th colspan="2">周一、周二</th></tr></thead><tbody><tr><th rowspan="2">上午</th><td>语文</td><td id="long-cell">数学${line}</td></tr><tr><td>美术</td><td>音乐</td></tr><tr><th>中午</th><td colspan="2">午休</td></tr><tr><th>下午</th><td>体育</td><td>科学</td></tr></tbody></table>`,
    `<table id="many-columns"><tr>${cells}</tr></table>`,
    `<pre id="plain">&#10;${line}</pre>`,
  ].join('\n\n'))

  await page.setViewportSize({ width: 900, height: 900 })
  await page.goto(`/story/${id}/edit`)
  await ready(page)
  await page.getByRole('button', { name: '全屏编辑', exact: true }).click()
  const split_body = page.locator('.editor-fullscreen .story-body')
  const scrollbar_color = await split_body.locator('..').evaluate(pane => getComputedStyle(pane).getPropertyValue('scrollbar-color'))
  expect(scrollbar_color).toMatch(/ rgba\(0, 0, 0, 0\)$/)
  await expect(split_body.locator('#plain > .code-scroll')).toHaveCSS('scrollbar-color', scrollbar_color)
  await expect(split_body.locator('#long-cell')).toBeVisible()
  await expect.poll(() => split_body.evaluate((element) => {
    const pane = element.parentElement!
    return pane.scrollWidth - pane.clientWidth
  })).toBeLessThanOrEqual(1)
  await expect(async () => expect_table_widths(split_body)).toPass({ timeout: 5000 })
  await expect_table_alignment(split_body)
  await page.getByRole('button', { name: '退出全屏', exact: true }).click()

  await logout(page)
  const mismatches: string[] = []
  page.on('console', (message) => {
    if (/hydration.*mismatch/i.test(message.text()))
      mismatches.push(message.text())
  })
  const response = await page.goto(`/story/${id}`)
  const serverText = await page.evaluate(html => new DOMParser().parseFromString(html, 'text/html').querySelector('.story-body > pre#plain')?.textContent, await response!.text())
  expect(serverText).toBe(`\n${line}`)
  await ready(page)
  const body = page.locator('.story-body')
  const table = body.locator(':scope > table#wide')
  const code = body.locator(':scope > pre#plain')
  expect(await code.textContent()).toBe(serverText)
  await expect(code).toHaveCSS('border-left-width', '4px')
  await expect(code).toHaveCSS('background-image', 'none')
  await expect(code).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  for (const side of ['top', 'right', 'bottom'])
    await expect(code).toHaveCSS(`border-${side}-width`, '0px')
  expect(mismatches).toEqual([])
  expect(await table.evaluate(element => Number.parseFloat(getComputedStyle(element).borderTopLeftRadius))).toBeGreaterThan(0)
  await expect_borderless_table(table)
  await expect_table_alignment(body)
  const caption = table.locator('caption')
  await expect(caption).toHaveCSS('caption-side', 'bottom')
  await expect(caption).toBeVisible()
  await expect(table.getByText('上午', { exact: true })).toHaveAttribute('rowspan', '2')
  await expect(table.getByText('周一、周二', { exact: true })).toHaveAttribute('colspan', '2')
  await expect(table.getByText('午休', { exact: true })).toHaveAttribute('colspan', '2')
  for (const viewport of [1100, 375]) {
    await page.setViewportSize({ width: viewport, height: 900 })
    const available = await body.evaluate(el => el.clientWidth)
    const frame = await body.locator('#player').boundingBox()
    expect(frame!.width).toBeCloseTo(Math.min(640, available), 0)
    expect(frame!.height).toBeCloseTo(frame!.width * 3 / 4, 0)
    await expect(async () => expect_table_widths(body)).toPass({ timeout: 5000 })
    const overflows = await body.locator(':scope > table').evaluateAll(elements => elements.map(el => el.scrollWidth - el.clientWidth))
    expect(Math.max(... overflows)).toBeLessThanOrEqual(1)
    expect(await body.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    expect((await code.boundingBox())!.width).toBeLessThanOrEqual(available + 1)
    await expect_code_scroll(code)
  }

  const dense = body.locator('#many-columns')
  await expect(dense).toHaveCSS('table-layout', 'auto')
  const wide_dense = (await dense.boundingBox())!.width
  await body.evaluate(element => (element as HTMLElement).style.setProperty('width', '180px'))
  await expect(dense).toHaveCSS('table-layout', 'fixed')
  expect(Math.abs((await dense.boundingBox())!.width - 180)).toBeLessThanOrEqual(1)
  await expect_table_widths(body)
  await body.evaluate(element => (element as HTMLElement).style.removeProperty('width'))
  await expect(dense).toHaveCSS('table-layout', 'auto')
  expect(Math.abs((await dense.boundingBox())!.width - wide_dense)).toBeLessThanOrEqual(1)
})

test('HTML draft preview wraps text and contains media in narrow blocks', async ({ page }, info) => {
  test.skip(! info.config.metadata.productionCss, 'Run with tests/css-production.config.ts')
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="480"><rect width="1200" height="480" fill="#529967"/></svg>'
  await page.route('https://example.test/parity/large.svg', route => route.fulfill({ contentType: 'image/svg+xml', body: svg }))
  await page.setViewportSize({ width: 270, height: 900 })
  await page.goto('/html-preview-parity?fixture=fit-width', { waitUntil: 'domcontentloaded' })
  await ready(page)
  await page.evaluate(() => document.fonts.ready)

  const body = page.getByTestId('preview-parity').locator('.story-body')
  const media = body.locator('#media-width')
  const alert = body.locator('blockquote.markdown-alert')
  for (const quote of [media, alert]) {
    await expect(quote).toHaveCSS('border-left-width', '4px')
    for (const side of ['top', 'right', 'bottom'])
      await expect(quote).toHaveCSS(`border-${side}-width`, '0px')
  }
  await expect(alert).toHaveCSS('background-image', 'none')
  await expect(alert).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  for (const corner of ['top-left', 'bottom-left']) {
    const property = `border-${corner}-radius`
    const radius = await alert.evaluate((el, name) => getComputedStyle(el).getPropertyValue(name), property)
    expect(Number.parseFloat(radius)).toBeGreaterThan(0)
    await expect(media).toHaveCSS(property, radius)
  }
  const image = media.locator('#wide-image')
  await expect(image).toBeVisible()
  await expect.poll(() => image.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(1200)
  await expect(media.locator('audio, video')).toHaveCount(2)
  await expect(media.locator('.content-placeholder')).toBeVisible()
  for (const selector of ['.private-block .private-content-body', '.private-inline .private-content-body', '.link-card-label', '.markdown-alert-title > span:last-child', 'figcaption'])
    await expect_wrapped_text(body.locator(selector))
  const overflows = await media.locator('#wide-image, audio, video, .content-placeholder').evaluateAll((elements) => {
    const block = elements[0]!.closest('blockquote')!
    const style = getComputedStyle(block)
    const width = block.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight)
    return elements.map(el => el.getBoundingClientRect().width - width)
  })
  expect(Math.max(... overflows)).toBeLessThanOrEqual(1)
  expect(await media.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  expect(await body.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
})

test('HTML carousel places text after wide tables and independently scrolling code blocks', async ({ page }, info) => {
  test.skip(! info.config.metadata.productionCss, 'Run with tests/css-production.config.ts')
  await page.setViewportSize({ width: 420, height: 900 })
  await page.goto('/html-preview-parity?fixture=wide-carousel', { waitUntil: 'domcontentloaded' })
  await page.evaluate(() => document.fonts.ready)

  const body = page.getByTestId('preview-parity').locator('.story-body')
  const items = [
    { selector: 'table#wide-table', wide_item: true, text: '111' },
    { selector: 'pre#wide-code', wide_item: false, text: '代码之后' },
  ]
  for (const { selector, wide_item, text } of items) {
    const content = body.locator(selector)
    const carousel = body.locator('.image-carousel').filter({ has: page.locator(selector) })
    const tail = carousel.getByText(text, { exact: true })
    await expect(tail).toBeVisible()
    const block = (await content.boundingBox())!
    const paragraph = (await tail.boundingBox())!
    const viewport_width = (await carousel.boundingBox())!.width
    if (wide_item) {
      expect(block.width).toBeGreaterThan(viewport_width)
    }
    else {
      expect(block.width).toBeLessThanOrEqual(viewport_width)
      await expect_code_scroll(content)
      for (const dark of [false, true]) {
        await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), dark)
        const scrollbar_color = await carousel.evaluate(element => getComputedStyle(element).getPropertyValue('scrollbar-color'))
        expect(scrollbar_color).toMatch(/ rgba\(0, 0, 0, 0\)$/)
        await expect(content.locator('.code-scroll')).toHaveCSS('scrollbar-color', scrollbar_color)
      }
    }
    expect(paragraph.x).toBeGreaterThanOrEqual(block.x + block.width)
    expect(await carousel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0)

    await carousel.evaluate(element => element.scrollLeft = element.scrollWidth)
    await expect(tail).toBeInViewport({ ratio: 0.95 })
  }
  expect(await body.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
})

test('HTML preview keeps nested surface colors distinct and insets the last table equally', async ({ page }, info) => {
  test.skip(! info.config.metadata.productionCss, 'Run with tests/css-production.config.ts')
  await page.goto('/html-preview-parity?fixture=nested-surfaces', { waitUntil: 'domcontentloaded' })
  await ready(page)

  const body = page.getByTestId('preview-parity').locator('.story-body')
  const private_block = body.locator('#surface-good')
  const nested_surfaces = private_block.locator('pre, p > code, .link-chip, .file-card, .content-placeholder')
  const tables = body.locator('table')
  const sticky_heading = body.locator('#surface-section')
  await expect(nested_surfaces).toHaveCount(5)
  await expect(tables).toHaveCount(3)
  await expect(sticky_heading).toHaveCSS('position', 'sticky')
  const grid_table = private_block.locator('.private-content-body > table:last-child')
  const insets = await grid_table.evaluate((table) => {
    const card = table.closest('.private-block')!.getBoundingClientRect()
    const bounds = table.getBoundingClientRect()
    return { left: bounds.left - card.left, bottom: card.bottom - bounds.bottom }
  })
  expect(insets.left).toBeGreaterThan(0)
  expect(insets.bottom).toBeCloseTo(insets.left)
  for (const table of await tables.all())
    await expect_borderless_table(table)
  await grid_table.evaluate((table: HTMLTableElement) => {
    table.style.width = '100%'
    const body = table.tBodies[0]!
    // Give the horizontal divider the same surface on both sides for pixel sampling.
    body.append(body.rows[0]!.cloneNode(true))
  })

  for (const theme of [
    { dark: false, page: 'rgb(255, 255, 255)', card: 'rgb(241, 245, 249)', head: 'rgb(226, 232, 240)', border: 'rgb(203, 213, 225)', head_border: 'rgb(148, 163, 184)' },
    { dark: true, page: 'rgb(15, 23, 42)', card: 'rgb(30, 41, 59)', head: 'rgb(51, 65, 85)', border: 'rgb(71, 85, 105)', head_border: 'rgb(100, 116, 139)' },
  ]) {
    await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), theme.dark)
    await expect(private_block).toHaveCSS('background-color', theme.card)
    await expect(sticky_heading).toHaveCSS('background-color', theme.page)
    for (const heading of await body.locator('#good-heading, #alert-heading').all()) {
      await expect(heading).toHaveCSS('position', 'static')
      await expect(heading).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    }
    for (const block of await nested_surfaces.all())
      await expect(block).toHaveCSS('background-color', theme.page)
    for (const table of await tables.all()) {
      await expect(table).toHaveCSS('background-color', theme.page)
      const header = table.locator(':scope > thead')
      await expect(header).toHaveCSS('background-color', theme.head)
      await expect(header).toHaveCSS('background-image', 'none')
      await expect.poll(() => table.evaluate(element => getComputedStyle(element, '::after').backgroundColor)).toBe(theme.head_border)
    }
    await expect(async () => expect_table_grid_pixels(grid_table, theme)).toPass({ timeout: 5000 })
  }
})

test('HTML preview insets caption content and separates card captions from their link targets', async ({ page }, info) => {
  test.skip(! info.config.metadata.productionCss, 'Run with tests/css-production.config.ts')
  await page.setViewportSize({ width: 560, height: 900 })
  await page.goto('/html-preview-parity?fixture=caption-padding', { waitUntil: 'domcontentloaded' })
  await ready(page)

  const body = page.getByTestId('preview-parity').locator('.story-body')
  const table = body.getByRole('table')
  await expect(table).toBeVisible()
  const insets = await table.evaluate((element) => {
    const caption = element.closest('div.carousel-caption')!.getBoundingClientRect()
    const bounds = element.getBoundingClientRect()
    return [bounds.left - caption.left, bounds.top - caption.top, caption.right - bounds.right, caption.bottom - bounds.bottom]
  })
  for (const inset of insets)
    expect(inset).toBeCloseTo(10)

  const inline = body.locator('span.carousel-caption').filter({ hasText: '单行图注' })
  for (const side of ['top', 'bottom'])
    await expect(inline).toHaveCSS(`padding-${side}`, '6px')
  for (const side of ['left', 'right'])
    await expect(inline).toHaveCSS(`padding-${side}`, '10px')

  await expect(body.locator('.iframe-fallback-frame')).toHaveCount(2)

  for (const [selector, upper, label] of [
    ['#captioned-file', '.file-card-body', '文件说明'],
    ['#captioned-missing-file', '.content-placeholder', '保留的文件说明'],
  ] as const) {
    const card = body.locator(selector)
    await expect(card.locator(`:scope > ${upper}`)).toBeVisible()
    await expect(card.locator(':scope > .carousel-caption')).toHaveText(label)
  }

  const story = body.locator('#captioned-story')
  const story_link = story.locator(':scope > a.story-card-body')
  const story_caption = story.locator(':scope > .carousel-caption')
  const caption_link = story_caption.getByRole('link', { name: '附件说明' })
  await expect(story_link).toHaveAttribute('href', '/story/100')
  await expect(story_link.locator('.story-card-title')).toHaveText('示例档案')
  await expect(story_link.locator('.story-card-desc')).toHaveText('档案摘要')
  await expect(story_link.locator('.story-card-desc')).toHaveCSS('font-weight', '400')
  await expect(story).toHaveCSS('width', '384px')
  await expect(story_caption).toHaveText('档案图注 附件说明')
  await expect(caption_link).toHaveAttribute('href', '#captioned-file')
  const { gap, left, right } = await story_caption.evaluate((caption) => {
    const body = caption.previousElementSibling!.getBoundingClientRect()
    const bounds = caption.getBoundingClientRect()
    return { gap: bounds.top - body.bottom, left: bounds.left - body.left, right: bounds.right - body.right }
  })
  expect(gap).toBeCloseTo(0, 0)
  expect(left).toBeCloseTo(0, 0)
  expect(right).toBeCloseTo(0, 0)

  const plain_story_link = body.locator('a#plain-story-link.link-chip')
  await expect(plain_story_link).toHaveAttribute('href', '/story/100')
  await expect(plain_story_link.locator('.link-card-label')).toBeVisible()
  await expect(plain_story_link.locator('.card-brand, .story-card-title, .carousel-caption')).toHaveCount(0)
  const private_file = body.locator('#captioned-private-file')
  const redacted_file = body.locator('#captioned-redacted-file')
  const private_brand = private_file.locator('.attachment-privacy-brand')
  const redacted_brand = redacted_file.locator('.attachment-privacy-brand-redacted')
  await expect(private_brand).toHaveText('机密附件')
  await expect(redacted_brand).toHaveText('机密附件删减版')
  for (const dark of [false, true]) {
    await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), dark)
    const brand_color = await story_link.locator('.card-brand').evaluate(element => getComputedStyle(element).backgroundColor)
    expect(brand_color).not.toBe('rgba(0, 0, 0, 0)')
    const default_color = dark ? 'rgb(203, 213, 225)' : 'rgb(51, 65, 85)'
    expect(brand_color).not.toBe(default_color)
    for (const [card, color] of [
      [story, brand_color],
      [body.locator('#captioned-file'), default_color],
      [plain_story_link, default_color],
      [private_file, await private_brand.evaluate(element => getComputedStyle(element).color)],
      [redacted_file, await redacted_brand.evaluate(element => getComputedStyle(element).color)],
    ] as const) {
      await expect(card).toHaveCSS('border-bottom-width', '4px')
      await expect(card).toHaveCSS('border-bottom-style', 'solid')
      await expect(card).toHaveCSS('border-bottom-color', color)
    }
    await expect(body.locator('#captioned-missing-file')).toHaveCSS('border-bottom-width', '0px')
  }
  await caption_link.click()
  await expect(page).toHaveURL(/#captioned-file$/u)
})

test('STML draft and HTML previews keep the same image and permission fallback layout', async ({ page }, info) => {
  test.skip(! info.config.metadata.productionCss, 'Run with tests/css-production.config.ts')
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="90"><rect width="180" height="90" fill="#529967"/></svg>'
  await page.route('https://example.test/parity/ok.png', route => route.fulfill({ contentType: 'image/svg+xml', body: svg }))
  await page.route('https://example.test/parity/fail.png', route => route.fulfill({ status: 404, body: '' }))

  for (const width of [420, 960]) {
    for (const theme of ['light', 'dark']) {
      await page.setViewportSize({ width, height: 1100 })
      await page.goto('/html-preview-parity')
      await ready(page)
      await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), theme === 'dark')
      const root = page.getByTestId('preview-parity')
      async function capture() {
        const frames = root.locator('.carousel-item-captioned .img-frame')
        await expect(frames).toHaveCount(4)
        await expect(root.locator('blockquote .img-frame[data-image-loaded]')).toHaveCount(1)
        await expect(root.locator('.img-frame[data-image-loaded]')).toHaveCount(1)
        await expect(root.locator('.img-frame[data-image-error]')).toHaveCount(2)
        await expect(root.locator('.carousel-caption')).toHaveText(['成功图注', '加载失败图注', '无效图注', '公开图注'])
        await expect(root.locator('.content-placeholder-denied')).toHaveCount(3)
        await expect(root.locator('img')).toHaveCount(2)
        await expect(root).not.toContainText('机密原文')
        for (const frame of await frames.all())
          await expect(frame).toHaveCSS('overflow', 'hidden')
        // The load/error marker is set before the image frame finishes resizing.
        await root.locator('.img-frame').evaluateAll(async (frames) => {
          await document.fonts.ready
          await Promise.allSettled(frames.flatMap(frame => frame.getAnimations().map(animation => animation.finished)))
          await new Promise(resolve => requestAnimationFrame(resolve))
        })
        return root.locator('.carousel-item, .img-frame, .carousel-caption, .content-placeholder').evaluateAll((elements) => {
          const top = elements[0]!.closest('.story-body')!.getBoundingClientRect()
          return elements.map((element) => {
            const rect = element.getBoundingClientRect()
            const style = getComputedStyle(element)
            return {
              className: [... element.classList].sort().join(' '),
              x: rect.x - top.x,
              y: rect.y - top.y,
              width: rect.width,
              height: rect.height,
              color: style.color,
              background: style.backgroundColor,
              radius: style.borderRadius,
            }
          })
        })
      }
      const baseline = await capture()
      await info.attach(`stml-${theme}-${width}`, { body: await root.screenshot({ animations: 'disabled' }), contentType: 'image/png' })
      await page.getByTestId('use-html').click()
      expect(await capture()).toEqual(baseline)
      await info.attach(`html-${theme}-${width}`, { body: await root.screenshot({ animations: 'disabled' }), contentType: 'image/png' })
    }
  }
})

test('HTML iframe cards keep the same 16:9 frame with a centered unavailable placeholder', async ({ page }, info) => {
  test.skip(! info.config.metadata.productionCss, 'Run with tests/css-production.config.ts')
  const release = Promise.withResolvers<void>()
  await page.route('https://player.bilibili.com/player.html?e2e=iframe', async (route) => {
    await release.promise
    await route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Player fixture</title>' })
  })
  const root = page.getByTestId('preview-parity').locator('.story-body')
  const invalid = root.locator('.carousel-item').filter({ hasText: '不可用图注' })
  const playable = root.locator('.carousel-item').filter({ hasText: '视频图注' })
  const fallback = invalid.getByRole('img', { name: '渲染失败：嵌入内容不可用', exact: true })
  const brand = playable.locator('.card-brand')
  const wordmark = brand.locator('svg.card-brand-logo path').first()
  const frame = playable.locator('.iframe-frame')
  const player = frame.locator('iframe')
  const measure_player = () => player.evaluate((iframe) => {
    const { width, height } = iframe.getBoundingClientRect()
    return { width, height }
  })
  let loading_geometry
  try {
    await page.setViewportSize({ width: 960, height: 1000 })
    await page.goto('/html-preview-parity?fixture=iframe', { waitUntil: 'domcontentloaded' })
    await ready(page)
    await expect(fallback).toBeVisible()
    await expect(invalid.locator('iframe, [aria-busy]')).toHaveCount(0)
    await expect(invalid.locator('.card-brand')).toHaveCount(0)
    await expect(playable.getByRole('link')).toHaveCount(1)
    await expect(playable.getByRole('link', { name: '播放说明' })).toHaveAttribute('href', '#player-notes')
    await expect(brand.locator('.card-brand-out')).toHaveCount(0)
    await expect(brand).toHaveCSS('background-color', 'rgb(251, 114, 153)')
    await expect(brand).toHaveCSS('color', 'rgb(255, 255, 255)')
    await expect.poll(() => wordmark.evaluate(logo => (logo as SVGGraphicsElement).getBBox().width)).toBeGreaterThan(0)
    await expect(frame).toHaveAttribute('aria-busy', 'true')
    await expect(frame.locator('.image-loading-mask')).toBeVisible()
    loading_geometry = await measure_player()
    expect(loading_geometry.width / loading_geometry.height).toBeCloseTo(16 / 9, 2)
  }
  finally {
    release.resolve()
  }
  await expect(player).toHaveCSS('opacity', '1')
  expect(await measure_player()).toEqual(loading_geometry)
  await page.evaluate(() => document.fonts.ready)
  await playable.scrollIntoViewIfNeeded()
  expect(await playable.evaluate((card) => {
    const frame = card.querySelector('iframe')!
    const caption = card.querySelector('.carousel-caption')!
    const caption_link = caption.querySelector('a')!
    const center_target = (element: Element) => {
      const { x, y, width, height } = element.getBoundingClientRect()
      return document.elementFromPoint(x + width / 2, y + height / 2)
    }
    const { right, top, height } = caption.getBoundingClientRect()
    return {
      player: center_target(frame) === frame,
      caption_link: center_target(caption_link)?.closest('a') === caption_link,
      caption_surface: document.elementFromPoint(right - 4, top + height / 2) === caption,
    }
  })).toEqual({ player: true, caption_link: true, caption_surface: true })

  for (const width of [960, 320]) {
    await page.setViewportSize({ width, height: 1000 })
    const unavailable = await fallback.evaluate((element) => {
      const rect = element.getBoundingClientRect()
      const card = element.closest('.carousel-item')!
      const caption = card.querySelector('.carousel-caption')!.getBoundingClientRect()
      const icon = element.querySelector('.iconify')!.getBoundingClientRect()
      const text = element.querySelector('.content-placeholder-text')!.getBoundingClientRect()
      return {
        width: rect.width,
        height: rect.height,
        caption_width: caption.width,
        caption_left: caption.left - rect.left,
        caption_gap: caption.top - rect.bottom,
        icon_to_text_gap: text.top - icon.bottom,
        center_x: (Math.min(icon.left, text.left) + Math.max(icon.right, text.right) - rect.left - rect.right) / 2,
        center_y: (Math.min(icon.top, text.top) + Math.max(icon.bottom, text.bottom) - rect.top - rect.bottom) / 2,
      }
    })
    const geometry = await measure_player()
    const brand_width = await brand.evaluate(element => element.getBoundingClientRect().width)
    const wordmark_height_em = await wordmark.evaluate(path => path.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(path).fontSize))
    expect(geometry.width / geometry.height).toBeCloseTo(16 / 9, 2)
    expect(brand_width).toBeCloseTo(geometry.width, 0)
    expect(wordmark_height_em).toBeCloseTo(1, 1)
    expect(unavailable.width).toBeCloseTo(geometry.width, 0)
    expect(unavailable.height).toBeCloseTo(geometry.height, 0)
    expect(unavailable.caption_width).toBeCloseTo(unavailable.width, 0)
    expect(unavailable.caption_left).toBeCloseTo(0, 0)
    expect(unavailable.caption_gap).toBeCloseTo(0, 0)
    expect(unavailable.icon_to_text_gap).toBeGreaterThanOrEqual(0)
    expect(unavailable.center_x).toBeCloseTo(0, 0)
    expect(unavailable.center_y).toBeCloseTo(0, 0)
  }
})

for (const renderer of ['draft', 'html']) {
  test(`${renderer} story reference covers retain their dimensions when the image request fails`, async ({ page }, info) => {
    test.skip(! info.config.metadata.productionCss, 'Run with tests/css-production.config.ts')
    await page.setViewportSize({ width: 760, height: 1700 })
    const release = Promise.withResolvers<void>()
    const cover_ratios = [9 / 16, 2 / 5, 5 / 2, 3 / 4]
    const requests = new Set<string>()
    await page.route('https://example.test/parity/story-*.png', async (route) => {
      requests.add(route.request().url())
      await release.promise
      await route.fulfill({ status: 404, headers: { 'Cache-Control': 'no-store' }, body: '' })
    })

    try {
      await page.goto(`/html-preview-parity?fixture=story-cover&renderer=${renderer}`, { waitUntil: 'domcontentloaded' })
      await ready(page)
      await page.evaluate(() => document.fonts.ready)
      const body = page.getByTestId('preview-parity').locator('.story-body')
      const cards = body.locator('.story-card')
      const frames = cards.locator('.story-card-cover > .img-frame')
      const failures = frames.getByRole('img', { name: '图片加载失败' })
      await expect.poll(() => requests.size).toBe(cover_ratios.length)
      await expect(cards).toHaveCount(cover_ratios.length)
      await expect(body.locator('.story-card .img-frame[aria-busy="true"]')).toHaveCount(cover_ratios.length)
      await expect(frames.locator('.image-lqip')).toHaveCount(3)

      const measure = () => cards.evaluateAll(elements => elements.map((card) => {
        const card_box = card.getBoundingClientRect()
        const cover = card.querySelector('.img-frame')!.getBoundingClientRect()
        const title = card.querySelector('.story-card-title')!.getBoundingClientRect()
        return {
          card_width: card_box.width,
          card_height: card_box.height,
          cover_width: cover.width,
          cover_height: cover.height,
          title_offset: title.top - card_box.top,
        }
      }))
      async function expect_geometry(width: number) {
        const geometry = await measure()
        expect(geometry).toHaveLength(cover_ratios.length)
        geometry.forEach(({ card_width, cover_width, cover_height }, index) => {
          expect(card_width).toBeCloseTo(width, 1)
          expect(cover_width).toBeCloseTo(width, 1)
          expect(cover_height).toBeCloseTo(Math.min(width * cover_ratios[index]!, 256), 1)
        })
        return geometry
      }

      await expect(cards.first().locator('.story-card-cover')).toHaveCSS('border-top-left-radius', '0px')
      const before = await expect_geometry(384)
      release.resolve()
      await expect(body.locator('.story-card .img-frame[data-image-error]')).toHaveCount(cover_ratios.length)
      await expect(body.locator('.story-card .img-frame[aria-busy]')).toHaveCount(0)
      expect(await measure()).toEqual(before)
      await expect(failures).toHaveCount(cover_ratios.length)
      await expect.poll(() => failures.evaluateAll(elements => elements.every(element => getComputedStyle(element).opacity === '1'))).toBe(true)
      expect(await measure()).toEqual(before)

      await page.setViewportSize({ width: 270, height: 1700 })
      const narrow_width = await body.evaluate(element => element.getBoundingClientRect().width)
      expect(narrow_width).toBeLessThan(256)
      await expect_geometry(narrow_width)
      for (let index = 0; index < cover_ratios.length; index ++) {
        await expect(frames.nth(index).locator(':scope > img')).toBeHidden()
        const bounds = await failures.nth(index).evaluate((fallback) => {
          const frame = fallback.parentElement!.getBoundingClientRect()
          const icon = fallback.firstElementChild!.getBoundingClientRect()
          return {
            width: icon.width,
            height: icon.height,
            horizontal_offset: (icon.left + icon.right - frame.left - frame.right) / 2,
            vertical_offset: (icon.top + icon.bottom - frame.top - frame.bottom) / 2,
          }
        })
        expect(bounds.width).toBeGreaterThan(0)
        expect(bounds.height).toBeGreaterThan(0)
        expect(bounds.horizontal_offset).toBeCloseTo(0, 0)
        expect(bounds.vertical_offset).toBeCloseTo(0, 0)
      }
    }
    finally {
      release.resolve()
    }
  })
}
