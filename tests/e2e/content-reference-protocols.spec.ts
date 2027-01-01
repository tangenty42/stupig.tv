import { expect } from '@playwright/test'
import { expect_reference_path, login, place_editor_caret, ready_to_interact, test } from '../support/e2e-browser'
import { open_policy_editor, policy_draft, publish_sample, seed_policy } from '../support/policies'

test('chooses a protocol, a policy and its latest edition from an empty card', async ({ page }) => {
  const key = 'reference_picker'
  const target = 'reference_target'
  const title = '可随版本更新的说明'
  await seed_policy(key, 'document')
  await seed_policy(target, 'document')
  await login(page, undefined, undefined, ready_to_interact)
  await publish_sample(page, target, title, 'document')
  const item = await page.request.get('/api/trpc/admin.policies.item', { params: { input: JSON.stringify({ key: target }) } })
  const id = (await item.json()).result.data.entry_id
  const editor = await open_policy_editor(page, key)
  await expect(editor).toBeEditable()
  const source = (src: string) => `---\ntitle: 选择协议\n---\n<content-card src="${src}" />`
  await editor.fill(source(''))
  const card = editor.locator('.cm-line').filter({ hasText: '<content-card' })
  await expect(card).toHaveText('<content-card src="" />')
  await place_editor_caret(card, '<content-card src="')
  await page.keyboard.press('Alt+/')
  const options = page.getByRole('option')
  await expect(options.locator('.cm-completionLabel')).toHaveText(['legal://'])
  await options.click()
  const reference = editor.locator('.cm-reference.cm-reference-legal')
  await expect(reference).toHaveText('legal://')
  await options.filter({ hasText: target }).click()
  await expect(reference).toHaveText(`legal://${target}/`)
  await expect.poll(async () => (await policy_draft(page, key))?.source).toBe(source(`legal://${target}/`))
  await expect(options.locator('.cm-completionLabel')).toHaveText([title, title])
  await expect(options.locator('.cm-completionDetail')).toHaveText(['最新版', '第 1 版'])
  await options.first().click()
  const address = `legal-id://${id}/latest`
  await expect(reference).toHaveText(address)
  await expect_reference_path(reference, `legal://${target}/latest`)
  await expect.poll(async () => (await policy_draft(page, key))?.source).toBe(source(address))
})
