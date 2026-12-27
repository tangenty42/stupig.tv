import { expect } from '@playwright/test'
import { draft_timeout, login, ready_to_interact, test } from '../support/e2e-browser'
import { open_policy_editor, policy_draft, policy_mutation_input, seed_policy } from '../support/policies'

test('reads back a committed policy draft after a lost reply before saving a return to A', async ({ page }) => {
  const key = 'draft_lost_reply'
  await seed_policy(key, 'document')
  await login(page, undefined, undefined, ready_to_interact)
  const editor = await open_policy_editor(page, key)
  await expect(editor).toBeEditable()
  const a = '---\ntitle: 协议丢包\n---\n<p>原始输入 A</p>'
  const b = a.replace('原始输入 A', '已提交 B')
  const draft = () => policy_draft(page, key)
  await editor.fill(a)
  await expect.poll(draft).toMatchObject({ source: a, revision: 1 })
  await expect(page.getByText('草稿已保存，尚未发布', { exact: true })).toBeVisible()

  const drop = Promise.withResolvers<void>()
  const writes: { source: string, revision: number }[] = []
  await page.route('**/api/trpc/**saveDraft**', async (route) => {
    const input = policy_mutation_input<{ source: string, revision: number }>(route.request(), 'saveDraft')
    if (input)
      writes.push({ source: input.source, revision: input.revision })
    if (input?.source === b && writes.length === 1) {
      const committed = await route.fetch()
      expect(committed.ok()).toBe(true)
      await drop.promise
      return route.abort('connectionreset')
    }
    await route.continue()
  })
  try {
    await editor.fill(b)
    await expect.poll(draft).toMatchObject({ source: b, revision: 2 })
    await editor.fill(a)
    await expect(page.getByText('草稿已保存，尚未发布', { exact: true })).toHaveCount(0)
  }
  finally { drop.resolve() }
  await expect.poll(draft, { timeout: draft_timeout }).toMatchObject({ source: a, revision: 3 })
  await expect(editor).toBeEditable()
  await expect(page.getByRole('dialog', { name: '恢复区' })).toHaveCount(0)
  expect(writes).toEqual([{ source: b, revision: 1 }, { source: a, revision: 2 }])
})
