import type { ContentStoryBody } from '@shared/types/content'
import { readFile } from 'node:fs/promises'
import { expect } from '@playwright/test'
import sharp from 'sharp'
import { content_query, create_story, draft_timeout, html_document, login, ready, test } from '../support/e2e-browser'

type CoverDecodeWindow = Window & { __COVER_DECODE__?: { native_ready: boolean, completed: boolean, release: () => void } }

test('each column keeps equal rating insets at its own first and last card', async ({ page }) => {
  await page.goto('/stml-layout?ratings=1')
  await ready(page)
  const columns = page.locator('[data-story-list] > div')
  await expect(columns.locator('.story-card')).toHaveCount(11)
  for (let rank = 1; rank <= 5; rank ++) {
    const source = await readFile(`public/imgs/ratings/${6 - rank}.svg`, 'utf8')
    const view_box = source.match(/viewBox="([^"]+)"/)![1]!
    const [, , width, height] = view_box.split(' ').map(Number)
    const mark = columns.locator(`[data-rating="${rank}"] .story-watermark-image`).first()
    const mask = await mark.locator('.story-watermark-mask').evaluate(node => getComputedStyle(node).maskImage)
    const url = mask.match(/^url\("([^"]+)"\)$/)![1]!
    expect(new URL(url).pathname).toBe(`/imgs/ratings/${6 - rank}.svg`)
    const response = await page.request.get(url)
    expect(response.ok()).toBe(true)
    expect(await response.text()).toContain(`viewBox="${view_box}"`)
    await expect.poll(() => mark.evaluate((node) => {
      const rect = node.getBoundingClientRect()
      return rect.width / rect.height
    })).toBeCloseTo(width! / height!, 2)
  }
  for (const width of [1100, 375]) {
    await page.setViewportSize({ width, height: 720 })
    await page.evaluate(() => window.scrollTo(0, 0))
    await expect(columns).toHaveCount(width === 1100 ? 2 : 1)
    for (const edge of ['top', 'bottom'] as const) {
      if (edge === 'bottom')
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
      for (const column of await columns.all()) {
        const marks = column.locator('.story-watermark-image')
        const mark = edge === 'top' ? marks.first() : marks.last()
        await expect(mark).toHaveCSS('filter', 'blur(0px)')
        await expect(edge === 'top' ? marks.last() : marks.first()).toHaveCSS('opacity', '0')
        await expect.poll(() => mark.evaluate((node, side) => {
          const card = node.closest('.story-card')!.getBoundingClientRect()
          const rect = node.getBoundingClientRect()
          return [Math.round(Math.abs(rect[side] - card[side])), Math.round(card.right - rect.right)]
        }, edge)).toEqual([14, 14])
      }
    }
  }
})

test('column ratings rise through the gutter and hand off at the same screen height', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 720 })
  await page.goto('/stml-layout?ratings=1&tail=1')
  await ready(page)
  const columns = page.locator('[data-story-list] > div')
  await expect(columns).toHaveCount(2)
  for (const column of await columns.all()) {
    await page.evaluate(() => window.scrollTo(0, 0))
    const cards = column.locator('.story-card')
    const active = column.locator('.story-watermark[data-visible]')
    const top = await cards.first().evaluate(node => node.getBoundingClientRect().top)
    const entry = Math.min(top, 360)
    for (const index of [0, 1, 2]) {
      const card = cards.nth(index)
      const mark = card.locator('.story-watermark-image')
      const y = () => mark.evaluate(node => node.getBoundingClientRect().top)
      const start = await card.evaluate(node => node.getBoundingClientRect().top + scrollY) - entry
      const end = await cards.nth(index + 1).evaluate(node => node.getBoundingClientRect().top + scrollY) - entry
      await page.evaluate(offset => window.scrollTo(0, offset), start)
      await expect.poll(y).toBeCloseTo(entry + 14, 0)
      await expect(card.locator('[data-visible].story-watermark')).toHaveCount(1)
      await page.evaluate(offset => window.scrollTo(0, offset), Math.floor((start + end) / 2))
      await expect.poll(y).toBeLessThan(entry)
      const middle = await y()
      await page.evaluate(offset => window.scrollTo(0, offset), end - 1)
      await expect.poll(y).toBeLessThan(middle)
      await expect(active).toHaveCount(1)
      await expect(card.locator('[data-visible].story-watermark')).toHaveCount(1)
      await expect.poll(() => mark.evaluate(node => node.closest('.story-card')!.getBoundingClientRect().bottom - node.getBoundingClientRect().bottom)).toBeLessThan(15)
      await page.evaluate(offset => window.scrollTo(0, offset), end)
      await expect(cards.nth(index + 1).locator('[data-visible].story-watermark')).toHaveCount(1)
      await expect(active).toHaveCount(1)
    }
  }
})

