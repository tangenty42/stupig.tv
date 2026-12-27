import { expect } from '@playwright/test'
import { editor_text, ready_to_interact, test } from '../support/e2e-browser'

test('drops only on allowed slots and single-value attachment references', async ({ page }) => {
  await page.goto('/attachment-drop')
  await ready_to_interact(page)
  const editor = page.getByRole('textbox', { name: '档案 STML 编辑器', exact: true })
  const source = '---\ntitle: 测试\ncover: # 封面\n---\n\n<p>正文</p>\n'
  const output = page.getByTestId('source')
  await expect(editor).toBeEditable()
  await page.getByRole('button', { name: '全屏编辑', exact: true }).click()
  const row = (name: string) => page.locator('.editor-attachments-pane [draggable="true"]').filter({ hasText: name })
  const cover = editor.locator('.cm-line').filter({ hasText: 'cover:' })
  const key = { targetPosition: { x: 18, y: 9 } }
  await row('note.txt').dragTo(cover, key)
  await expect(page.getByText('封面只能拖入一张非机密图片', { exact: true })).toBeVisible()
  expect(await editor_text(page)).toBe(source.trimEnd())

  await row('两个附件').dragTo(cover, key)
  expect(await editor_text(page)).toBe(source.trimEnd())
  await row('cover.png').dragTo(cover, key)
  const address = cover.locator('.cm-reference-att')
  await expect(address).toHaveText('att-id://42')
  const with_cover = source.replace('cover:', 'cover: att-id://42')
  await expect(output).toHaveJSProperty('textContent', with_cover)

  await address.hover()
  await expect(page.locator('.cm-reference-path')).toHaveText('att://cover.png')
  expect(await editor_text(page)).toBe(with_cover.trimEnd())
  await row('两个附件').dragTo(editor.locator('.cm-line').filter({ hasText: '<p>正文</p>' }), { targetPosition: { x: 1, y: 8 } })
  const carousel = '<carousel><image-card src="att-id://42" /><file-card src="att-id://43" /></carousel>'
  await expect(output).toHaveJSProperty('textContent', with_cover.replace('<p>', `${carousel}<p>`))
  const file = editor.locator('.cm-reference-att').filter({ hasText: 'att-id://43' })
  await row('两个附件').dragTo(file)
  await expect(page.getByText('src 只能拖入一个附件', { exact: true })).toBeVisible()
  await expect(file).toHaveText('att-id://43')
  await row('cover.png').dragTo(file)
  await expect(output).toHaveJSProperty('textContent', with_cover.replace('<p>', `${carousel.replace('://43', '://42')}<p>`))
  await page.keyboard.press('ControlOrMeta+z')
  await expect(output).toHaveJSProperty('textContent', with_cover.replace('<p>', `${carousel}<p>`))
  await page.keyboard.press('ControlOrMeta+z')
  await expect(output).toHaveJSProperty('textContent', with_cover)
})
