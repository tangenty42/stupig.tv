import type { Request } from '@playwright/test'
import type { DraftResult } from '@shared/types/content-draft'
import { randomUUID } from 'node:crypto'
import { expect } from '@playwright/test'
import { content_mutation, editor_text, html_document, login, ready, set_page_visibility, test } from '../support/e2e-browser'

test('saves the final draft edit and releases the lease when the writer tab closes', async ({ page, context, browser }) => {
  await login(page)
  const { snapshot: initial } = await content_mutation<DraftResult>(page, 'createDraft', { request_id: randomUUID().replaceAll('-', '') })
  expect(initial).not.toBeNull()
  const draft = { id: initial!.id }
  const edit_url = `/content/draft-${draft.id}/edit`
  const other = await browser.newContext({ storageState: await context.storageState(), baseURL: new URL(page.url()).origin })
  try {
    const writer_page = await other.newPage()
    const pending_commands = new Set<Request>()
    writer_page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/trpc/content.commandDraft')
        pending_commands.add(request)
    })
    writer_page.on('requestfinished', request => pending_commands.delete(request))
    writer_page.on('requestfailed', request => pending_commands.delete(request))
    await writer_page.clock.install()
    await writer_page.goto(edit_url)
    await ready(writer_page)
    const writer = writer_page.getByRole('textbox', { name: '档案 STML 编辑器', exact: true })
    await expect(writer).toBeEditable()

    await page.goto(edit_url)
    await ready(page)
    const reader = page.getByRole('textbox', { name: '档案 STML 编辑器', exact: true })
    await expect(reader).toBeVisible()
    await expect(reader).not.toBeEditable()
    await set_page_visibility(page, 'hidden')
    await writer.click()

    // The first edit can sync immediately, including on a non-timer refresh.
    // Establish a confirmed save and keep the final edit inside its throttle window.
    await writer_page.clock.pauseAt(await writer_page.evaluate(() => Date.now() + 1000))
    await expect.poll(() => pending_commands.size).toBe(0)
    const saved = html_document('Draft close test', '<p>Autosaved before closing</p>')
    await writer.fill(saved)
    await writer_page.clock.runFor(50)
    await expect.poll(async () => (await content_mutation<DraftResult>(page, 'getDraft', draft)).snapshot)
      .toMatchObject({ occupied: true, markdown: saved })
    await expect.poll(() => pending_commands.size).toBe(0)
    const last_edit = html_document('Draft close test', '<p>Final edit saved on close</p>')
    await writer.fill(last_edit)
    const observed_at = performance.now()
    const { snapshot } = await content_mutation<DraftResult>(page, 'getDraft', draft)
    expect(snapshot).toMatchObject({ occupied: true, markdown: saved })
    const remaining_ms = snapshot!.lease_remaining_ms
    const expiry = observed_at + remaining_ms

    await Promise.all([
      writer_page.waitForEvent('dialog').then(async (dialog) => {
        expect(dialog.type()).toBe('beforeunload')
        await dialog.accept()
      }),
      writer_page.waitForEvent('close'),
      writer_page.close({ runBeforeUnload: true }),
    ])

    await expect.poll(async () => (await content_mutation<DraftResult>(page, 'getDraft', draft)).snapshot, { timeout: remaining_ms })
      .toMatchObject({ occupied: false, markdown: last_edit })
    await set_page_visibility(page, 'visible')
    await expect(reader).toBeEditable({ timeout: remaining_ms })
    expect(performance.now(), 'The second tab acquired the draft before the old lease expired').toBeLessThan(expiry)
    await expect.poll(() => editor_text(page)).toBe(last_edit.trimEnd())
  }
  finally { await other.close() }
})
