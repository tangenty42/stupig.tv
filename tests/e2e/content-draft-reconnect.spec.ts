import type { DraftResult } from '@shared/types/content-draft'
import { expect } from '@playwright/test'
import { content_mutation, content_query, create_story, draft_timeout, editor_text, expect_recovery_copy, html_document, login, ready, set_page_visibility, test } from '../support/e2e-browser'

test('a disconnected writer recovers local text only after the next writer hands the story back', async ({ page, context, browser, baseURL }) => {
  await login(page)
  const { id, title } = await create_story(page)
  const editor = page.getByRole('textbox', { name: '档案 STML 编辑器', exact: true })
  const local = html_document(title, '<p>断网期间的本地档案</p>')
  const remote = html_document(title, '<p>接手页已保存的档案</p>')
  const peer = await browser.newContext({ baseURL, storageState: await context.storageState() })
  try {
    const second = await peer.newPage()
    await second.goto(`/story/${id}/edit`)
    await ready(second)
    const writer = second.getByRole('textbox', { name: '档案 STML 编辑器', exact: true })
    await expect(writer).toBeVisible()
    await expect(writer).not.toBeEditable()
    const cloud = async () => (await content_mutation<DraftResult>(second, 'getDraft', { story_id: Number(id) })).snapshot

    // Only the original writer loses its network. The second page waits for real lease expiry.
    await context.setOffline(true)
    const failure = page.waitForEvent('requestfailed', r => r.url().includes('commandDraft') && !! r.postData()?.includes('断网期间'))
    await editor.fill(local)
    await failure
    await expect(editor).not.toBeEditable()
    await expect(writer).toBeEditable({ timeout: draft_timeout + 10000 })
    await writer.fill(remote)
    await expect.poll(cloud).toMatchObject({ source: remote })

    await context.setOffline(false)
    const recovery = page.getByRole('dialog', { name: '恢复区', exact: true })
    await expect(recovery).toBeVisible({ timeout: draft_timeout })
    const restore = recovery.getByRole('button', { name: '恢复到编辑器' })
    await expect(restore).toBeDisabled()
    await expect_recovery_copy(page, local)
    await expect.poll(() => editor_text(page)).toBe(remote.trimEnd())
    await set_page_visibility(second, 'hidden')
    await expect(restore).toBeEnabled({ timeout: draft_timeout })
    expect((await cloud())?.source).toBe(remote)
    await restore.click()
    await expect(recovery).toBeHidden()
    await expect.poll(cloud).toMatchObject({ source: local })
    await set_page_visibility(second, 'visible')
    await expect.poll(() => editor_text(second)).toBe(local.trimEnd())
    await expect(writer).not.toBeEditable()
    expect(JSON.stringify(await content_query(page, 'getStoryBody', { id: Number(id) }))).toContain('E2E initial body')
  }
  finally {
    await context.setOffline(false)
    await peer.close()
  }
})
