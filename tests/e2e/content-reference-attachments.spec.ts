import type { ContentStoryBody } from '@shared/types/content'
import type { DraftResult } from '@shared/types/content-draft'
import { randomUUID } from 'node:crypto'
import { expect } from '@playwright/test'
import { content_mutation, content_query, create_story, draft_timeout, editor_text, expect_reference_path, html_document, local_storage, login, ready, test } from '../support/e2e-browser'

interface Workspace {
  root_id: number
  nodes: { id: number, path: string, version: string }[]
  attachments: { file_name: string }[]
}

test('a folder rename keeps attachment identities; deleting it lists references and stops publishing', async ({ page, context, browser }) => {
  // Includes fullscreen keyboard history and a second authenticated context.
  test.setTimeout(300_000)
  await login(page)
  const story = await create_story(page)
  await local_storage(page)
  await page.getByLabel('选择上传文件', { exact: true }).first().setInputFiles({ name: 'e2e-note.txt', mimeType: 'text/plain', buffer: Buffer.from('reference test') })
  const id = Number(story.id)
  await expect.poll(async () => (await content_query<Workspace>(page, 'getAttachmentWorkspace', { id })).attachments.some(file => file.file_name === 'e2e-note.txt')).toBe(true)
  let workspace = await content_query<Workspace>(page, 'getAttachmentWorkspace', { id })
  await content_mutation(page, 'executeWorkspaceCommand', { operation: 'create_folder', scope_id: id, request_id: randomUUID(), parent_id: workspace.root_id, name: 'docs' })
  workspace = await content_query<Workspace>(page, 'getAttachmentWorkspace', { id })
  const folder = workspace.nodes.find(node => node.path === 'docs')!
  const file = workspace.nodes.find(node => node.path === 'e2e-note.txt')!
  await content_mutation(page, 'executeWorkspaceCommand', { operation: 'move', scope_id: id, request_id: randomUUID(), parent_id: folder.id, targets: [{ id: file.id, version: file.version }] })

  const editor = page.getByRole('textbox', { name: '档案 STML 编辑器', exact: true })
  const saved = '<link-card src="att://docs/e2e-note.txt?download=1#part">label</link-card> <link-card src="att://docs">folder</link-card>'
  const published_source = html_document(story.title, `<p>${saved}</p>`)
  const stored = (source: string) => source.replace('att://docs/e2e-note.txt', `att-id://${file.id}`).replace('att://docs', `att-id://${folder.id}`)
  const cloud_source = () => content_mutation<DraftResult>(page, 'getDraft', { story_id: id }).then(result => result.snapshot?.source)
  await editor.fill(published_source)
  await expect.poll(cloud_source, { timeout: draft_timeout }).toBe(stored(published_source))
  await editor.blur()
  const literal = editor.locator('.cm-reference-att').first()
  const file_address = `att-id://${file.id}?download=1#part`
  const folder_address = `att-id://${folder.id}?download=1#part`
  await expect(literal).toHaveText(file_address)
  await expect_reference_path(literal, 'att://docs/e2e-note.txt?download=1#part')
  await page.getByRole('button', { name: '全屏编辑', exact: true }).click()
  await literal.click()
  await literal.evaluate((element) => {
    const range = document.createRange()
    range.selectNodeContents(element)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
  })
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe(file_address)
  await page.keyboard.insertText(folder_address)
  await expect(literal).toHaveText(folder_address)
  await expect_reference_path(literal, 'att://docs?download=1#part')
  await page.keyboard.press('Control+z')
  await expect(literal).toHaveText(file_address)
  await page.keyboard.press(process.platform === 'win32' ? 'Control+y' : process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+Shift+z')
  await expect(literal).toHaveText(folder_address)
  await page.keyboard.press('Control+z')
  await expect(literal).toHaveText(file_address)
  await page.getByRole('button', { name: '退出全屏', exact: true }).click()
  await expect.poll(cloud_source, { timeout: draft_timeout }).toBe(stored(published_source))
  await page.getByRole('button', { name: '发布', exact: true }).click()
  // The first publication's toast can still be visible during a second publish.
  const published = () => content_query<ContentStoryBody>(page, 'getStoryBody', { id })
  await expect.poll(async () => (await published()).referenced_attachments).toContain('docs/e2e-note.txt')
  await expect(editor).toBeEditable()
  const unpublished_source = html_document(story.title, `<p>draft survives ${saved}</p>`)
  await editor.fill(stored(unpublished_source))
  await expect.poll(cloud_source, { timeout: draft_timeout }).toBe(stored(unpublished_source))

  const actor_context = await browser.newContext({ storageState: await context.storageState(), baseURL: new URL(page.url()).origin })
  try {
    const actor = await actor_context.newPage()
    await actor.goto(`/story/${id}/edit`)
    await ready(actor)
    const folder_row = () => actor.locator('.folder-row:visible').filter({ hasText: 'docs' }).first()
    await folder_row().click({ button: 'right' })
    await actor.getByRole('menuitem', { name: '重命名', exact: true }).click()
    const rename = actor.getByRole('dialog', { name: '重命名' })
    await rename.getByLabel('名称').fill('renamed')
    await rename.getByRole('button', { name: '确定' }).click()
    await expect.poll(async () => (await published()).referenced_attachments).toContain('renamed/e2e-note.txt')
    await page.bringToFront()
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(literal).toHaveText(file_address)
    await expect_reference_path(literal, 'att://renamed/e2e-note.txt?download=1#part')
    expect(await editor_text(page)).toContain('draft survives')

    await actor.bringToFront()
    await expect_reference_path(actor.locator('.cm-reference-att').first(), 'att://renamed/e2e-note.txt?download=1#part')
    await actor.locator('.folder-row:visible').filter({ hasText: 'renamed' }).first().click({ button: 'right' })
    await actor.getByRole('menuitem', { name: '删除', exact: true }).click()
    const dialog = actor.getByRole('dialog', { name: '空城计？' })
    await expect(dialog.getByRole('region', { name: '正文引用' })).toBeVisible()
    await expect(dialog.getByRole('region', { name: '草稿引用' }).getByText('有引用', { exact: true })).toBeVisible()
    await expect(dialog.getByText('当前未保存的修改', { exact: true })).toHaveCount(0)
    await expect(dialog.getByText('renamed', { exact: false })).toHaveCount(0)
    await dialog.getByRole('button', { name: '仍然删除' }).click()
    await expect.poll(async () => (await content_query<Workspace>(page, 'getAttachmentWorkspace', { id })).nodes.some(node => node.path === 'renamed')).toBe(false)
    await page.bringToFront()
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(literal).toHaveClass(/cm-reference-issue/)
    await expect(literal).toHaveText(file_address)
    await expect(page.getByRole('button', { name: '发布', exact: true })).toBeDisabled()
    expect(await cloud_source()).toBe(stored(unpublished_source))
  }
  finally {
    await actor_context.close()
  }
})