test('embedded ratings stay between the brand and caption and stick during reverse scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 720 })
  await page.goto('/stml-layout?embeddedRatings=1')
  await ready(page)
  const cards = page.locator('.story-body .story-card')
  await expect(cards).toHaveCount(2)
  for (const card of await cards.all()) {
    const mark = card.locator('.story-watermark-image')
    const summary = card.locator('.story-card-summary')
    const { y, height } = await summary.evaluate((node) => {
      const bounds = node.getBoundingClientRect()
      return { y: bounds.top + scrollY, height: bounds.height }
    })
    await page.evaluate(offset => window.scrollTo(0, offset), y - 350)
    await expect(mark).toHaveCSS('position', 'sticky')
    await expect(mark).toHaveCSS('filter', 'blur(0px)')
    await expect.poll(() => mark.evaluate(node => node.getBoundingClientRect().top - node.closest('.story-card')!.querySelector('.card-brand')!.getBoundingClientRect().bottom)).toBeCloseTo(14, 0)
    for (const delta of [0, 9, - 8, 0]) {
      await page.evaluate(offset => window.scrollTo(0, offset), y + height / 2 - 360 + delta)
      await expect.poll(() => mark.evaluate((node) => {
        const rect = node.getBoundingClientRect()
        return rect.top + rect.height / 2
      })).toBeCloseTo(360, 0)
    }
    await page.evaluate(offset => window.scrollTo(0, offset), y + height - 370)
    await expect.poll(() => mark.evaluate(node => node.closest('.story-card-summary')!.getBoundingClientRect().bottom - node.getBoundingClientRect().bottom)).toBeCloseTo(14, 0)
  }
})

