import type { DraftResult } from '@shared/types/content-draft'
import { expect } from '@playwright/test'
import { draft_source_format } from '@shared/content-draft'
import { content_mutation, content_query, create_story, draft_timeout, editor_text, html_document, login, ready, test } from '../support/e2e-browser'

test('discards new drafts by deleting them while existing story drafts reset to main', async ({ page }) => {
  test.setTimeout(180_000)
  await login(page)
  const story = await create_story(page)
  const editor = page.getByRole('textbox', { name: '档案 STML 编辑器', exact: true })
  const edited = html_document(story.title, '<p>discard this unpublished modification</p>')
  await editor.fill(edited)
  await expect.poll(async () => (await content_mutation<DraftResult>(page, 'getDraft', { story_id: Number(story.id) })).snapshot!.source).toBe(edited)
  await expect(page.getByRole('button', { name: '删除', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '舍弃草稿', exact: true }).click()
  await expect(page.getByText('确定要舍弃草稿吗？', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '确定', exact: true }).click()
  await expect.poll(() => editor_text(page)).toContain('E2E initial body')
  expect(JSON.stringify(await content_query(page, 'getStoryBody', { id: Number(story.id) }))).toContain('E2E initial body')

  await page.goto('/story/new/edit')
  await ready(page)
  await expect(page).toHaveURL(/\/story\/draft-[a-f0-9]{32}\/edit$/, { timeout: draft_timeout })
  await expect(editor).toBeEditable({ timeout: draft_timeout })
  const draft_id = /draft-([a-f0-9]{32})/.exec(page.url())![1]!
  expect((await content_mutation<DraftResult>(page, 'getDraft', { id: draft_id })).snapshot!.story_id).toBeNull()
  await expect(page.getByRole('button', { name: '删除', exact: true })).toHaveCount(0)
  const discard = page.getByRole('button', { name: '舍弃草稿', exact: true })
  await expect(discard).toBeVisible()
  await discard.click()
  await expect(page.getByText('确定要舍弃草稿吗？', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '取消', exact: true }).click()
  expect((await content_mutation<DraftResult>(page, 'getDraft', { id: draft_id })).snapshot!.id).toBe(draft_id)
  await discard.click()
  await expect(page.getByText('确定要舍弃草稿吗？', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '确定', exact: true }).click()
  await expect(page).toHaveURL(/\/story$/)
  const response = await page.request.post('/api/trpc/content.getDraft', { data: { source_format: draft_source_format, id: draft_id } })
  expect(response.status()).toBe(404)
  await page.getByRole('button', { name: '未发布草稿', exact: true }).click()
  await expect(page.locator(`a[href="/story/draft-${draft_id}/edit"]`)).toHaveCount(0)
  expect(JSON.stringify(await content_query(page, 'getStoryBody', { id: Number(story.id) }))).toContain('E2E initial body')
})
