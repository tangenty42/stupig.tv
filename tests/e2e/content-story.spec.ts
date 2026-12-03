import { expect } from '@playwright/test'
import { create_story, html_document, login, ready, test } from '../support/e2e-browser'

test('creates, edits and reloads a real persisted story', async ({ page }) => {
  await login(page)
  const { id, title } = await create_story(page)
  await page.goto(`/content/${id}/edit`)
  await ready(page)
  await page.getByRole('textbox', { name: '档案 STML 编辑器', exact: true }).fill(html_document(title, '<p>E2E saved after editing</p>'))
  await page.getByRole('button', { name: '发布', exact: true }).click()
  await expect(page.getByText('档案已发布', { exact: true })).toBeVisible()
  await page.goto(`/content/${id}`)
  await expect(page.getByText('E2E saved after editing', { exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByText('E2E saved after editing', { exact: true })).toBeVisible()
})
