import { expect } from '@playwright/test'
import { settings } from '@shared/settings'
import { login, ready_to_interact, test } from '../support/e2e-browser'

test('console filters, date panel and detail dialog fit narrow screens', async ({ page }) => {
  await login(page, undefined, undefined, ready_to_interact)
  const capture = async (name: string) => {
    await page.screenshot({ path: test.info().outputPath(`${name}.png`), animations: 'disabled', style: 'header.fixed { visibility: hidden }' })
    expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), name).toBeLessThanOrEqual(0)
  }
  for (const width of [1680, 1280, 360]) {
    await page.setViewportSize({ width, height: 800 })
    await page.context().addCookies([{ name: settings.app.client.colorMode.cookieName, value: width === 360 ? 'dark' : 'light', url: new URL(page.url()).origin }])
    await page.goto('/legal')
    await ready_to_interact(page)
    await expect(page.locator('a[href="/legal/cookies"]')).toBeVisible()
    await capture(`policies-${width}`)
    await page.goto('/admin?view=actions')
    await ready_to_interact(page)
    await expect(page.getByRole('button', { name: '查询', exact: true })).toBeEnabled()
    const views = page.getByLabel('控制台视图', { exact: true })
    const options = views.getByRole('button')
    await expect(options).toHaveText(['用户', '操作日志', '运行状态'])
    await expect(options.locator('.iconify:visible')).toHaveCount(3)
    if (width === 360) {
      for (const narrow of [320, 360]) {
        await page.setViewportSize({ width: narrow, height: 800 })
        await expect(options.locator('.iconify:visible')).toHaveCount(3)
        const layout = await views.evaluate((el) => {
          const header = el.closest('header')!.getBoundingClientRect()
          const buttons = Array.from(el.querySelectorAll('button'))
          const bounds = buttons.map(button => button.getBoundingClientRect())
          return {
            left: bounds[0]!.left - header.left,
            right: header.right - bounds.at(- 1)!.right,
            overflow: buttons.some(button => button.scrollWidth > button.clientWidth),
          }
        })
        expect(Math.abs(layout.left)).toBeLessThan(1)
        expect(Math.abs(layout.right)).toBeLessThan(1)
        expect(layout.overflow).toBe(false)
      }
    }
    await capture(`actions-${width}`)
    const table = page.getByRole('table', { name: '操作记录' })
    await expect(table.getByRole('columnheader')).toHaveText(['操作', '主体', '时间'])
    await table.scrollIntoViewIfNeeded()
    await capture(`records-${width}`)
  }
  const from = page.getByLabel('开始时间', { exact: true })
  await from.click()
  const panel = page.locator('.p-datepicker-panel:visible')
  await expect(panel).toBeVisible()
  await capture('calendar')
  const box = await panel.boundingBox()
  expect.soft(box!.x).toBeGreaterThanOrEqual(0)
  expect.soft(box!.x + box!.width).toBeLessThanOrEqual(360)
  expect.soft(box!.y).toBeGreaterThanOrEqual(0)
  expect.soft(box!.y + box!.height).toBeLessThanOrEqual(800)
  const picker = page.getByRole('dialog', { name: '开始时间' })
  await picker.getByRole('button', { name: '确定' }).press('Tab')
  expect.soft(await picker.evaluate(el => el.contains(document.activeElement))).toBe(true)
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
  await expect.soft(from).toBeFocused({ timeout: 1500 })
  const records = page.getByRole('table', { name: '操作记录' }).locator('tbody tr')
  const details = records.first()
  const pending = Promise.withResolvers<void>()
  await page.route('**/api/trpc/**admin.actions.detail**', async (route) => {
    await pending.promise
    await route.continue()
  }, { times: 1 })
  const loading = details.getByRole('status', { name: '正在加载操作详情' })
  const height = await details.evaluate(row => row.getBoundingClientRect().height)
  try {
    await details.getByRole('rowheader').click()
    await expect(loading).toHaveCSS('opacity', '1')
    expect(await details.evaluate(row => row.getBoundingClientRect().height)).toBe(height)
    expect(await loading.evaluate((overlay) => {
      const row = overlay.closest('tr')!.getBoundingClientRect()
      const bounds = overlay.getBoundingClientRect()
      return (['left', 'right', 'top', 'bottom'] as const).every(side => Math.abs(row[side] - bounds[side]) < 2)
    })).toBe(true)
    await capture('loading-row')
    const scroller = page.getByRole('table', { name: '操作记录' }).locator('..')
    const spinnerOffset = () => loading.evaluate((overlay) => {
      const viewport = overlay.closest('table')!.parentElement!.getBoundingClientRect()
      return overlay.firstElementChild!.getBoundingClientRect().left - viewport.left
    })
    await expect.poll(spinnerOffset).toBeCloseTo(12, 0)
    await scroller.evaluate(el => el.scrollTo(el.scrollWidth, 0))
    await expect.poll(spinnerOffset).toBeCloseTo(12, 0)
    await scroller.evaluate(el => el.scrollTo(0, 0))
  }
  finally {
    pending.resolve()
  }
  const dialog = page.getByRole('dialog', { name: '操作详情' })
  await expect(dialog).toBeVisible()
  await expect(loading).toHaveCount(0)
  await page.keyboard.press('Tab')
  await capture('detail')
  expect.soft(await dialog.evaluate(el => el.contains(document.activeElement))).toBe(true)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(details).toBeFocused()
  await page.route('**/api/trpc/**admin.actions.detail**', route => route.abort(), { times: 1 })
  await details.getByRole('rowheader').click()
  await expect(details.getByRole('alert')).toContainText('读取详情失败')
  await details.getByRole('rowheader').click()
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  const operation = page.locator('#field-record_id')
  await operation.fill('OP #18446744073709551615')
  await operation.press('Enter')
  await expect(page.getByText(/没有匹配的操作记录/)).toBeVisible()
  await expect(details).toHaveCount(0)
  // Reuse the real response shape without triggering dozens of login attempts.
  let resume!: () => void
  const gate = new Promise<void>((resolve) => {
    resume = resolve
  })
  await page.route('**/api/trpc/**admin.actions.list**', async (route) => {
    const response = await route.fetch()
    const json = await response.json()
    const data = (Array.isArray(json) ? json[0] : json).result.data
    data.items = Array.from({ length: 10 }, (_, i) => ({ ... data.items[0], id: String(100 - i), denied_by: 'retired_rule_'.padEnd(48, 'x') }))
    data.summary[0].admitted = 10
    await gate
    await route.fulfill({ response, json })
  }, { times: 1 })
  const reset = page.getByRole('button', { name: '重置', exact: true })
  await reset.click()
  try {
    await expect(reset).toBeDisabled()
    await expect(page.getByText(/没有匹配的操作记录/)).toHaveCount(0)
  }
  finally {
    resume()
  }
  await expect(records).toHaveCount(10)
  await page.getByText('全部拒绝规则', { exact: true }).click()
  await page.getByRole('option', { name: /retired_rule_/ }).click()
  await capture('historical-rule')
})
