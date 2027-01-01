import { expect } from '@playwright/test'
import { expect_recovery_copy, login, ready_to_interact, set_page_visibility, test } from '../support/e2e-browser'
import { open_policy_editor, policy_draft, policy_mutation_input, policy_versions, publish_sample, seed_policy } from '../support/policies'

test('detects a restore by a second tab even when its text and revision match a lost ordinary save', async ({ page, context }) => {
  const key = 'draft_origin'
  await seed_policy(key, 'document')
  await login(page, undefined, undefined, ready_to_interact)
  await publish_sample(page, key, '恢复来源冲突测试', 'document')
  const official = (await policy_versions(page, key)).find(row => row.version === 1)!
  const draft = () => policy_draft(page, key)
  const editor = await open_policy_editor(page, key)
  await expect(editor).toBeEditable()
  const a = official.source.replace('隔离测试正文', '已有草稿 A')
  const c = official.source.replace('隔离测试正文', '尚未保存的 C')
  await editor.fill(a)
  await expect.poll(draft).toMatchObject({ source: a, restored_id: null })
  await expect(page.getByText('草稿已保存，尚未发布', { exact: true })).toBeVisible()
  const original = (await draft())!

  // Drop the ordinary write before it reaches the server. The next tab will
  // produce the same text and revision through a different operation.
  const drop = Promise.withResolvers<void>()
  await page.route('**/api/trpc/**saveDraft**', async (route) => {
    await drop.promise
    await route.abort('connectionreset')
  }, { times: 1 })
  try {
    const sent = page.waitForRequest(request => !! policy_mutation_input(request, 'saveDraft'))
    await editor.fill(official.source)
    const input = policy_mutation_input<{ source: string, restored_from?: string }>(await sent, 'saveDraft')
    expect(input?.source).toBe(official.source)
    expect(input?.restored_from).toBeUndefined()
    await editor.fill(c)
  }
  finally { drop.resolve() }
  await expect_recovery_copy(page, c)
  const released = page.waitForResponse(response => !! policy_mutation_input<{ release: boolean }>(response.request(), 'editLease')?.release)
  await set_page_visibility(page, 'hidden')
  expect((await released).ok()).toBe(true)

  const other = await context.newPage()
  await other.goto(`/legal/${key}/1`)
  await ready_to_interact(other)
  await other.getByRole('button', { name: '恢复为新草稿' }).click()
  await other.locator('.p-confirmpopup-accept-button').click()
  await expect.poll(draft).toMatchObject({ id: original.id, revision: original.revision + 1, source: official.source, restored_id: official.id })
  await other.getByRole('link', { name: '返回协议详情' }).click()
  await expect(other).toHaveURL(`/legal/${key}`)

  await page.bringToFront()
  await set_page_visibility(page, 'visible')
  const merge = page.getByRole('button', { name: '采用最新修订号并保留本地文本' })
  await expect(merge).toBeEnabled()
  await expect_recovery_copy(page, c)
  await page.keyboard.press('Control+s')
  expect(await draft()).toMatchObject({ revision: original.revision + 1, source: official.source, restored_id: official.id })
  await merge.click()
  await expect.poll(draft).toMatchObject({ revision: original.revision + 2, source: c, restored_id: official.id })
  await other.close()
})
