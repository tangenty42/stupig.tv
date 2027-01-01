import { expect } from '@playwright/test'
import { create_story, login, logout, ready, test } from '../support/e2e-browser'

test('published HTML keeps its list, table, preformatted text, links and player logos through hydration', async ({ page, context }) => {
  await login(page)
  const inner = 'https://example.test/ssr-links/inner'
  const outer = 'https://example.test/ssr-links/outer'
  const player = 'https://player.bilibili.com/player.html'
  await page.route(`${player}*`, route => route.fulfill({ contentType: 'text/html', body: '<title>Player</title>' }))
  const source = [
    '<ul><li>第一层<ol><li>第二层</li></ol></li></ul>',
    '<dl><dt>术语</dt><dd><dl><dt>子术语</dt><dd>子解释</dd></dl></dd></dl>',
    '<table><colgroup>&#13;<col span="2"></colgroup><tr><td>A&nbsp;B</td>&#13;<td>C&#x3000;D</td></tr></table>',
    '<pre id="preformatted">&#10;等宽文本</pre>',
    `<p><a id="bookmark"><a href="${inner}">内部链接</a></a></p>`,
    `<p><link-card src="${outer}"><link-card src="${inner}">内层卡片</link-card></link-card></p>`,
    `<p><a href="${outer}" id="mixed">原生外层 <link-card src="${inner}">内层链接</link-card></a></p>`,
    '<p><a href="#after-structure">原生页内定位</a> <link-card src="#bookmark">卡片页内定位</link-card></p>',
    '<blockquote id="quote" var="warning" title="注意 &lt;b&gt;原文&lt;/b&gt;"><p>正文第一段</p></blockquote>',
    `<p><iframe-card src="${player}?e2e=first">视频一</iframe-card></p>`,
    `<carousel><iframe-card src="${player}?e2e=second">视频二</iframe-card></carousel>`,
    '<p id="after-structure">正文末段</p>',
  ].join('\n\n')
  const { id } = await create_story(page, source)
  await logout(page)

  const scripts = Promise.withResolvers<void>()
  await page.route('**/_nuxt/*.js', async (route) => {
    await scripts.promise
    await route.continue()
  })
  const mismatches: string[] = []
  page.on('console', (message) => {
    if (/hydration.*mismatch/i.test(message.text()))
      mismatches.push(message.text())
  })
  const body = page.locator('.story-body')
  const pre = body.locator(':scope > pre#preformatted')
  try {
    await page.goto(`/story/${id}`, { waitUntil: 'commit' })
    await expect(body.locator('#after-structure')).toHaveText('正文末段')
    await expect(body.locator('ul > li > ol > li')).toHaveText('第二层')
    await expect(body.locator('dl > dd > dl > dd')).toHaveText('子解释')
    await expect(body.locator(':scope > table > colgroup > col')).toHaveAttribute('span', '2')
    expect(await body.locator(':scope > table > tbody > tr > td').allTextContents()).toEqual(['A\u00A0B', 'C\u3000D'])
    expect(await pre.textContent()).toBe('\n等宽文本')
    await expect(body.locator('#bookmark')).not.toHaveRole('link')
    await expect(body.locator('a#bookmark + a')).toHaveAttribute('href', inner)
    await expect(body.locator('a#mixed')).toHaveText('原生外层')
    await expect(body.locator('a#mixed + a.link-chip > .link-card-open')).toBeVisible()
    await expect(body.locator('a a')).toHaveCount(0)
    await expect(body.getByRole('link', { name: '内部链接' })).toHaveCSS('text-decoration-line', 'underline')
    await expect(body.getByRole('link', { name: '打开外层链接' })).toHaveAttribute('href', outer)
    const quote = body.locator('#quote')
    await expect(quote.locator('.markdown-alert-title')).toHaveText('注意 <b>原文</b>')
    await expect(quote.locator('b')).toHaveCount(0)
    await expect(quote.locator('p').filter({ hasText: '正文第一段' })).toHaveCount(1)
    await expect(body.locator('.card-brand-label > svg.card-brand-logo:has(path)')).toHaveCount(2)
    const nodes = await body.evaluateHandle(root => [root, ... root.querySelectorAll('li, dt, dd, table, colgroup, tbody, td, pre, p, #bookmark, a, #quote, .markdown-alert-title, svg.card-brand-logo')])
    try {
      scripts.resolve()
      await ready(page)
      expect(await nodes.evaluate(nodes => nodes.every(node => node.isConnected))).toBe(true)
      expect(await pre.textContent()).toBe('\n等宽文本')
      await expect(page.locator('#after-structure')).toHaveCount(1)
      expect(mismatches).toEqual([])
    }
    finally {
      await nodes.dispose()
    }
  }
  finally {
    scripts.resolve()
  }

  for (const [name, id] of [['原生页内定位', 'after-structure'], ['卡片页内定位', 'bookmark']] as const) {
    await body.getByRole('link', { name, exact: true }).click()
    await expect(body.locator(':target')).toHaveAttribute('id', id)
  }
  await context.route('https://example.test/ssr-links/**', route => route.fulfill({ contentType: 'text/plain', body: 'link target' }))
  for (const [name, url] of [['内层卡片', inner], ['打开外层链接', outer]] as const) {
    const [popup] = await Promise.all([
      page.waitForEvent('popup'),
      body.getByRole('link', { name, exact: true }).locator('.link-card-open').click(),
    ])
    await expect(popup).toHaveURL(url)
    await popup.close()
  }
  await body.getByRole('link', { name: '内部链接' }).press('Enter')
  await expect(page).toHaveURL(inner)
})
