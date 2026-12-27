import type { ContentStoryBody } from '@shared/types/content'
import { expect } from '@playwright/test'
import sharp from 'sharp'
import { content_query, create_story, draft_timeout, html_document, login, ready, test } from '../support/e2e-browser'

type CoverDecodeWindow = Window & { __COVER_DECODE__?: { native_ready: boolean, completed: boolean, release: () => void } }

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
    await page.goto('/stml-layout?loading=1')
    await ready(page)
    const cover_slot = page.locator('.story-card-cover')
    const frame = cover_slot.locator('.img-frame')
    const image = frame.locator('img')
    await expect(cover_slot).not.toHaveCSS('border-top-left-radius', '0px')
    await expect(cover_slot).not.toHaveCSS('border-top-right-radius', '0px')
    await expect(cover_slot).toHaveCSS('border-bottom-left-radius', '0px')
    await expect(cover_slot).toHaveCSS('border-bottom-right-radius', '0px')
    await expect(frame).toHaveAttribute('data-image-slow', '')
    await expect(frame).toHaveCSS('height', '256px')
    const card = page.locator('a.story-card').filter({ has: cover_slot })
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
    await expect(frame.locator('.image-lqip')).toHaveCount(1)
    await expect(frame.locator('.image-loading-mask')).toHaveCSS('visibility', 'hidden')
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
    const toolbar_masked = () => frame.evaluate((element) => {
      const encoded = getComputedStyle(element).maskImage.match(/url\("data:image\/svg\+xml,([^"]+)"\)/)?.[1]
      if (! encoded)
        return false
      const svg = decodeURIComponent(encoded)
      const patches = Array.from(new DOMParser().parseFromString(svg, 'image/svg+xml').querySelectorAll('rect'))
      const image = element.getBoundingClientRect()
      const buttons = document.querySelectorAll('[aria-label="档案操作"] button')
      return buttons.length === 2 && Array.from(buttons).every((button) => {
        const rect = button.getBoundingClientRect()
        return patches.some(patch =>
          Math.abs(patch.x.baseVal.value + patch.width.baseVal.value / 2 + image.left - rect.left - rect.width / 2) < 1
          && Math.abs(patch.y.baseVal.value + patch.height.baseVal.value / 2 + image.top - rect.top - rect.height / 2) < 1)
      })
    })
    await expect.poll(toolbar_masked).toBe(true)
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
    await expect.poll(toolbar_masked).toBe(true)
    await page.getByRole('button', { name: '返回', exact: true }).click({ trial: true })
    await page.getByRole('button', { name: '编辑', exact: true }).click({ trial: true })
  }
  finally {
    scripts.resolve()
    cover.resolve()
  }
})
