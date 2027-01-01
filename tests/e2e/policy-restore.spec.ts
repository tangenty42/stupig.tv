import { expect } from '@playwright/test'
import { draft_source_format, new_draft_identity } from '@shared/content-draft'
import { draft_timeout, login, ready_to_interact, test } from '../support/e2e-browser'
import { policy_mutation_input, policy_versions, publish_sample, seed_policy } from '../support/policies'

interface LeaseRequest {
  key: string
  page_id: string
  token: string
  release?: boolean
}

test('confirmed policy restoration is consumed across reloads and browser history', async ({ page }) => {
  await login(page, undefined, undefined, ready_to_interact)
  const key = 'new'
  await seed_policy(key, 'notice')
  await publish_sample(page, key, '恢复工作流协议')
  const detail = `/legal/${key}`
  const edit = `${detail}/edit`
  const detail_url = new RegExp(`${detail}$`, 'u')
  const edit_url = new RegExp(`${edit}$`, 'u')
  const editor = page.getByRole('textbox', { name: '协议 STML 编辑器' })
  const save = page.getByRole('button', { name: '保存草稿', exact: true })
  const versions = () => policy_versions(page, key)
  const draft = async () => (await versions()).find(version => version.version === null)
  const official = (await versions()).find(version => version.version === 1)!
  async function confirm_restore() {
    await page.locator(`a.story-card[href="/legal/${key}/1"]`).click()
    await page.getByRole('button', { name: '恢复为新草稿' }).click()
    await page.locator('.p-confirmpopup-accept-button').click()
  }
  const lease = (data: LeaseRequest) => page.request.post('/api/trpc/admin.policies.editLease', { data: { ... data, source_format: draft_source_format } })
  await page.goto(edit)
  await ready_to_interact(page)
  await page.getByRole('dialog', { name: '隐私与协议' }).getByRole('button', { name: '我已知悉' }).click()
  await expect(editor).toBeEditable()
  await editor.fill('---\ntitle: 协议\nsummary: ""\n---\n<p></p>')
  const diagnostic = page.locator('[aria-label="协议诊断"] .editor-diagnostic-row[data-severity="error"]')
  await expect(diagnostic.locator('.editor-diagnostic-code')).toHaveText('LE01')
  await expect(diagnostic).toContainText('summary')
  await expect(page.locator('.story-header-band h1')).toHaveText('—')
  const original_draft = official.source.replace('隔离测试正文', '已存在的草稿')
  await editor.fill(original_draft)
  await expect(save).toHaveCount(0)
  await expect.poll(async () => (await draft())?.source).toBe(original_draft)
  await page.getByRole('link', { name: '返回协议详情' }).click()
  await expect(page).toHaveURL(detail_url)

  const saved_sources: string[] = []
  page.on('response', (response) => {
    const input = policy_mutation_input<{ source: string }>(response.request(), 'saveDraft')
    if (response.ok() && input)
      saved_sources.push(input.source)
  })
  for (const manual of [false, true]) {
    const before = (await draft())!
    const start = saved_sources.length
    await confirm_restore()
    await expect(editor).toBeEditable()
    await expect(editor).toContainText('隔离测试正文')
    const updated = official.source.replace('隔离测试正文', manual ? '恢复后手动保存' : '恢复后自动保存')
    await editor.fill(updated)
    if (manual)
      await editor.press('Control+s')
    // Ctrl+S repairs the missing blank line and final newline. Autosave preserves both.
    const expected = manual ? `${updated.replace('---\n<p>', '---\n\n<p>')}\n` : updated
    await expect.poll(draft).toMatchObject({ source: expected, restored_id: official.id })
    const confirmed = await draft()
    const writes = saved_sources.slice(start)
    expect(writes).toEqual(writes.length === 1 ? [expected] : [official.source, expected])
    expect(confirmed!.revision).toBe(before.revision + writes.length)
    await page.reload()
    await ready_to_interact(page)
    await expect(editor).toBeEditable({ timeout: draft_timeout })
    await page.getByRole('link', { name: '返回协议详情' }).click()
    await expect(page).toHaveURL(detail_url)
    expect(await draft()).toEqual(confirmed)
    await page.goBack()
    await expect(page).toHaveURL(edit_url)
    await expect(editor).toBeEditable()
    await expect(editor).toContainText(manual ? '恢复后手动保存' : '恢复后自动保存')
    await page.goForward()
    await expect(page).toHaveURL(detail_url)
    await expect(page.locator(`a.story-card[href="${detail}/1"]`)).toBeVisible()
    await expect(page.locator(`a.story-card[href="${edit}"]`)).toBeVisible()
    expect(await draft()).toEqual(confirmed)
  }

  const confirmed = await draft()
  await page.goto(`${edit}?restore=${official.id}`)
  await ready_to_interact(page)
  await expect(editor).toContainText('恢复后手动保存')
  await expect(page).toHaveURL(edit_url)
  await page.getByRole('link', { name: '返回协议详情' }).click()
  await expect(page).toHaveURL(detail_url)
  expect(await draft()).toEqual(confirmed)

  const other = { key, ... new_draft_identity() }
  const held = await lease(other)
  expect(held.ok()).toBe(true)
  const { epoch, owned } = (await held.json()).result.data
  expect(owned).toBe(true)
  await confirm_restore()
  await expect(editor).toContainText('隔离测试正文')
  await expect(editor).not.toBeEditable()
  await expect(save).toHaveCount(0)
  const writesBeforeShortcut = saved_sources.length
  await editor.press('Control+s')
  expect(await draft()).toEqual(confirmed)
  expect(saved_sources).toHaveLength(writesBeforeShortcut)
  const concurrent = official.source.replace('隔离测试正文', '另一编辑权保存的草稿')
  const saved = await page.request.post('/api/trpc/admin.policies.saveDraft', { data: {
    key, draft_id: confirmed!.id, base_id: official.id, revision: confirmed!.revision, source: concurrent,
    source_format: draft_source_format, lease: { page_id: other.page_id, token: other.token, epoch },
  } })
  expect(saved.ok()).toBe(true)
  expect((await lease({ ... other, release: true })).ok()).toBe(true)
  await expect(page.getByText(/草稿已更新，本地内容已保留/)).toBeVisible()
  await expect(save).toHaveCount(0)
  expect(saved_sources).toHaveLength(writesBeforeShortcut)
  await expect(editor).toContainText('隔离测试正文')
  const newer = await draft()
  await page.getByRole('dialog', { name: '恢复区' }).getByRole('button', { name: '关闭' }).click()
  expect(newer).toMatchObject({ source: concurrent, revision: confirmed!.revision + 1, restored_id: official.id })
  await page.getByRole('link', { name: '返回协议详情' }).click()
  await page.getByRole('button', { name: '离开编辑页' }).click()
  await expect(page).toHaveURL(detail_url)

  await page.route(/\/api\/trpc\/admin\.policies\.authoredSource\?/u, route => route.abort(), { times: 1 })
  await confirm_restore()
  await expect(editor).toHaveText(/另一编辑权保存的草稿/u)
  await page.getByRole('link', { name: '返回协议详情' }).click()
  await expect(page).toHaveURL(detail_url)
  expect(await draft()).toEqual(newer)
})
