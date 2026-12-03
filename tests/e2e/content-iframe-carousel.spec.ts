import { expect } from '@playwright/test'
import { html_document, login, ready, test } from '../support/e2e-browser'

test('renders an HTTPS iframe alongside an image and rejects the retired player scheme', async ({ page }) => {
  let release_player!: () => void
  const loading = new Promise<void>(resolve => release_player = resolve)
  await page.route('https://player.bilibili.com/player.html*', async (route) => {
    await loading
    await route.fulfill({ contentType: 'text/html', body: '<html><body>Player ready</body></html>' })
  })
  await login(page)
  await page.goto('/content/new/edit')
  await ready(page)
  const editor = page.getByRole('textbox', { name: '档案 STML 编辑器', exact: true })
  await expect(editor).toBeEditable()
  await page.getByRole('button', { name: '全屏编辑' }).click()
  await expect(page.getByRole('button', { name: '退出全屏' })).toBeVisible()
  const target = 'https://player.bilibili.com/player.html?bvid=BV1Pvnd6JEVD'
  const retired_target = 'iframe://player.bilibili.com/player.html?bvid=BV1Pvnd6JEVD'
  await editor.fill(html_document('E2E iframe', `<carousel>\n  <image-card src="https://example.com/image.png">图片</image-card>\n  <iframe-card src="${target}">视频</iframe-card>\n</carousel>\n\n<iframe-card id="retired-player" src="${retired_target}">旧协议视频</iframe-card>`))
  const carousel = page.locator('.story-body .image-carousel')
  await expect(carousel.locator('.carousel-item')).toHaveCount(2)
  await expect(carousel.locator('.carousel-item iframe')).toHaveAttribute('src', target)
  await expect(carousel.locator('.carousel-caption').last()).toHaveText('视频')
  const error = page.locator('[aria-label="档案诊断"] button[data-severity="error"]').filter({ hasText: 'E43' })
  await expect(error).toContainText('请在 src 中填写受支持的嵌入地址')
  const retired_player = page.locator('#retired-player')
  await expect(retired_player.getByRole('img', { name: '渲染失败：嵌入内容不可用' })).toBeVisible()
  await expect(retired_player.locator('iframe')).toHaveCount(0)
  const frame = carousel.locator('.iframe-frame')
  await expect(frame).toHaveAttribute('aria-busy', 'true')
  await expect(frame.locator('.image-loading-mask')).toBeVisible()
  await expect(frame.locator('.image-loading-mask .iconify')).toHaveCSS('animation-name', 'image-loading-spin')
  expect(await frame.evaluate(element => getComputedStyle(element, '::before').animationName)).toBe('image-placeholder-breathe')
  const ratio = await frame.locator('iframe').evaluate((element) => {
    const rect = element.getBoundingClientRect()
    return rect.width / rect.height
  })
  expect(ratio).toBeCloseTo(16 / 9, 1)
  release_player()
  await expect(frame).toHaveAttribute('data-image-loaded', '')
  await expect(frame.locator('.image-loading-mask')).toBeHidden()
  await expect(frame.locator('iframe')).toHaveCSS('opacity', '1')
})
