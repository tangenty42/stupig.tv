import { expect } from '@playwright/test'
import { draft_timeout, expect_recovery_copy, login, ready_to_interact, set_page_visibility, test } from '../support/e2e-browser'
import { open_policy_editor, policy_draft, policy_mutation_input, seed_policy } from '../support/policies'

test('retries after a short outage but requires an explicit merge after a policy takeover', async ({ page, context, browser, baseURL }) => {
  const key = 'draft_reconnect'
  await seed_policy(key, 'document')
  await login(page, undefined, undefined, ready_to_interact)
  const editor = await open_policy_editor(page, key)
  await expect(editor).toBeEditable()
  const initial = '---\ntitle: 协议重连\n---\n<p>短暂断网</p>'
  const local = initial.replace('短暂断网', '离线本地修改')
  const remote = initial.replace('短暂断网', '另一页写入的修改')
  const peer = await browser.newContext({ baseURL, storageState: await context.storageState() })
  const disconnect = async (text: string) => {
    // An initial subscription refresh can renew the lease while we type. Cut the
    // network at the save so a failed renewal cannot lock an untouched editor.
    await page.route('**/api/trpc/**saveDraft**', async (route) => {
      expect(policy_mutation_input<{ source: string }>(route.request(), 'saveDraft')?.source).toBe(text)
      await context.setOffline(true)
      await route.abort('internetdisconnected')
    }, { times: 1 })
    const failed = page.waitForEvent('requestfailed', request => policy_mutation_input<{ source: string }>(request, 'saveDraft')?.source === text)
    await editor.fill(text)
    await failed
    await expect(editor).not.toBeEditable()
    await expect_recovery_copy(page, text)
  }
  try {
    const second = await peer.newPage()
    const draft = () => policy_draft(second, key)
    await disconnect(initial)
    expect(await draft()).toBeUndefined()
    await context.setOffline(false)
    await expect.poll(draft).toMatchObject({ source: initial, revision: 1 })
    await expect(editor).toBeEditable()
    const writer = await open_policy_editor(second, key)
    await expect(writer).toContainText('短暂断网')
    await expect(writer).not.toBeEditable()

    await disconnect(local)
    await expect(writer).toBeEditable({ timeout: draft_timeout + 10000 })
    await writer.fill(remote)
    await expect.poll(draft).toMatchObject({ source: remote, revision: 2 })
    const writes: number[] = []
    page.on('request', (request) => {
      const save = policy_mutation_input<{ revision: number }>(request, 'saveDraft')
      if (save)
        writes.push(save.revision)
    })
    await context.setOffline(false)
    const merge = page.getByRole('button', { name: '采用最新修订号并保留本地文本' })
    await expect(merge).toBeVisible()
    await expect(merge).toBeDisabled()
    await expect_recovery_copy(page, local)
    await expect(editor).toContainText('离线本地修改')
    await set_page_visibility(second, 'hidden')
    await expect(merge).toBeEnabled({ timeout: draft_timeout })
    await page.keyboard.press('Control+s')
    expect(await draft()).toMatchObject({ source: remote, revision: 2 })
    expect(writes).toEqual([])
    await merge.click()
    await expect.poll(draft).toMatchObject({ source: local, revision: 3 })
    expect(writes).toEqual([2])
    await expect(merge).toHaveCount(0)
    await set_page_visibility(second, 'visible')
    await expect(writer).toContainText('离线本地修改')
    await expect(writer).not.toBeEditable()
  }
  finally {
    await context.setOffline(false)
    await peer.close()
  }
})
