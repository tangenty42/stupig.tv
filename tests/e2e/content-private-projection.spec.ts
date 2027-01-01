import type { ContentStoryBody } from '@shared/types/content'
import { expect } from '@playwright/test'
import { content_query, create_story, draft_timeout, html_document, login, ready, test } from '../support/e2e-browser'

test('blocks publication on an uncertain private boundary and keeps private source out of guest responses', async ({ page, browser }) => {
  test.setTimeout(180_000)
  await login(page)
  const story = await create_story(page)
  const input = { id: Number(story.id) }
  const editor = page.getByRole('textbox', { name: '档案 STML 编辑器', exact: true })
  const save = page.getByRole('button', { name: '发布', exact: true })
  const private_text = 'E2E PRIVATE HTML SENTINEL'
  const public_tail = 'E2E public tail remains visible'
  const private_content = ['<good>', '  <!-- </good> -->', '  <pre><code>', '    &lt;/good&gt;', '  </code></pre>', `  <p>${private_text}</p>`].join('\n')

  await editor.fill(html_document(story.title, private_content))
  await save.click()
  await expect(page.getByRole('button', { name: /E28 <good> 缺少配对的 <\/good>/u })).toBeVisible()
  expect(JSON.stringify((await content_query<ContentStoryBody>(page, 'getStoryBody', input)).html)).toContain('E2E initial body')

  await editor.fill(html_document(story.title, `${private_content}\n</good>\n\n<p>${public_tail}</p>`))
  await save.click()
  await expect.poll(async () => JSON.stringify((await content_query<ContentStoryBody>(page, 'getStoryBody', input)).html), { timeout: draft_timeout })
    .toContain(private_text)

  const guest = await browser.newContext({ baseURL: new URL(page.url()).origin })
  try {
    const api = await guest.request.get(`/api/trpc/content.getStoryBody?input=${encodeURIComponent(JSON.stringify(input))}`)
    expect(api.ok()).toBe(true)
    expect(api.headers()['cache-control']).toContain('no-store')
    const payload = await api.text()
    expect(payload).not.toContain(private_text)
    expect(payload).toContain(public_tail)
    const body = JSON.parse(payload).result.data as ContentStoryBody
    expect(body).toMatchObject({ has_private: true, private_readable: false })
    expect(body).not.toHaveProperty('source')
    expect(body).not.toHaveProperty('markdown')
    expect(body.html?.nodes).toContainEqual({ type: 'redacted', placement: 'block' })

    const guest_page = await guest.newPage()
    const document = await guest_page.goto(`/story/${story.id}`)
    expect(document!.headers()['cache-control']).toContain('no-store')
    expect(await document!.text()).not.toContain(private_text)
    await ready(guest_page)
    await expect(guest_page.locator('.story-body')).toContainText(public_tail)
    await expect(guest_page.locator('.story-body')).toContainText('你无权查看此处的机密内容')
  }
  finally {
    await guest.close()
  }
})
