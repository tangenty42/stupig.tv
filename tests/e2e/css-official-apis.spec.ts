import type { Locator, Page } from '@playwright/test'
import type { Mode, Output } from '../support/css-official-apis'
import { expect, test } from '@playwright/test'
import { style_root_id } from '../../config/ui-style'
import { build_css_official_fixture, modes } from '../support/css-official-apis'

let fixture: Awaited<ReturnType<typeof build_css_official_fixture>>

test.beforeAll(async () => {
  fixture = await build_css_official_fixture()
})

async function mount_probe(page: Page, mode: Mode | 'application', output: Output) {
  const application = mode === 'application'
  await page.route('**/*', route => route.abort())
  await page.setContent(`<!doctype html><html><head></head><body id="${application ? style_root_id : 'css-app'}"${application ? ' data-theme="application"' : ''}><div id="__nuxt"></div></body></html>`)
  await page.addStyleTag({ content: fixture.styles[mode][output].global })
  await page.addStyleTag({ content: fixture.styles[mode][output].overrides })
  if (! application)
    await page.addStyleTag({ content: '#id-conflict#id-conflict { color: rgb(1, 2, 3) } .importance-probe { color: rgb(7, 8, 9) !important }' })
  await page.addScriptTag({ type: 'module', content: fixture.script })
  await page.waitForFunction(() => window.__CSS_OFFICIAL_API_PROBE__?.ready)
}

test('story grammar highlights Setext headings and extended tables in both themes after editing', async ({ page }) => {
  await mount_probe(page, 'application', 'minified')
  const source = '---\ntitle: 元数据\ntime: 2026/11/02\n---\n\n下划线标题\n===\n\n| 表头 | 文件 |\n| --- | --- |\n| 合并 ||\n[表格说明]\n\n正文'
  await page.evaluate(source => window.__CSS_OFFICIAL_API_PROBE__.set_markdown(source), source)
  const editor = page.locator('#project-editor .cm-editor')
  const lines = editor.locator('.cm-line')
  const heading = lines.filter({ hasText: '下划线标题' }).locator('span').first()
  const header = lines.filter({ hasText: '表头' }).locator('span').filter({ hasText: '表头' })
  const body = lines.filter({ hasText: '正文' })
  const text_colors = () => Promise.all([editor, heading].map(locator => locator.evaluate(node => getComputedStyle(node).color)))
  const font_weight = (locator: Locator) => locator.evaluate(node => Number(getComputedStyle(node).fontWeight))
  const light_colors = await text_colors()
  for (const dark of [false, true]) {
    await page.evaluate(dark => window.__CSS_OFFICIAL_API_PROBE__.set_dark(dark), dark)
    const body_weight = await font_weight(body)
    await expect.poll(() => font_weight(heading)).toBeGreaterThan(body_weight)
    await expect.poll(() => font_weight(header)).toBeGreaterThan(body_weight)
    await expect(lines.filter({ hasText: '元数据' })).toHaveText('title: 元数据')
  }
  const [dark_text, dark_heading] = await text_colors()
  expect(dark_text).not.toBe(light_colors[0])
  expect(dark_heading).not.toBe(light_colors[1])

  const style_counts = () => page.evaluate(() => ({
    elements: document.querySelectorAll('style').length,
    rules: Array.from(document.styleSheets).reduce((sum, sheet) => sum + sheet.cssRules.length, 0),
  }))
  const warmed_styles = await style_counts()
  await page.evaluate(async () => {
    for (let i = 0; i < 20; i ++)
      await window.__CSS_OFFICIAL_API_PROBE__.set_dark(i % 2 === 0)
  })
  await expect.poll(text_colors).toEqual(light_colors)
  expect(await style_counts()).toEqual(warmed_styles)

  await page.evaluate(source => window.__CSS_OFFICIAL_API_PROBE__.set_markdown(source.replace('\n===', '\n普通文本')), source)
  await expect(lines.filter({ hasText: '下划线标题' })).toHaveText('下划线标题')
  await expect(lines.filter({ hasText: '下划线标题' }).locator('span')).toHaveCount(0)
})

