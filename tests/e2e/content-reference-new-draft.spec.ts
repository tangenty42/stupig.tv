import type { DraftResult } from '@shared/types/content-draft'
import { randomUUID } from 'node:crypto'
import { expect } from '@playwright/test'
import { content_mutation, content_query, create_story, draft_timeout, expect_reference_path, html_document, login, ready, test } from '../support/e2e-browser'

test('a new unsaved story follows a global title rename before creation', async ({ page, context, browser }) => {
  await login(page)
  const target = await create_story(page)
  const replacement = `${target.title}New`
  const new_title = `E2EDraft${randomUUID().slice(0, 8)}`
  await page.goto('/story/new/edit')
  await ready(page)
  const editor = page.getByRole('textbox', { name: '档案 STML 编辑器', exact: true })
  await editor.fill(html_document(new_title, `<p><link-card src="story://${target.title.toUpperCase()}#top">draft</link-card></p>`))
  const draft = /draft-([a-f\d]{32})/u.exec(page.url())![1]!
  await expect.poll(async () => (await content_mutation<DraftResult>(page, 'getDraft', { id: draft })).snapshot?.source).toContain(`story-id://${target.id}#top`)
  const actor_context = await browser.newContext({ storageState: await context.storageState(), baseURL: new URL(page.url()).origin })
  try {
    const actor = await actor_context.newPage()
    await actor.goto(`/story/${target.id}/edit`)
    await ready(actor)
    await actor.getByRole('textbox', { name: '档案 STML 编辑器', exact: true }).fill(html_document(replacement, '<p>renamed</p>'))
    await actor.getByRole('button', { name: '发布', exact: true }).click()
    await expect.poll(async () => (await content_query<{ title: string }>(actor, 'getStoryBody', { id: Number(target.id) })).title, { timeout: draft_timeout }).toBe(replacement)
    await page.bringToFront()
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    const reference = editor.locator('.cm-reference-story')
    await expect(reference).toHaveText(`story-id://${target.id}#top`)
    await expect_reference_path(reference, `story://${replacement}#top`)
    await expect(editor).toBeEditable()
    await page.getByRole('button', { name: '首次发布', exact: true }).click()
    await expect(page).toHaveURL(/\/story\/\d+\/edit$/, { timeout: draft_timeout })
    await expect(reference).toHaveText(`story-id://${target.id}#top`)
    await expect_reference_path(reference, `story://${replacement}#top`)
  }
  finally {
    await actor_context.close()
  }
})