test('a single rating moves up on scroll and follows the last edge before leaving the viewport', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 720 })
  await page.goto('/stml-layout?loading=1')
  await ready(page)
  const card = page.getByTestId('loading-list').locator('.story-card')
  const mark = card.locator('.story-watermark-image')
  const mask = mark.locator('.story-watermark-mask')
  await expect(mask).toHaveCSS('mask-image', /\/imgs\/ratings\/3\.svg"\)$/)
  await expect(mask).toHaveCSS('background-color', 'rgb(0, 0, 0)')
  await expect(mask).toHaveCSS('pointer-events', 'none')
  await expect(mark).toHaveCSS('filter', 'blur(0px)')
  await expect(mark).toHaveCSS('transition-property', 'opacity, filter')
  await expect(mark).not.toHaveCSS('transition-duration', '0s')
  const top = await card.evaluate(node => node.getBoundingClientRect().top)
  await expect.poll(() => mark.evaluate(node => node.getBoundingClientRect().top)).toBeCloseTo(top + 14, 0)
  await expect(mark).toHaveCSS('position', 'sticky')
  await page.evaluate(() => window.scrollTo(0, 100))
  await expect.poll(() => mark.evaluate(node => node.getBoundingClientRect().top)).toBeLessThan(top + 14)
  await card.evaluate(node => window.scrollBy(0, node.getBoundingClientRect().bottom - 150))
  await expect.poll(() => mark.evaluate(node => node.getBoundingClientRect().bottom)).toBeCloseTo(136, 0)
  await card.evaluate(node => window.scrollBy(0, node.getBoundingClientRect().bottom + 10))
  await expect(mark).toHaveCSS('opacity', '0')
  await expect(mark).toHaveCSS('filter', 'blur(10px)')
  await page.setViewportSize({ width: 375, height: 620 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.evaluate(() => window.scrollTo(0, 0))
  await expect(mark).toHaveCSS('transition-duration', '0s')
  await expect(mark).toHaveCSS('filter', 'blur(0px)')
  await expect.poll(() => mark.evaluate(node => node.getBoundingClientRect().top - node.closest('.story-card')!.getBoundingClientRect().top)).toBeCloseTo(14, 0)
})

test('calendar titles, square underlines and continuation arrows share the event color', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 1200 })
  await page.goto('/stml-layout?calendar=1')
  await ready(page)
  const calendars = page.locator('section.p-4 > div').filter({ has: page.locator('a[href="/story/1"]') })
  await expect(calendars).toHaveCount(2)
  const events = (id: number, detail = false) => calendars.nth(Number(detail)).locator(`a[href="/story/${id}"]`)
  const color = (id: number, detail = false) => events(id, detail).first().evaluate(node => getComputedStyle(node).color)
  const active = events(1, true).first()
  await expect(active).toHaveCSS('color', await color(1))
  const line = active.locator('.continues-left')
  await expect(line).toHaveCSS('background-color', await color(1))
  await expect(line).toHaveCSS('border-radius', '0px')
  await expect(line).toHaveCSS('height', '2px')
  const arrow = () => line.evaluate(node => getComputedStyle(node, '::before').bottom)
  expect(await arrow()).toBe('-4px')
  await active.hover()
  await expect(line).toHaveCSS('height', '4px')
  expect(await arrow()).toBe('-4px')
  const muted = await color(3, true)
  const regular = await color(2)
  expect(muted).not.toBe(regular)
  const others = events(2, true)
  await expect(others.first()).toHaveCSS('color', muted)
  await others.first().hover()
  await expect(others.last()).toHaveCSS('color', regular)
  await expect(others.last().locator('.continues-left')).toHaveCSS('background-color', regular)
  await page.mouse.move(0, 0)
  await expect(others.last()).toHaveCSS('color', muted)
})

test('cross-month links extend past the calendar and remain reachable at both scroll limits', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto('/stml-layout?calendar=1')
  await ready(page)
  const calendar = page.locator('section.p-4 > div').first()
  const scroller = calendar.locator('.overflow-x-auto')
  const width = () => scroller.evaluate(node => node.scrollWidth)
  const next = calendar.getByRole('button', { name: '下个月' })
  const links = calendar.getByRole('link', { name: '寒假活动' })

  // December has room inside the grid. January ends on Sunday, February
  // starts on Monday and ends on Sunday, and March only starts on Monday.
  const regular = await width()
  await next.click()
  const one_side = await width()
  expect(one_side).toBeGreaterThan(regular)
  await next.click()
  await expect(links).toHaveCount(4)
  expect(await width()).toBeGreaterThan(one_side)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)

  for (const viewport of [375, 1100]) {
    await page.setViewportSize({ width: viewport, height: 800 })
    await scroller.scrollIntoViewIfNeeded()
    const scrollable = await scroller.evaluate(node => node.scrollWidth > node.clientWidth)
    expect(scrollable).toBe(viewport === 375)
    for (const left of [true, false]) {
      await scroller.evaluate((node, left) => {
        node.scrollLeft = left ? 0 : node.scrollWidth
      }, left)
      const link = left ? links.first() : links.last()
      const day = calendar.getByText(left ? '一' : '日', { exact: true })
      const edge = await day.evaluate((node, left) => node.getBoundingClientRect()[left ? 'left' : 'right'], left)
      const hit = await link.evaluate((node, { left, edge }) => {
        const rect = node.getBoundingClientRect()
        const x = left ? rect.left + 1 : rect.right - 1
        return (left ? x < edge : x > edge) && node.contains(document.elementFromPoint(x, rect.top + rect.height / 2))
      }, { left, edge })
      expect(hit).toBe(true)
    }
  }
  await page.setViewportSize({ width: 375, height: 800 })
  await next.click()
  expect(await width()).toBe(one_side)
})

