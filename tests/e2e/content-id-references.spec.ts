import type { DraftResult } from '@shared/types/content-draft'
import { randomUUID } from 'node:crypto'
import { expect } from '@playwright/test'
import { content_mutation, content_query, create_story, draft_timeout, expect_reference_path, html_document, login, place_editor_caret, ready_to_interact, test } from '../support/e2e-browser'

test('story editor saves an invalid reference, blocks publication and follows a rename after undo', async ({ page, context, browser }) => {
  test.setTimeout(180_000)
  await login(page, undefined, undefined, ready_to_interact)
  const target = await create_story(page, undefined, undefined, ready_to_interact)
  const targetTitle = target.title
  await page.goto('/story/new/edit')
  await ready_to_interact(page)
  const editor = page.getByRole('textbox', { name: '档案 STML 编辑器', exact: true })
  await expect(editor).toBeEditable({ timeout: draft_timeout })
  const draftId = /draft-([a-f\d]{32})/u.exec(page.url())![1]!
  const cloud = async () => (await content_mutation<DraftResult>(page, 'getDraft', { id: draftId })).snapshot!
  const title = `有引用的档案${randomUUID().slice(0, 8)}`
  const code = (address: string) => html_document(title, `<p>隔离浏览器验证</p>\n\n<content-card src="${address}" />`)
  const unknown = 'story-id://999999999'
  await editor.fill(code(unknown))
  const source = editor.locator('.cm-reference.cm-reference-story')
  await place_editor_caret(source, unknown)
  await page.keyboard.press('Alt+/')
  const option = page.getByRole('option', { name: targetTitle })
  await expect(option).toBeVisible()
  await option.click()
  const address = `story-id://${target.id}`
  await expect(source).toHaveText(address)
  await expect(page.getByRole('option')).toHaveCount(0)
  await expect_reference_path(source, `story://${targetTitle}`)
  await expect.poll(async () => (await cloud()).source).toBe(code(address))
  const saved = (await cloud()).source
  await place_editor_caret(source, address)

  const cdp = await context.newCDPSession(page)
  await cdp.send('Input.imeSetComposition', { text: '错', selectionStart: 1, selectionEnd: 1 })
  await cdp.send('Input.insertText', { text: '错' })
  await expect(source).toContainText('错')
  await expect(editor.locator('.cm-reference.cm-reference-issue')).toHaveCount(1)
  await expect(page.getByRole('button', { name: '首次发布', exact: true })).toBeDisabled()
  await expect.poll(async () => (await cloud()).source).toBe(code(`${address}错`))
  await page.keyboard.press('Control+z')
  await expect(source).toHaveText(address)
  await expect(page.getByRole('button', { name: '首次发布', exact: true })).toBeEnabled()
  await page.keyboard.press(process.platform === 'win32' ? 'Control+y' : process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+Shift+z')
  await expect(editor).toContainText('错')
  await expect(editor.locator('.cm-reference.cm-reference-issue')).toHaveCount(1)
  await page.keyboard.press('Control+z')
  await expect(source).toHaveText(address)
  await expect(page.getByRole('button', { name: '首次发布', exact: true })).toBeEnabled()
  await expect.poll(async () => (await cloud()).source).toBe(saved)
  await cdp.detach()

  const actorContext = await browser.newContext({ storageState: await context.storageState(), baseURL: new URL(page.url()).origin })
  try {
    const actor = await actorContext.newPage()
    await actor.goto(`/story/${target.id}/edit`)
    await ready_to_interact(actor)
    const renamed = `${targetTitle}已改名`
    await actor.getByRole('textbox', { name: '档案 STML 编辑器', exact: true }).fill(html_document(renamed, '<p>更名</p>'))
    await actor.getByRole('button', { name: '发布', exact: true }).click()
    await expect.poll(async () => (await content_query<{ title: string }>(actor, 'getStoryBody', { id: Number(target.id) })).title).toBe(renamed)
    await page.bringToFront()
    await page.getByRole('button', { name: '首次发布', exact: true }).focus()
    await expect(source).toHaveText(address)
    await expect_reference_path(source, `story://${renamed}`)
    expect((await cloud()).source).toBe(saved)
    await page.getByRole('button', { name: '首次发布', exact: true }).click()
    await expect(page).toHaveURL(/\/story\/\d+\/edit$/, { timeout: draft_timeout })
    await page.goto(page.url().replace(/\/edit$/, ''))
    await expect(page.locator('.story-body').getByRole('link', { name: renamed })).toHaveAttribute('href', `/story/${target.id}`)
  }
  finally {
    await actorContext.close()
  }
})
