import type { DraftResult } from '@shared/types/content-draft'
import { expect } from '@playwright/test'
import { content_mutation, create_story, draft_timeout, html_document, login, ready, set_page_visibility, test } from '../support/e2e-browser'

test('restores editor focus and selection when returning to a draft', async ({ page }) => {
  await login(page)
  await page.goto('/story/new/edit')
  await ready(page)
  await expect(page).toHaveURL(/\/story\/draft-[a-f0-9]{32}\/edit$/, { timeout: draft_timeout })
  const edit_url = page.url()
  const editor = page.getByRole('textbox', { name: '档案 STML 编辑器', exact: true })
  await expect(editor).toBeEditable({ timeout: draft_timeout })
  await editor.fill(html_document('Focus', '<p>A beta Z</p>'))
  await expect(page.getByText('草稿已保存，尚未发布', { exact: true })).toBeVisible({ timeout: draft_timeout })

  await editor.locator('.cm-line').filter({ hasText: 'A beta Z' }).click()
  await editor.press('End')
  // Skip the closing tag, the last character and the space before it.
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowLeft')
  // Native selection moves before CodeMirror receives selectionchange. Do not
  // simulate hiding the tab between those two steps of the last keystroke.
  const selection = await page.evaluateHandle(() => {
    const observed = { text: '' }
    document.addEventListener('selectionchange', function changed() {
      observed.text = document.getSelection()?.toString() ?? ''
      if (observed.text === 'beta')
        document.removeEventListener('selectionchange', changed)
    })
    return observed
  })
  for (let i = 0; i < 'beta'.length; i += 1)
    await page.keyboard.press('Shift+ArrowLeft')
  await expect.poll(() => selection.jsonValue()).toEqual({ text: 'beta' })
  await selection.dispose()
  const selected_text = () => page.evaluate(() => document.getSelection()?.toString())
  await expect.poll(selected_text).toBe('beta')

  await set_page_visibility(page, 'hidden')
  await expect(editor).not.toBeEditable({ timeout: draft_timeout })
  await set_page_visibility(page, 'visible')
  await expect(editor).toBeEditable({ timeout: draft_timeout })
  await expect(editor).toBeFocused()
  await expect.poll(selected_text).toBe('beta')
  await page.keyboard.insertText('new')
  await expect(editor.locator('.cm-line').filter({ hasText: 'A new Z' })).toHaveText('<p>A new Z</p>')
  await expect(page.getByText('草稿已保存，尚未发布', { exact: true })).toBeVisible({ timeout: draft_timeout })

  await page.goto('/story')
  await ready(page)
  await page.goto(edit_url)
  await ready(page)
  await expect(editor).toBeEditable({ timeout: draft_timeout })
  await expect(editor).toBeFocused()
  await page.keyboard.insertText('er')
  await expect(editor.locator('.cm-line').filter({ hasText: 'A newer Z' })).toHaveText('<p>A newer Z</p>')

  await editor.press('Control+f')
  const search = page.getByRole('textbox', { name: '查找', exact: true })
  await expect(search).toBeFocused()
  await set_page_visibility(page, 'hidden')
  await expect(editor).not.toBeEditable({ timeout: draft_timeout })
  await set_page_visibility(page, 'visible')
  await expect(editor).toBeEditable({ timeout: draft_timeout })
  await expect(search).toBeFocused()
  await page.keyboard.insertText('needle')
  await expect(search).toHaveValue('needle')
})

test('restores per-draft editor layout and scroll after re-entry and reload', async ({ page }) => {
  test.setTimeout(180_000)
  await login(page)
  const story = await create_story(page)
  const editor = page.getByRole('textbox', { name: '档案 STML 编辑器', exact: true })
  const body = Array.from({ length: 140 }, (_, i) => `<p>Paragraph ${i}: presentation state does not contain this private draft text.</p>`).join('\n\n')
  await editor.fill(html_document(story.title, body))
  await expect.poll(async () => (await content_mutation<DraftResult>(page, 'getDraft', { story_id: Number(story.id) })).snapshot!.source).toContain('Paragraph 139')
  await page.getByRole('button', { name: '全屏编辑', exact: true }).click()
  await page.getByRole('button', { name: '微服私访', exact: true }).click()
  const divider = page.locator('.editor-divider').last()
  const bounds = (await divider.boundingBox())!
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 60)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width / 2 + 80, bounds.y + 60)
  await page.mouse.up()
  const scroller = page.locator('.editor-fullscreen .cm-scroller')
  await scroller.hover()
  await page.mouse.wheel(0, 1300)
  await expect.poll(() => scroller.evaluate(el => el.scrollTop)).toBeGreaterThan(900)
  const saved = await page.evaluate(() => ({
    top: document.querySelector('.cm-scroller')!.scrollTop,
    flex: (document.querySelector('.editor-column') as HTMLElement).style.flex,
  }))

  // Capture the fade before ready() waits for the startup mask to disappear.
  await page.addInitScript(() => {
    document.addEventListener('animationstart', ({ target }) => {
      if (target instanceof HTMLElement && target.matches('.editor-fullscreen'))
        target.dataset.fadeStarted = 'true'
    })
  })
  for (const navigation of ['reenter', 'reload']) {
    if (navigation === 'reenter') {
      await page.goto('/story')
      await ready(page)
      await page.goto(`/story/${story.id}/edit`)
    }
    else {
      await page.reload()
    }
    await ready(page)
    await expect(page.locator('.editor-fullscreen')).toHaveCount(1)
    await expect(page.locator('.editor-fullscreen')).toHaveAttribute('data-fade-started', 'true')
    await expect(editor).toBeEditable({ timeout: draft_timeout })
    await expect(page.getByRole('button', { name: '微服私访', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(() => scroller.evaluate((el, top) => Math.abs(el.scrollTop - top), saved.top)).toBeLessThan(35)
    await expect.poll(() => page.locator('.editor-column').evaluate(el => (el as HTMLElement).style.flex)).toBe(saved.flex)
  }

  await page.getByRole('button', { name: '退出全屏', exact: true }).click()
  await page.getByRole('button', { name: '微服私访', exact: true }).click()
  // ResizeObserver can clip the first tall preview frame while the editor is still growing.
  await expect(editor).not.toBeVisible()
  const preview = page.locator('.story-preview-pane')
  await expect.poll(() => preview.evaluate((pane) => {
    const box = pane.closest('.my-height-transition')
    const content = box?.firstElementChild
    return !! box && !! content && ! box.hasAttribute('data-height-animating')
      && Math.abs(box.getBoundingClientRect().height - content.getBoundingClientRect().height) < 1
      && document.documentElement.scrollHeight - window.innerHeight > 1800
  })).toBe(true)
  const page_top = 1100
  await page.evaluate(top => window.scrollTo({ top, behavior: 'instant' }), page_top)
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(page_top)
  await page.goto('/story')
  await ready(page)
  await page.goto(`/story/${story.id}/edit`)
  await ready(page)
  await expect(page.locator('.editor-fullscreen')).toHaveCount(0)
  await expect(editor).not.toBeVisible()
  await expect.poll(() => page.evaluate(top => Math.abs(window.scrollY - top), page_top)).toBeLessThan(60)

  const saved_text = await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('stupig:editor-view:')).map(key => localStorage.getItem(key)).join('\n'))
  expect(saved_text).not.toContain('presentation state does not contain')
  await create_story(page)
  await expect(page.locator('.editor-fullscreen')).toHaveCount(0)
  await expect(editor).toBeVisible()
})
