import { randomUUID } from 'node:crypto'
import { expect } from '@playwright/test'
import { content_query, create_story, draft_timeout, editor_text, html_document, login, ready, test } from '../support/e2e-browser'

test('a new unsaved story follows a global title rename before creation', async ({ page, context, browser }) => {
  await login(page)
  const target = await create_story(page)
  const replacement = `${target.title}New`
  const new_title = `E2EDraft${randomUUID().slice(0, 8)}`
  await page.goto('/content/new/edit')
  await ready(page)
  const editor = page.getByRole('textbox', { name: '档案 STML 编辑器', exact: true })
  await editor.fill(html_document(new_title, `<p><link-card src="content://${target.title.toUpperCase()}#top">draft</link-card></p>`))
  const actor_context = await browser.newContext({ storageState: await context.storageState(), baseURL: new URL(page.url()).origin })
  try {
    const actor = await actor_context.newPage()
    await actor.goto(`/content/${target.id}/edit`)
    await ready(actor)
    await actor.getByRole('textbox', { name: '档案 STML 编辑器', exact: true }).fill(html_document(replacement, '<p>renamed</p>'))
    await actor.getByRole('button', { name: '发布', exact: true }).click()
    await expect.poll(async () => (await content_query<{ title: string }>(actor, 'getStoryBody', { id: Number(target.id) })).title, { timeout: draft_timeout }).toBe(replacement)
    await page.bringToFront()
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(() => editor_text(page)).toContain(`content://${replacement}#top`)
    await expect(editor).toBeEditable()
    await page.getByRole('button', { name: '首次发布', exact: true }).click()
    await expect(page).toHaveURL(/\/content\/\d+\/edit$/, { timeout: draft_timeout })
    await expect.poll(() => editor_text(page)).toContain(`content://${replacement}#top`)
  }
  finally {
    await actor_context.close()
  }
})