test('a direct list cover waits for decoding and paints blended pixels through its reveal', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.addInitScript(() => {
    const gate = Promise.withResolvers<void>()
    const state = { native_ready: false, completed: false, release: () => gate.resolve() }
    const target = window as CoverDecodeWindow
    target.__COVER_DECODE__ = state
    const decode = HTMLImageElement.prototype.decode
    HTMLImageElement.prototype.decode = async function () {
      if (! this.src.includes('name=lqip-cover'))
        return decode.call(this)
      await decode.call(this)
      state.native_ready = true
      await gate.promise
      state.completed = true
    }
  })
  const cover = Promise.withResolvers<void>()
  const png = await sharp({ create: { width: 320, height: 800, channels: 3, background: '#165bc4' } }).png().toBuffer()
  await page.route('**/api/e2e-css-image?name=lqip-cover', async (route) => {
    await cover.promise
    await route.fulfill({ contentType: 'image/png', body: png })
  })
  try {
    await page.goto('/stml-layout?loading=1', { waitUntil: 'domcontentloaded' })
    await ready(page)
    const cover_slot = page.locator('.story-card-cover')
    const frame = cover_slot.locator('.img-frame')
    const image = frame.locator('img')
    const card = page.locator('a.story-card').filter({ has: cover_slot })
    await expect(card).toHaveCSS('overflow', 'clip')
    await expect(card).not.toHaveCSS('border-top-left-radius', '0px')
    await expect(card).not.toHaveCSS('border-top-right-radius', '0px')
    await expect(cover_slot).toHaveCSS('border-bottom-left-radius', '0px')
    await expect(cover_slot).toHaveCSS('border-bottom-right-radius', '0px')
    await expect(frame).toHaveAttribute('data-image-slow', '')
    await expect(frame).toHaveCSS('height', '256px')
    await expect(card.locator('button')).toHaveCount(0)
    await expect(card.locator('.story-card-date + .story-views')).toHaveText('浏览量17')
    await expect(frame).toHaveCSS('mask-image', /linear-gradient.*data:image\/svg/)
    const aligned = () => card.evaluate((root) => {
      const box = (selector: string) => root.querySelector(selector)!.getBoundingClientRect()
      const center = (rect: DOMRect) => rect.left + rect.width / 2
      const title = box('.story-card-title')
      const badge = box('.badge')
      const date = box('.story-card-date')
      return badge.top < box('.story-card-cover').bottom && badge.bottom < title.top
        && title.bottom < date.top && date.bottom < box('.story-card-desc').top
        && Math.abs(center(title) - center(root.getBoundingClientRect())) < 1
    })
    await expect.poll(aligned).toBe(true)
    cover.resolve()
    await page.waitForFunction(() => (window as CoverDecodeWindow).__COVER_DECODE__?.native_ready)
    const pending = await frame.evaluate(async (element) => {
      const layer = element.querySelector('.image-lqip')!
      const breathing = layer.getAnimations({ subtree: true }).find(animation => animation instanceof CSSAnimation && animation.animationName === 'image-placeholder-breathe')!
      await new Promise<void>((resolve) => {
        layer.addEventListener('animationiteration', () => resolve(), { once: true })
        breathing.currentTime = 2180
        breathing.play()
      })
      breathing.pause()
      breathing.currentTime = 0
      return { loaded: element.hasAttribute('data-image-loaded'), busy: element.getAttribute('aria-busy'), opacity: getComputedStyle(layer).opacity }
    })
    expect(pending).toEqual({ loaded: false, busy: 'true', opacity: '1' })
    expect(await page.evaluate(() => (window as CoverDecodeWindow).__COVER_DECODE__?.completed)).toBe(false)
    const pixel = async () => [... await sharp(await frame.screenshot({ animations: 'allow' }))
      .extract({ left: 48, top: 48, width: 1, height: 1 }).removeAlpha().raw().toBuffer()]
    await frame.evaluate((element) => {
      const layer = element.querySelector('.image-lqip')!
      const observer = new MutationObserver(() => {
        if (! element.hasAttribute('data-image-loaded'))
          return
        observer.disconnect()
        void getComputedStyle(layer).opacity
        for (const animation of element.getAnimations({ subtree: true })) {
          if (animation instanceof CSSTransition && animation.transitionProperty === 'opacity') {
            animation.pause()
            animation.currentTime = 0
          }
        }
        element.setAttribute('data-test-fade-paused', '')
      })
      observer.observe(element, { attributes: true, attributeFilter: ['data-image-loaded'] })
    })
    await page.evaluate(() => (window as CoverDecodeWindow).__COVER_DECODE__?.release())
    await expect(frame).toHaveAttribute('data-test-fade-paused', '')
    await expect(image).toHaveCSS('opacity', '1')
    await expect(image).toHaveCSS('object-fit', 'cover')
    await expect(image).toHaveCSS('height', '256px')
    const pixels: number[][] = []
    for (const time of [0, 225, 450]) {
      await frame.evaluate((element, time) => {
        for (const animation of element.getAnimations({ subtree: true })) {
          if (animation instanceof CSSTransition && animation.transitionProperty === 'opacity')
            animation.currentTime = time
        }
      }, time)
      pixels.push(await pixel())
    }
    const [start, middle, end] = pixels as [number[], number[], number[]]
    for (const [channel, value] of [22, 91, 196].entries())
      expect(Math.abs(end[channel]! - value)).toBeLessThan(5)
    expect(start.reduce((distance, value, channel) => distance + Math.abs(value - end[channel]!), 0)).toBeGreaterThan(30)
    for (const [channel, value] of middle.entries())
      expect(Math.abs(value - (start[channel]! + end[channel]!) / 2)).toBeLessThan(5)
  }
  finally {
    cover.resolve()
    await page.evaluate(() => (window as CoverDecodeWindow).__COVER_DECODE__?.release())
  }
})

