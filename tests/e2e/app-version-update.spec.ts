import type { DraftResult } from '@shared/types/content-draft'
import { expect } from '@playwright/test'
import { content_mutation, draft_timeout, html_document, login, ready, set_page_visibility, test } from '../support/e2e-browser'

test('checks the built page on foreground polling, page return, and chunk errors', async ({ page }) => {
  await page.clock.install()
  let checks = 0
  let offer = false
  await page.route(url => url.pathname === '/api/hooks/app-version', (route) => {
    checks ++
    return offer ? route.fulfill({ json: { id: 'e2e-chunk-update' } }) : route.continue()
  })
  const wait_for_check = async () => {
    const response = await page.waitForResponse(response => new URL(response.url()).pathname === '/api/hooks/app-version' && response.ok())
    await response.finished()
  }
  await Promise.all([wait_for_check(), page.goto('/contact')])
  await ready(page)
  await Promise.all([wait_for_check(), page.clock.fastForward(60_000)])

  await set_page_visibility(page, 'hidden')
  const checks_before_hidden_poll = checks
  await page.clock.fastForward(60_000)
  expect(checks).toBe(checks_before_hidden_poll)
  await Promise.all([wait_for_check(), set_page_visibility(page, 'visible')])
  await Promise.all([
    wait_for_check(),
    page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))),
  ])

  offer = true
  await page.evaluate(() => window.dispatchEvent(Object.assign(new Event('vite:preloadError', { cancelable: true }), {
    payload: new Error('E2E chunk preload failure'),
  })))
  await expect(page.getByRole('dialog', { name: '有新版本' })).toBeVisible()
})

test('offers a browser update and reloads the same address only on confirmation', async ({ page }) => {
  let offer = false
  let fail_next_check = false
  let confirmation_response: Promise<void> | undefined
  await page.route(url => url.pathname === '/api/hooks/app-version', async (route) => {
    if (fail_next_check) {
      fail_next_check = false
      await route.abort()
    }
    else if (offer) {
      await confirmation_response
      await route.fulfill({ json: { id: 'e2e-new-version' } })
    }
    else {
      await route.continue()
    }
  })

  const path = '/contact?from=update#details'
  const initial = page.waitForResponse(response => response.url().includes('/api/hooks/app-version'))
  await page.goto(path)
  await ready(page)
  const { id } = await (await initial).json()
  expect(id).toBeTruthy()
  const dialog = page.getByRole('dialog', { name: '有新版本' })
  const refresh = dialog.getByRole('button', { name: 'Good，刷新页面', exact: true })
  await expect(dialog).toBeHidden()

  offer = true
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await page.getByRole('button', { name: '有新版本，查看更新提示' }).click()
  await expect(dialog).toBeVisible()

  fail_next_check = true
  await refresh.click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  await expect(refresh).toBeEnabled()
  await expect(page).toHaveURL(url => `${url.pathname}${url.search}${url.hash}` === path)

  const allow_confirmation = Promise.withResolvers<void>()
  confirmation_response = allow_confirmation.promise
  await page.route(url => url.pathname === '/contact' && url.searchParams.has('from'), async (route) => {
    offer = false
    await route.continue()
  })
  const reloaded = page.waitForEvent('load')
  try {
    await refresh.click()
    await expect(refresh).toBeDisabled()
    await expect(dialog.getByRole('status')).toContainText('正在准备刷新')
  }
  finally {
    allow_confirmation.resolve()
  }
  await reloaded
  await ready(page)
  await expect(page).toHaveURL(url => `${url.pathname}${url.search}${url.hash}` === path)
  await expect(dialog).toBeHidden()
})

test('offers the update in the editor toolbar and keeps unsaved text on a failed refresh', async ({ page }) => {
  await login(page)
  await page.goto('/content/new/edit')
  await ready(page)
  await expect(page).toHaveURL(/\/content\/draft-[a-f0-9]{32}\/edit$/, { timeout: draft_timeout })
  const edit_url = page.url()
  const draft_id = /draft-([a-f0-9]{32})/.exec(edit_url)![1]!
  const editor = page.getByRole('textbox', { name: '档案 STML 编辑器', exact: true })
  await expect(editor).toBeEditable({ timeout: draft_timeout })

  const toolbar = page.getByRole('group', { name: '草稿操作', exact: true })
  const update = toolbar.getByRole('button', { name: '更新版本', exact: true })
  await expect(toolbar.getByRole('button', { name: '舍弃草稿', exact: true })).toBeVisible()
  await expect(update).toBeHidden()
  await page.route(url => url.pathname === '/api/hooks/app-version', route => route.fulfill({ json: { id: 'e2e-editor-update' } }))
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(update).toBeVisible()
  await expect(page.getByRole('button', { name: '有新版本，查看更新提示' })).toHaveCount(0)
  await page.getByRole('button', { name: '全屏编辑' }).click()
  await expect(update).toBeVisible()

  const content = '本次更新前有未确认的草稿'
  const text = html_document('版本更新测试', `<p>${content}</p>`)
  let online = false
  await page.route('**/api/trpc/**commandDraft**', (route) => {
    if (! online && route.request().postData()?.includes(content))
      return route.abort('internetdisconnected')
    return route.continue()
  })
  await editor.fill(text)
  await update.click()
  const failure = page.getByRole('dialog', { name: '更新版本失败' })
  await expect(failure).toContainText('草稿保存失败，请确认保存后重试刷新~')
  const stay = failure.getByRole('button', { name: '留下', exact: true })
  await expect(stay).toBeFocused()
  await stay.click()
  await expect(failure).toBeHidden()
  await expect(editor).toContainText(content)
  await expect(page).toHaveURL(edit_url)
  await update.click()
  await expect(failure).toBeVisible()

  online = true
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect.poll(async () => (await content_mutation<DraftResult>(page, 'getDraft', { id: draft_id })).snapshot?.markdown, { timeout: draft_timeout }).toBe(text)
  const reloaded = page.waitForEvent('load')
  await failure.getByRole('button', { name: '重试更新', exact: true }).click()
  await reloaded
  await ready(page)
  await expect(page).toHaveURL(edit_url)
  await expect(editor).toContainText(content, { timeout: draft_timeout })
})