for (const mode of modes) {
  for (const output of ['postcss', 'minified'] as const) {
    test(`${mode} / ${output}: official APIs and cascade boundaries`, async ({ page, browser }, test_info) => {
      const errors: string[] = []
      page.on('pageerror', error => errors.push(error.message))
      await mount_probe(page, mode, output)

      // Both a global preset and a per-instance dt survive real runtime style
      // generation; unrelated legacy variable overrides remain in the fixture.
      await expect(page.locator('#preset-input')).toHaveCSS('border-radius', '12px')
      await expect(page.locator('#scoped-input')).toHaveCSS('border-radius', '24px')
      await page.evaluate(() => window.__CSS_OFFICIAL_API_PROBE__.set_input_radius('16px'))
      await expect(page.locator('#preset-input')).toHaveCSS('border-radius', '16px')
      await expect(page.locator('#scoped-input')).toHaveCSS('border-radius', '24px')

      // The migrated application CSS must allow a preset to own this token.
      await expect(page.locator('#preset-button')).toHaveCSS('border-radius', '12px')

      const boosted = mode !== 'original'
      const button = page.locator('#utility-button')
      if (boosted) {
        await expect(button).toHaveCSS('padding-left', '0px')
        await expect(button).toHaveCSS('border-radius', '0px')
      }
      else {
        await expect(button).not.toHaveCSS('padding-left', '0px')
        await expect(button).not.toHaveCSS('border-radius', '0px')
      }
      await expect(button).toHaveCSS('width', mode === 'all-important' ? '32px' : '123px')
      await expect(button.locator('.p-button-label')).toHaveCSS('font-weight', '800')
      await expect(button.locator('.p-button-label')).toHaveCSS('letter-spacing', '1.6px')
      const variant = page.locator('#variant-button')
      if (boosted) {
        await expect(variant).toHaveCSS('background-color', 'rgb(244, 242, 233)')
        await expect(variant).toHaveCSS('padding-left', '8px')
        await variant.hover()
        await expect(variant).toHaveCSS('background-color', 'rgb(221, 232, 234)')
        await page.mouse.move(0, 0)
        await page.setViewportSize({ width: 500, height: 800 })
        await expect(variant).toHaveCSS('padding-left', '0px')
        await page.setViewportSize({ width: 1280, height: 800 })
        await expect(variant).toHaveCSS('padding-left', '8px')
      }

      await page.locator('#open-dialog').click()
      const dialog = page.locator('#probe-dialog')
      await expect(dialog).toBeVisible()
      expect(await dialog.evaluate(node => node.closest('#__nuxt') === null && node.closest('body')?.id === 'css-app')).toBe(true)
      const covers_teleport = mode === 'body-root' || mode === 'all-important'
      if (covers_teleport)
        await expect(dialog).toHaveCSS('border-radius', '0px')
      else
        await expect(dialog).not.toHaveCSS('border-radius', '0px')
      await expect(dialog).toHaveCSS('width', mode === 'all-important' ? '256px' : '321px')
      const content = page.getByTestId('dialog-content')
      if (covers_teleport)
        await expect(content).toHaveCSS('padding-left', '16px')
      await page.evaluate(() => window.__CSS_OFFICIAL_API_PROBE__.set_compact(true))
      if (covers_teleport)
        await expect(content).toHaveCSS('padding-left', '0px')
      else
        await expect(content).not.toHaveCSS('padding-left', '0px')

      const editor_content = page.locator('#conflict-editor .cm-content')
      await expect(editor_content).toHaveCSS('color', boosted ? 'rgb(20, 126, 61)' : 'rgb(25, 50, 75)')
      // A deliberately late library stylesheet still loses to the ancestor-ID
      // strategy; the test only moves its own fixture's style elements.
      await page.evaluate(() => {
        for (const style of document.querySelectorAll('style[data-primevue-style-id]'))
          document.head.appendChild(style)
      })
      if (boosted)
        await expect(button).toHaveCSS('border-radius', '0px')
      if (covers_teleport)
        await expect(dialog).toHaveCSS('border-radius', '0px')
      await page.evaluate(() => window.__CSS_OFFICIAL_API_PROBE__.set_dark(true))
      if (boosted)
        await expect(variant).toHaveCSS('background-color', 'rgb(25, 37, 43)')

      await expect(page.locator('#id-conflict')).toHaveCSS('color', mode === 'all-important' ? 'rgb(20, 126, 61)' : 'rgb(1, 2, 3)')
      await expect(page.locator('#important-conflict')).toHaveCSS('color', 'rgb(7, 8, 9)')
      expect(errors).toEqual([])
      await test_info.attach('observations', { body: JSON.stringify({
        mode,
        output,
        browser: browser.version(),
        targets: fixture.targets,
        global_bytes: Buffer.byteLength(fixture.styles[mode][output].global),
        override_bytes: Buffer.byteLength(fixture.styles[mode][output].overrides),
        sample: await page.evaluate(() => ({
          button: getComputedStyle(document.querySelector('#utility-button')!).width,
          dialog: getComputedStyle(document.querySelector('#probe-dialog')!).width,
          body_root: document.body.id,
        })),
      }, null, 2), contentType: 'application/json' })
    })
  }
}

for (const output of ['postcss', 'minified'] as const) {
  test(`application / ${output}: local overrides survive preset and theme changes`, async ({ page }, test_info) => {
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await mount_probe(page, 'application', output)
    const preset_button = page.locator('#preset-button')
    const utility_button = page.locator('#utility-button')
    await page.evaluate(() => window.__CSS_OFFICIAL_API_PROBE__.set_button_radius('19px'))
    await expect(preset_button).toHaveCSS('border-radius', '19px')
    await expect(utility_button).toHaveCSS('border-radius', '0px')

    await page.locator('#open-dialog').click()
    const dialog = page.locator('#probe-dialog')
    const content = page.getByTestId('dialog-content')
    await expect(dialog).toBeVisible()
    expect(await dialog.evaluate(node => node.closest('#__nuxt') === null)).toBe(true)
    await expect(content).toHaveCSS('padding-left', '16px')
    await page.evaluate(() => window.__CSS_OFFICIAL_API_PROBE__.set_compact(true))
    await expect(content).toHaveCSS('padding-left', '0px')
    await expect(page.locator('#conflict-editor .cm-content')).toHaveCSS('color', 'rgb(20, 126, 61)')
    await page.evaluate(() => {
      for (const style of document.querySelectorAll('style[data-primevue-style-id]'))
        document.head.appendChild(style)
    })

    const variant = page.locator('#variant-button')
    await expect(variant).toHaveCSS('background-color', 'rgb(244, 242, 233)')
    await page.evaluate(() => window.__CSS_OFFICIAL_API_PROBE__.set_dark(true))
    await expect(variant).toHaveCSS('background-color', 'rgb(25, 37, 43)')
    await expect(preset_button).toHaveCSS('border-radius', '19px')
    await expect(utility_button).toHaveCSS('border-radius', '0px')
    await expect(content).toHaveCSS('padding-left', '0px')
    expect(errors).toEqual([])
    await test_info.attach('application-preview', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' })
  })
}
