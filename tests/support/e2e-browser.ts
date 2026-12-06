import type { Page } from '@playwright/test'
import type { DraftResult } from '@shared/types/content-draft'
import { randomUUID } from 'node:crypto'
import process from 'node:process'
import { test as base, expect } from '@playwright/test'
import { settings } from '@shared/settings'
import { stringify } from 'yaml'

export const draft_timeout = 2 * settings.app.content.draft.keepaliveIntervalMs + 2 * settings.app.content.draft.requestTimeoutMs + settings.app.content.draft.leaseMarginMs

export const test = base.extend({
  page: async ({ page, baseURL }, use) => {
    if (! baseURL)
      throw new Error('E2E base URL is required')
    const origin = new URL(baseURL).origin
    const failures: string[] = []
    page.on('pageerror', error => failures.push(error.message))
    page.on('response', (response) => {
      if (new URL(response.url()).origin === origin && response.status() >= 500)
        failures.push(`HTTP ${response.status()} ${new URL(response.url()).pathname}`)
    })
    await page.addInitScript(() => {
      const state = window as Window & { __hide_app_loading_mask?: () => void, __STUPIG_E2E_MASK_DEADLINE__?: number, __STUPIG_E2E_MASK_DISMISSED_AT__?: number }
      const timers: Window = window
      const schedule = timers.setTimeout.bind(timers)
      timers.setTimeout = (handler, timeout, ... args) => {
        if (typeof handler === 'function' && handler === state.__hide_app_loading_mask) {
          state.__STUPIG_E2E_MASK_DEADLINE__ = performance.now() + (timeout ?? 0)
          state.__hide_app_loading_mask = () => {
            state.__STUPIG_E2E_MASK_DISMISSED_AT__ ??= performance.now()
            handler()
          }
        }
        return schedule(handler, timeout, ... args)
      }
    })
    await use(page)
    expect(failures).toEqual([])
  },
})

export function start_case_timing(title: string) {
  const started_at = performance.now()
  let previous_at = started_at
  const phases: Record<string, number> = {}

  function mark(phase: string) {
    const now = performance.now()
    phases[phase] = Math.round(now - previous_at)
    previous_at = now
  }

  function finish(phase: string) {
    mark(phase)
    process.stdout.write(`E2E case timings (ms): ${JSON.stringify({ title, phases, total: Math.round(previous_at - started_at) })}\n`)
  }

  return { mark, finish }
}

export async function ready(page: Page) {
  await page.waitForFunction(() => (window as unknown as { __STUPIG_E2E_READY__?: () => boolean }).__STUPIG_E2E_READY__?.(), undefined, { timeout: 15_000 })
  const removal_limit_ms = 2000
  const timing = await page.evaluate(async (limit) => {
    const state = window as Window & { __STUPIG_E2E_MASK_DEADLINE__?: number, __STUPIG_E2E_HYDRATED_AT__?: number, __STUPIG_E2E_MASK_DISMISSED_AT__?: number }
    const started = performance.now()
    const hydrated = state.__STUPIG_E2E_HYDRATED_AT__ ?? started
    const deadline = state.__STUPIG_E2E_MASK_DEADLINE__ ?? null
    const dismissed = state.__STUPIG_E2E_MASK_DISMISSED_AT__ ?? null
    // Measure removal inside the document, so Playwright's polling cadence cannot miss the deadline.
    if (! document.getElementById('app-loading-mask')) {
      return { hydrated, deadline, dismissed, removed_after_ms: 0 }
    }
    const removed_after_ms = await new Promise<number | null>((resolve) => {
      let timer: number
      const observer = new MutationObserver(() => {
        if (! document.getElementById('app-loading-mask')) {
          const elapsed = performance.now() - started
          observer.disconnect()
          window.clearTimeout(timer)
          resolve(elapsed)
        }
      })
      observer.observe(document, { childList: true, subtree: true })
      timer = window.setTimeout(() => {
        observer.disconnect()
        resolve(null)
      }, Math.max(0, Math.ceil(started + limit - performance.now())))
    })
    return { hydrated, deadline, dismissed, removed_after_ms }
  }, removal_limit_ms)
  if (timing.deadline !== null) {
    expect(timing.hydrated).toBeLessThan(timing.deadline)
    expect(timing.dismissed).not.toBeNull()
    expect(timing.dismissed).toBeLessThan(timing.deadline)
  }
  expect(timing.removed_after_ms, 'The first-paint mask was still present at the removal deadline').not.toBeNull()
  expect(timing.removed_after_ms).toBeLessThanOrEqual(removal_limit_ms)
}

export async function submit_password_login(page: Page, username: string, password = 'AaAaAaAa888') {
  await page.goto('/content')
  await ready(page)
  await page.getByRole('button', { name: '登录 / 注册', exact: true }).click()
  const form = page.locator('#login-password-form')
  const dialog = page.getByRole('dialog').filter({ has: form })
  await expect(dialog).toBeVisible()
  // A stable input box does not mean the entrance finished (e.g. opacity-only
  // animation). Wait for Vue to finish entering and run Dialog's focus hook.
  await expect(dialog).not.toHaveClass(/\bp-dialog-enter-active\b/)
  const username_input = form.locator('input[name="username_or_phone"]')
  await username_input.click()
  await username_input.fill(username)
  await form.locator('input[type="password"]').fill(password)
  await form.locator('input[type="password"]').press('Tab')
  await expect(username_input).toHaveValue(username)
  await expect(form.locator('input[type="password"]')).toHaveValue(password)
  const [response] = await Promise.all([
    page.waitForResponse(response => response.url().includes('auth.loginWithPassword')),
    page.getByRole('button', { name: '立即登录', exact: true }).click(),
  ])
  return response
}

