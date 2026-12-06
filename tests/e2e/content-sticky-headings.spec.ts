import { expect } from '@playwright/test'
import { create_story, html_document, login, ready, start_case_timing, test } from '../support/e2e-browser'

test('a higher-level heading covers an exiting lower-level heading', async ({ page }) => {
  const timing = start_case_timing(test.info().title)
  await login(page)
  timing.mark('login')
  const { id, title } = await create_story(page)
  timing.mark('create_story')
  await page.goto(`/content/${id}/edit`)
  await ready(page)
  timing.mark('editor_ready')
  const paragraphs = Array.from({ length: 30 }, (_, index) => `<p>Paragraph ${index}</p>`).join('\n\n')
  const levels = ['Third', 'Fourth', 'Fifth', 'Sixth'].map((label, index) => `<h${index + 3}>${label} level</h${index + 3}>`).join('\n\n')
  const body = `<h1>First chapter</h1>\n\n<h2>Exiting subsection</h2>\n\n${levels}\n\n${paragraphs}\n\n<h2>Next subsection</h2>\n\n${paragraphs}`
  await page.getByRole('textbox', { name: '档案 STML 编辑器', exact: true }).fill(html_document(title, body))
  timing.mark('fill_editor')
  await page.getByRole('button', { name: '发布', exact: true }).click()
  timing.mark('click_publish')
  await expect(page.getByText('档案已发布', { exact: true })).toBeVisible()
  timing.mark('publish_confirmation')
  await page.goto(`/content/${id}`)
  await ready(page)
  timing.mark('story_ready')
  expect(await page.locator('.story-body :is(h1,h2,h3,h4,h5,h6)').evaluateAll(nodes => nodes.map(node => getComputedStyle(node).zIndex))).toEqual(['30', '29', '28', '27', '26', '25', '29'])

  const overlap = await page.evaluate(async () => {
    const lower = [... document.querySelectorAll<HTMLElement>('.story-body h2')].find(heading => heading.textContent === 'Exiting subsection')!
    const higher = [... document.querySelectorAll<HTMLElement>('.story-body h1')].find(heading => heading.textContent === 'First chapter')!
    const next = [... document.querySelectorAll<HTMLElement>('.story-body h2')].find(heading => heading.textContent === 'Next subsection')!
    const end = next.getBoundingClientRect().top + window.scrollY
    for (let scroll = Math.max(0, end - window.innerHeight); scroll <= end; scroll += 2) {
      window.scrollTo(0, scroll)
      await new Promise(requestAnimationFrame)
      const a = higher.getBoundingClientRect()
      const b = lower.getBoundingClientRect()
      const top = Math.max(a.top, b.top)
      const bottom = Math.min(a.bottom, b.bottom)
      if (bottom - top > 4) {
        const x = Math.max(a.left, b.left, 0) + 10
        return {
          on_top: document.elementFromPoint(x, top + 2) === higher,
          background: getComputedStyle(higher).backgroundColor,
        }
      }
    }
    return null
  })
  expect(overlap).not.toBeNull()
  expect(overlap?.on_top).toBe(true)
  expect(overlap?.background).toBe('rgb(255, 255, 255)')
  timing.mark('heading_overlap')

  // The fullscreen editor permits scrolling past the final line. Reproduce
  // that space here and check the last heading before its text has exited.
  await page.locator('.story-body').evaluate((body) => {
    body.style.paddingBottom = `${window.innerHeight}px`
  })
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await page.waitForFunction(() => {
    const container = document.querySelector('.story-body')?.closest('.my-height-transition')
    return container && getComputedStyle(container).overflowY === 'visible'
  })
  const tail = await page.evaluate(async () => {
    const body = document.querySelector<HTMLElement>('.story-body')!
    const heading = [... body.querySelectorAll<HTMLElement>('h2')].find(item => item.textContent === 'Next subsection')!
    const paragraph = [... body.querySelectorAll<HTMLElement>('p')].at(- 1)!
    const dock = Number.parseFloat(getComputedStyle(heading).top)
    const end = paragraph.getBoundingClientRect().bottom + window.scrollY
    window.scrollTo(0, end - dock - heading.offsetHeight - 2)
    await new Promise(requestAnimationFrame)
    return {
      dock,
      top: heading.getBoundingClientRect().top,
      heading_bottom: heading.getBoundingClientRect().bottom,
      text_bottom: paragraph.getBoundingClientRect().bottom,
    }
  })
  expect(tail.text_bottom).toBeGreaterThan(tail.heading_bottom)
  expect(Math.abs(tail.top - tail.dock), JSON.stringify(tail)).toBeLessThanOrEqual(1)
  timing.finish('tail_assertions')
})
