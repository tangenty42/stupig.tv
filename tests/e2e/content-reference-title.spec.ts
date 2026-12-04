import { randomUUID } from 'node:crypto'
import { expect } from '@playwright/test'
import { content_query, create_story, editor_text, html_document, login, ready, test } from '../support/e2e-browser'

test('title changes update saved references and another browser draft, and deletion warns without blocking', async ({ page, context, browser }) => {
  test.setTimeout(180_000)
  await login(page)
  const source = await create_story(page)
  const original = `E2ETarget${randomUUID().slice(0, 8)}`
  const renamed = `${original}New`
  const editor = page.getByRole('textbox', { name: '档案 STML 编辑器', exact: true })
  const earlier_links = Array.from({ length: 205 }, (_, index) => `<link-card src="content://Missing${index}">x</link-card>`).join(' ')
  await editor.fill(html_document(source.title, `<p>${earlier_links} <link-card src="content://${original.toUpperCase()}?view=card#top">custom</link-card></p>`))
  await page.getByRole('button', { name: '发布', exact: true }).click()
  await expect(page.getByText('档案已发布', { exact: true })).toBeVisible()

  const actor_context = await browser.newContext({ storageState: await context.storageState(), baseURL: new URL(page.url()).origin })
  try {
    const actor = await actor_context.newPage()
    await actor.goto('/content/new/edit')
    await ready(actor)
    const actor_editor = actor.getByRole('textbox', { name: '档案 STML 编辑器', exact: true })
    await actor_editor.fill(html_document(original, '<p>target body</p>'))
    await actor.getByRole('button', { name: '首次发布', exact: true }).click()
    await expect(actor).toHaveURL(/\/content\/\d+\/edit$/)
    await expect(actor.getByRole('button', { name: '发布', exact: true })).toBeVisible()
    await ready(actor)
    await expect(actor.getByRole('heading', { name: original, exact: true })).toBeVisible()
    await expect.poll(() => editor_text(actor)).toBe(html_document(original, '<p>target body</p>').trimEnd())
    const target_id = Number(/\/content\/(\d+)/.exec(actor.url())![1])
    await page.bringToFront()
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(editor).toBeEditable()
    await editor.fill(html_document(source.title, `<p>draft survives <link-card src="content://${original}?view=card#top">custom</link-card></p>`))

    await actor.bringToFront()
    await actor.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(actor_editor).toBeEditable()
    await actor_editor.fill(html_document(renamed, '<p>target body</p>'))
    await expect(actor.getByRole('heading', { name: renamed, exact: true })).toBeVisible()
    await expect.poll(() => editor_text(actor)).toBe(html_document(renamed, '<p>target body</p>').trimEnd())
    await actor.getByRole('button', { name: '发布', exact: true }).click()
    await expect.poll(async () => (await content_query<{ title: string }>(actor, 'getStoryBody', { id: target_id })).title).toBe(renamed)
    await expect.poll(async () => JSON.stringify(await content_query(page, 'getStoryBody', { id: Number(source.id) })))
      .toContain(`/content/${target_id}?view=card#top`)
    await page.bringToFront()
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(() => editor_text(page)).toContain(`content://${renamed}?view=card#top`)
    expect(await editor_text(page)).toContain('draft survives')

    await actor.bringToFront()
    await actor.getByRole('button', { name: '删除', exact: true }).click()
    const dialog = actor.getByRole('dialog', { name: '空城计？' })
    await expect(dialog.getByRole('region', { name: '正文引用' })).toBeVisible()
    await expect(dialog.getByRole('link', { name: source.title })).toBeVisible()
    await dialog.getByRole('button', { name: '仍然删除' }).click()
    await expect(actor).toHaveURL(/\/content$/)
    await page.bringToFront()
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(page.getByText(`档案『${renamed}』不可引用`)).toBeVisible()
    await expect.poll(() => editor_text(page)).toContain(`content://${renamed}?view=card#top`)
    await expect(editor).toBeEditable()
    const save = page.getByRole('button', { name: '发布', exact: true })
    const published = page.getByText('档案已发布', { exact: true })
    const changed = page.getByText('云端草稿已变化，请重新核对后操作', { exact: true })
    const expected = html_document(source.title, `<p>draft survives <link-card src="content://${renamed}?view=card#top">custom</link-card></p>`)
    await save.click()
    await expect(published.or(changed)).toBeVisible()
    if (await changed.isVisible()) {
      await expect.poll(() => editor_text(page)).toBe(expected.trimEnd())
      await save.click()
      await expect(published).toBeVisible()
    }
    const saved = JSON.stringify(await content_query(page, 'getStoryBody', { id: Number(source.id) }))
    expect(saved).toContain('draft survives')
    expect(saved).toContain('custom')
    expect(target_id).toBeGreaterThan(0)
  }
  finally {
    await actor_context.close()
  }
})
