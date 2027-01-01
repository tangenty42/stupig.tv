import { expect } from '@playwright/test'
import { draft_source_format, new_draft_identity } from '@shared/content-draft'
import { login, ready_to_interact, set_page_visibility, test } from '../support/e2e-browser'
import { open_policy_editor, policy_draft, policy_mutation_input, seed_policy } from '../support/policies'

test('recovers after a real tab close and after a missing release without reloading the waiting editor', async ({ page, context }) => {
  const key = 'draft_close'
  await seed_policy(key, 'document')
  await login(page, undefined, undefined, ready_to_interact)
  const owner = await context.newPage()
  await expect(await open_policy_editor(owner, key)).toBeEditable()
  await owner.close()
  const waiting = await open_policy_editor(page, key)
  await expect(waiting).toBeEditable({ timeout: 12000 })

  // Simulate a crash by taking a separate lease that never sends a release.
  const released = page.waitForResponse(response => !! policy_mutation_input<{ release?: boolean }>(response.request(), 'editLease')?.release)
  await set_page_visibility(page, 'hidden')
  expect((await released).ok()).toBe(true)
  const held = await page.request.post('/api/trpc/admin.policies.editLease', {
    data: { key, ... new_draft_identity(), source_format: draft_source_format },
  })
  expect((await held.json()).result.data.owned).toBe(true)
  await set_page_visibility(page, 'visible')
  await expect(page.getByText('其他页面正在编辑', { exact: true })).toBeVisible()
  await expect(waiting).toBeEditable({ timeout: 35000 })
})

test('hands a pending policy edit to another tab and back without creating a second draft', async ({ page, context }) => {
  const key = 'draft_tabs'
  await seed_policy(key, 'document')
  await login(page, undefined, undefined, ready_to_interact)
  const first = await open_policy_editor(page, key)
  await expect(first).toBeEditable()
  const other = await context.newPage()
  const second = await open_policy_editor(other, key)
  await expect(other.getByText('其他页面正在编辑', { exact: true })).toBeVisible()
  await expect(second).not.toBeEditable()

  const a = '---\ntitle: 协议交接\n---\n<p>第一页待保存的文本</p>'
  const b = a.replace('第一页', '第二页')
  const draft = () => policy_draft(page, key)
  for (const [from, to, source] of [[first, second, a], [second, first, b]] as const) {
    const outgoing = from.page()
    const released = outgoing.waitForResponse(response => !! policy_mutation_input<{ release?: boolean }>(response.request(), 'editLease')?.release)
    await from.fill(source)
    await set_page_visibility(outgoing, 'hidden')
    expect((await released).ok()).toBe(true)
    await expect(from).not.toBeEditable()
    await expect.poll(draft).toMatchObject({ source })
    await to.page().bringToFront()
    await set_page_visibility(to.page(), 'visible')
    await expect(to).toBeEditable()
    await expect(to).toContainText(source === a ? '第一页待保存的文本' : '第二页待保存的文本')
    await expect(to.page().getByRole('dialog', { name: '恢复区' })).toHaveCount(0)
  }
  expect(await draft()).toMatchObject({ revision: 2, source: b })
  await other.close()
})