export async function login(page: Page, username = 'admin', password?: string) {
  const response = await submit_password_login(page, username, password)
  expect(response.ok()).toBe(true)
  await expect(page.getByRole('button', { name: /^用户菜单：/ })).toBeVisible()
  await expect(page.getByRole('button', { name: '登录 / 注册', exact: true })).toHaveCount(0)
}

export async function create_story(page: Page, initial_body = '<p>E2E initial body</p>') {
  const title = `E2E${randomUUID().slice(0, 8)}`
  await page.goto('/content/new/edit')
  await ready(page)
  const draft_path = /^\/content\/draft-([a-f0-9]{32})\/edit$/
  await expect(page, 'New draft should open at its assigned edit URL').toHaveURL(url => draft_path.test(url.pathname), { timeout: draft_timeout })
  const draft_id = draft_path.exec(new URL(page.url()).pathname)![1]!
  const editor = page.getByRole('textbox', { name: '档案 STML 编辑器', exact: true })
  await expect(editor).toBeEditable({ timeout: draft_timeout })
  const body = html_document(title, initial_body)
  await editor.fill(body)
  await expect.poll(async () => (await content_mutation<DraftResult>(page, 'getDraft', { id: draft_id })).snapshot?.markdown, { timeout: draft_timeout }).toBe(body)
  // The server may have saved this exact text while the browser is still replaying a lost acknowledgement.
  await expect(page.getByText('草稿已保存，尚未发布', { exact: true })).toBeVisible({ timeout: draft_timeout })
  await page.getByRole('button', { name: '首次发布', exact: true }).click()
  await expect(page).toHaveURL(/\/content\/\d+\/edit$/, { timeout: draft_timeout })
  // The draft view can show 发布 before it unmounts. Only the published-story editor can delete the story.
  await expect(page.getByRole('button', { name: '删除', exact: true })).toBeEnabled({ timeout: draft_timeout })
  await expect(page.getByRole('button', { name: '发布', exact: true })).toBeVisible()
  await expect(editor).toBeEditable({ timeout: draft_timeout })
  return { title, id: /\/content\/(\d+)/.exec(page.url())![1] }
}

export async function logout(page: Page) {
  await page.getByRole('button', { name: /^用户菜单：/ }).hover()
  await page.getByRole('button', { name: '退出登录', exact: true }).click()
  await expect(page.getByText('确定要退出登录吗？', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '确定', exact: true }).click()
  await expect(page.getByRole('button', { name: '登录 / 注册', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: /^用户菜单：/ })).toHaveCount(0)
}

export function html_document(title: string, body: string) {
  const header = stringify({ title, labels: ['/人上人'], time: '2026/01/01' }, { indent: 2, lineWidth: 0 })
  return `---\n${header}---\n\n${body}\n`
}

/** Exercise the real tRPC boundary for test setup and persisted-state checks. */
export async function content_query<T>(page: Page, operation: string, input: object): Promise<T> {
  // Only retry one connection reset on reads; HTTP failures still fail below.
  const response = await page.request.get(`/api/trpc/content.${operation}?input=${encodeURIComponent(JSON.stringify(input))}`, { maxRetries: 1 })
  expect(response.ok(), `${operation}: HTTP ${response.status()}`).toBe(true)
  const payload = await response.json()
  return payload.result.data as T
}

export async function content_mutation<T>(page: Page, operation: string, input: object): Promise<T> {
  const data = operation === 'acquireDraft' || operation === 'commandDraft' ? { ... input, source_format: 'archive-html' } : input
  const response = await page.request.post(`/api/trpc/content.${operation}`, { data })
  expect(response.ok(), `${operation}: HTTP ${response.status()}`).toBe(true)
  const payload = await response.json()
  return payload.result.data as T
}

export async function editor_text(page: Page) {
  return (await page.getByRole('textbox', { name: '档案 STML 编辑器', exact: true }).locator('.cm-line').allTextContents()).join('\n').trimEnd()
}

/** Headless Chromium keeps tabs visible; drive the document lifecycle boundary. */
export async function set_page_visibility(page: Page, state: 'visible' | 'hidden') {
  await page.evaluate((state) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => state === 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
  }, state)
}

export async function local_storage(page: Page) {
  // Preserve the production HTTPS bucket/key/part grant checks. Only the OSS
  // network boundary is redirected to the local fixture's byte receiver.
  await page.route('https://e2e.oss.invalid/**', async (route) => {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'PUT, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Content-MD5', 'Access-Control-Expose-Headers': 'ETag' }
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: cors })
      return
    }
    const url = new URL(route.request().url())
    const response = await page.request.put(`/api/e2e-oss/${url.searchParams.get('uploadId')}?part=${url.searchParams.get('partNumber')}`, {
      data: route.request().postDataBuffer()!,
    })
    await route.fulfill({ response, headers: { ... response.headers(), ... cors } })
  })
}