test('SSR list cover hydration preserves the image, LQIP layer and active breathing animation', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const scripts = Promise.withResolvers<void>()
  const cover = Promise.withResolvers<void>()
  await page.route('**/_nuxt/*.js', async (route) => {
    await scripts.promise
    await route.continue()
  })
  await page.route('**/api/e2e-css-image?name=lqip-cover', async (route) => {
    await cover.promise
    await route.continue()
  })
  try {
    await page.goto('/stml-layout?loading=1', { waitUntil: 'commit' })
    const frame = page.locator('.story-card-cover .img-frame')
    await expect(frame).toHaveAttribute('aria-busy', 'true')
    await expect(frame.locator('img')).toHaveAttribute('loading', 'eager')
    await expect(frame.locator('img')).toHaveAttribute('fetchpriority', 'high')
    const list_width = await page.getByTestId('loading-list').evaluate(node => node.clientWidth)
    const card_width = () => frame.evaluate(node => node.getBoundingClientRect().width)
    await expect.poll(card_width).toBe((list_width - 16) / 2)
    await expect(frame.locator('.image-lqip')).toHaveCount(1)
    await expect(frame.locator('.image-loading-mask')).toHaveCSS('visibility', 'hidden')
    await expect(frame.locator('img')).toHaveCSS('opacity', '1')
    await expect(frame.locator('img')).toHaveCSS('z-index', '1')
    await expect(frame.locator('.image-lqip')).toHaveCSS('z-index', '0')
    await expect.poll(() => frame.evaluate(element => getComputedStyle(element.querySelector('.image-lqip')!, '::before').animationName)).toBe('image-placeholder-breathe')
    const ssr = await frame.evaluateHandle((element) => {
      const image = element.querySelector('img')!
      const layer = element.querySelector('.image-lqip')!
      const animation = layer.getAnimations({ subtree: true }).find(animation => animation instanceof CSSAnimation && animation.animationName === 'image-placeholder-breathe')!
      return { element, image, layer, animation, time: Number(animation.currentTime) }
    })
    try {
      scripts.resolve()
      await ready(page)
      await expect.poll(card_width).toBe((list_width - 16) / 2)
      const hydrated = await ssr.evaluate((before) => {
        const current = document.querySelector('.story-card-cover .img-frame')!
        const layer = current.querySelector('.image-lqip')!
        const animation = layer.getAnimations({ subtree: true }).find(animation => animation instanceof CSSAnimation && animation.animationName === 'image-placeholder-breathe')!
        return {
          same_frame: before.element === current,
          same_image: before.image === current.querySelector('img'),
          same_layer: before.layer === layer,
          same_animation: before.animation === animation,
          previous_connected: before.image.isConnected && before.layer.isConnected,
          continued: Number(animation.currentTime) >= before.time,
        }
      })
      expect(hydrated).toEqual({ same_frame: true, same_image: true, same_layer: true, same_animation: true, previous_connected: true, continued: true })
      cover.resolve()
      await expect(frame).toHaveAttribute('data-image-loaded', '')
      await expect.poll(() => frame.getAttribute('aria-busy')).toBeNull()
      expect(await ssr.evaluate(before => before.element === document.querySelector('.story-card-cover .img-frame'))).toBe(true)
    }
    finally {
      await ssr.dispose()
    }
  }
  finally {
    scripts.resolve()
    cover.resolve()
  }
})

