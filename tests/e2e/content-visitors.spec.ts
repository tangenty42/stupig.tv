import { expect } from '@playwright/test'
import { create_story, login, logout, test } from '../support/e2e-browser'

test('anonymous reloads count once and visitor failures leave the story readable', async ({ page }) => {
  await login(page)
  const { id } = await create_story(page, '<p>Independent story body</p>')
  await logout(page)
  const total = page.locator('.story-visitors p')
  await page.goto(`/content/${id}`)
  await expect(total).toHaveText('访客数1')
  await page.reload()
  await expect(total).toHaveText('访客数1')
  await page.route('**/*recordStoryVisit*', route => route.abort())
  const failed = page.waitForEvent('requestfailed', request => request.url().includes('recordStoryVisit'))
  await page.reload()
  await failed
  await expect(page.locator('.story-body')).toContainText('Independent story body')
})
