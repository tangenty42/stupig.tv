import { expect } from '@playwright/test'
import { test } from '../support/e2e-browser'

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') })
  await page.clock.pauseAt(new Date('2026-01-01T00:00:01Z'))
  await page.route('**/*', route => route.request().resourceType() === 'script'
    ? route.fulfill({ contentType: 'application/javascript', body: '' })
    : route.continue())
  await page.goto('/contact')
})

test('the first-paint cover fades on the next frame even if hydration holds the main thread', async ({ page }) => {
  const mask = page.locator('#app-loading-mask')
  await page.evaluate(() => {
    const app = window as unknown as { __hide_app_loading_mask: () => void }
    app.__hide_app_loading_mask()
    app.__hide_app_loading_mask()
  })
  // No rendering opportunity until after the former wall-clock removal deadline.
  await page.clock.fastForward(750)
  const middle = await mask.evaluate((element) => {
    const fade = element.getAnimations().find(animation => ! (animation instanceof CSSAnimation))!
    fade.pause()
    fade.currentTime = 250
    const opacity = Number(getComputedStyle(element).opacity)
    fade.finish()
    return opacity
  })
  expect(middle).toBeGreaterThan(0.35)
  expect(middle).toBeLessThan(0.55)
  await expect(mask).toHaveCount(0)
})

test('the first-paint cover eventually releases the page when hydration never starts', async ({ page }) => {
  const mask = page.locator('#app-loading-mask')
  await expect(mask).toBeVisible()
  await page.clock.runFor(14_999)
  await expect(mask).toBeVisible()
  await page.clock.runFor(1_001)
  await expect(mask).toHaveCount(0)
})