test('the rated story banner stays full width from SSR through hydration and late cover loading', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 })
  await login(page)
  const { id, title } = await create_story(page)
  const cover_url = 'https://example.test/e2e-css-image'
  const body = html_document(title, '<p>A story with a delayed cover</p>').replace('labels:', `cover: ${cover_url}\nlabels:`)
  await page.getByRole('textbox', { name: '档案 STML 编辑器' }).fill(body)
  await page.getByRole('button', { name: '发布', exact: true }).click()
  await expect.poll(async () => (await content_query<ContentStoryBody>(page, 'getStoryBody', { id: Number(id) })).html?.meta.cover, { timeout: draft_timeout })
    .toMatchObject({ status: 'ready', url: cover_url })

  const scripts = Promise.withResolvers<void>()
  const cover = Promise.withResolvers<void>()
  await page.route('**/_nuxt/*.js', async (route) => {
    await scripts.promise
    await route.continue()
  })
  await page.route(cover_url, async (route) => {
    await cover.promise
    await route.fulfill({ response: await page.request.get('/api/e2e-css-image') })
  })
  try {
    await page.goto(`/story/${id}`, { waitUntil: 'commit' })
    const band = page.locator('.story-header-band')
    await expect(band.getByRole('heading', { name: title })).toBeVisible()
    await expect(band.locator('.story-header-background, .story-watermark-tiles')).toHaveCount(0)
    const finish = await band.evaluateHandle((ssr) => {
      let failure = ''
      let frame = 0
      function sample() {
        if (! ssr.isConnected)
          failure ||= 'The server-rendered banner was removed'
        for (let node: Element | null = ssr; node; node = node.parentElement) {
          if (Number(getComputedStyle(node).opacity) === 0)
            failure ||= 'The banner became transparent'
        }
        const y = ssr.getBoundingClientRect().top + 4
        for (const x of [2, document.documentElement.clientWidth - 3]) {
          // The initial mask covers the whole page. Hit-test the stack behind
          // it so an ancestor clipping the actual painted band is observable.
          if (! document.elementsFromPoint(x, y).some(hit => ssr.contains(hit)))
            failure ||= `Banner is clipped at x=${x}, y=${y}`
        }
        frame = requestAnimationFrame(sample)
      }
      sample()
      return () => {
        cancelAnimationFrame(frame)
        return failure
      }
    })
    scripts.resolve()
    await ready(page)
    await expect(band.locator('.story-header-background, .story-watermark-tiles')).toHaveCount(0)
    const mark = band.locator('.story-watermark-image')
    await expect(mark).toHaveCSS('filter', 'blur(0px)')
    await expect(mark.locator('.story-watermark-mask')).toHaveCSS('mask-size', 'contain')
    const alignment = await mark.evaluate((node) => {
      const image = node.getBoundingClientRect()
      const row = node.parentElement!.parentElement!.getBoundingClientRect()
      return {
        x: image.left + image.width / 2 - row.left - row.width / 2,
        y: image.top + image.height / 2 - row.top - row.height / 2,
        decoration: getComputedStyle(node, '::after').content,
      }
    })
    expect(alignment.x).toBeCloseTo(0, 0)
    expect(alignment.y).toBeCloseTo(0, 0)
    expect(alignment.decoration).toBe('none')
    const height_before_cover = await band.evaluate(element => element.getBoundingClientRect().height)
    const button = band.locator('.story-cover-button')
    await expect(button).not.toHaveClass(/\bp-button\b/)
    await expect(button).toHaveCSS('overflow', 'visible')
    await expect(button).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    const frame = button.locator('.content-cover-constrained')
    const banner = frame.locator('img')
    await expect(banner).toHaveCSS('object-fit', 'cover')
    await expect(button).toHaveCSS('height', '160px')
    await expect(frame).toHaveCSS('mask-image', /linear-gradient/)
    const controls_masked = () => frame.evaluate((element) => {
      const encoded = getComputedStyle(element).maskImage.match(/url\("data:image\/svg\+xml,([^"]+)"\)/)?.[1]
      if (! encoded)
        return false
      const svg = decodeURIComponent(encoded)
      const patches = Array.from(new DOMParser().parseFromString(svg, 'image/svg+xml').querySelectorAll('rect'))
      const image = element.getBoundingClientRect()
      const buttons = document.querySelectorAll('[aria-label="档案操作"] button')
      const rating = document.querySelector('.story-watermark-detail .story-watermark-image')!
      const masked = (target: Element) => {
        const rect = target.getBoundingClientRect()
        return patches.some(patch =>
          Math.abs(patch.x.baseVal.value + patch.width.baseVal.value / 2 + image.left - rect.left - rect.width / 2) < 1
          && Math.abs(patch.y.baseVal.value + patch.height.baseVal.value / 2 + image.top - rect.top - rect.height / 2) < 1)
      }
      return buttons.length === 2 && Array.from(buttons).every(masked)
        && masked(rating) === rating.parentElement!.hasAttribute('data-visible')
    })
    await expect.poll(controls_masked).toBe(true)
    const extent = () => banner.evaluate((image) => {
      const rect = image.getBoundingClientRect()
      const button = image.closest('button')!.getBoundingClientRect()
      return { top: Math.round(Math.abs(rect.top + window.scrollY)), below: Math.round(rect.bottom - button.bottom) }
    })
    await expect.poll(extent).toEqual({ top: 0, below: 56 })
    cover.resolve()
    await banner.evaluate((image: HTMLImageElement) => image.decode())
    await band.evaluate(async (element) => {
      // ResizeObserver and the ensuing height transition start after layout.
      await new Promise(requestAnimationFrame)
      await new Promise(requestAnimationFrame)
      const animations = element.closest('section')!.getAnimations({ subtree: true })
      await Promise.all(animations.filter(animation => animation instanceof CSSTransition && animation.transitionProperty === 'height')
        .map(animation => animation.finished.catch(() => {})))
    })
    expect(await finish.evaluate(stop => stop())).toBe('')
    expect(await band.evaluate(element => element.getBoundingClientRect().height)).toBeCloseTo(height_before_cover, 0)
    await page.setViewportSize({ width: 360, height: 800 })
    await expect(button).toHaveCSS('height', '160px')
    await expect.poll(extent).toEqual({ top: 0, below: 56 })
    await expect(banner).toHaveCSS('width', '360px')
    await expect.poll(controls_masked).toBe(true)
    await page.evaluate(() => window.scrollTo(0, 150))
    await expect(mark).toHaveCSS('opacity', '0')
    await expect(mark).toHaveCSS('filter', 'blur(10px)')
    await expect.poll(controls_masked).toBe(true)
    await page.evaluate(() => window.scrollTo(0, 0))
    await expect(mark).toHaveCSS('filter', 'blur(0px)')
    await page.getByRole('button', { name: '返回', exact: true }).click({ trial: true })
    await page.getByRole('button', { name: '编辑', exact: true }).click({ trial: true })
  }
  finally {
    scripts.resolve()
    cover.resolve()
  }
})
