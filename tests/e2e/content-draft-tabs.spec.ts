import { expect } from '@playwright/test'
import { create_story, html_document, login, ready, set_page_visibility, test } from '../support/e2e-browser'

test('hands the latest unsaved draft between editor tabs', async ({ page, context }) => {
  await login(page)
  const { id, title } = await create_story(page)
  const first = page.getByRole('textbox', { name: '档案 STML 编辑器', exact: true })
  await expect(first).toBeEditable()
  await first.fill(html_document(title, '<p>first tab text</p>'))
  await set_page_visibility(page, 'hidden')

  const other = await context.newPage()
  await other.goto(`/content/${id}/edit`)
  await other.bringToFront()
  await ready(other)
  const second = other.getByRole('textbox', { name: '档案 STML 编辑器', exact: true })
  await expect(second).toBeEditable()
  await expect(first).not.toBeEditable()
  await expect.poll(async () => (await second.locator('.cm-line').allTextContents()).join('\n').trimEnd()).toBe(html_document(title, '<p>first tab text</p>').trimEnd())
  await expect(page.getByRole('dialog', { name: '恢复区', exact: true })).toHaveCount(0)
  await second.fill(html_document(title, '<p>second tab text</p>'))
  await set_page_visibility(other, 'hidden')

  await page.bringToFront()
  await set_page_visibility(page, 'visible')
  await expect(first).toBeEditable()
  await expect(second).not.toBeEditable()
  await expect.poll(async () => (await first.locator('.cm-line').allTextContents()).join('\n').trimEnd()).toBe(html_document(title, '<p>second tab text</p>').trimEnd())
  await expect(other.getByRole('dialog', { name: '恢复区', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '发布', exact: true }).click()
  await expect(page.getByText('档案已发布', { exact: true })).toBeVisible()
  await expect.poll(async () => (await second.locator('.cm-line').allTextContents()).join('\n').trimEnd()).toBe(html_document(title, '<p>second tab text</p>').trimEnd())
  await other.close()
})
