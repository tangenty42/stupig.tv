import { mountSuspended } from '@nuxt/test-utils/runtime'
import { afterEach, expect, it, vi } from 'vitest'
import { h } from 'vue'
import MediaCard from './MediaCard.vue'

afterEach(() => vi.unstubAllGlobals())

it('keeps the denied image caption without a fetch target or a gallery trigger', async () => {
  const card = await mountSuspended(MediaCard, {
    props: { kind: 'image', resource: { status: 'denied' }, captioned: true },
    slots: { default: '留在公开视图的图片说明' },
  })
  try {
    expect(card.classes()).toEqual(['carousel-item', 'carousel-item-captioned'])
    expect(card.get('.img-frame > .content-placeholder-denied').text()).toBe('你无权查看此处的机密附件')
    expect(card.get('.carousel-caption').text()).toBe('留在公开视图的图片说明')
    expect(card.find('img, iframe, [data-preview-index]').exists()).toBe(false)
    expect(card.emitted('preview')).toBeUndefined()
    await card.setProps({ resource: { status: 'denied', reason: 'original_denied' } })
    expect(card.get('.img-frame > .content-placeholder-denied').text()).toBe('你无权查看此处的原图')
    expect(card.find('img, iframe, [data-preview-index]').exists()).toBe(false)
  }
  finally { card.unmount() }
})

it('keeps a failed request inside the supplied image frame and distinguishes an invalid address', async () => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  })
  const card = await mountSuspended(MediaCard, {
    props: {
      kind: 'image', captioned: true, index: 4,
      resource: { status: 'ready', url: '/readable.webp', privacy: 'redacted' },
    },
    slots: { default: '说明' },
  })
  try {
    const image = card.get('.img-frame > img')
    expect(image.attributes('data-preview-index')).toBe('4')
    expect(card.attributes('data-card-brand-theme')).toBe('redacted')
    expect(card.get('.attachment-privacy-brand-redacted').text()).toBe('机密附件删减版')
    Object.defineProperties(image.element, {
      complete: { value: true },
      naturalWidth: { value: 120, configurable: true },
      naturalHeight: { value: 80 },
    })
    await image.trigger('load')
    expect(card.get('.img-frame').attributes('data-image-loaded')).toBe('')
    await image.trigger('click')
    expect(card.emitted('preview')).toEqual([['/readable.webp']])
    Object.defineProperty(image.element, 'naturalWidth', { value: 0 })
    await image.trigger('error')
    expect(card.get('.img-frame').attributes('data-image-error')).toBe('')
    expect(card.get('.img-frame > .image-unavailable').attributes('aria-label')).toBe('图片加载失败')
    expect(card.get('.carousel-caption').text()).toBe('说明')

    await card.setProps({ resource: { status: 'invalid' } })
    expect(card.get('.img-frame > .content-placeholder-failed').text()).toBe('渲染失败：图片无效')
    expect(card.get('.carousel-caption').text()).toBe('说明')
    expect(card.find('img, [data-preview-index]').exists()).toBe(false)
  }
  finally { card.unmount() }
})

it('shows a supported player brand and leaves navigation to the caption link', async () => {
  const player_url = 'https://player.bilibili.com/player.html?bvid=BV123#video'
  const card = await mountSuspended(MediaCard, {
    props: { kind: 'iframe', resource: { status: 'ready', url: player_url }, captioned: true },
    slots: { default: () => h('a', { href: '/notes' }, '视频说明') },
  })
  try {
    const shell = card.get<HTMLElement>('[data-card-frame]')
    const brand = shell.get('.card-brand')
    expect(brand.get('.card-brand-label').text()).toBe('哔哩哔哩')
    const wordmark = brand.get('svg.card-brand-logo')
    expect(wordmark.attributes('aria-hidden')).toBe('true')
    expect(wordmark.get('path').attributes('fill')).toBe('currentColor')
    expect(brand.find('.card-brand-out').exists()).toBe(false)
    expect(shell.element.style.getPropertyValue('--card-brand-light')).toBe('#fb7299')
    expect(shell.element.style.getPropertyValue('--card-brand-dark')).toBe('#fb7299')
    expect(shell.element.style.getPropertyValue('--card-brand-ink')).toBe('#fff')
    const frame = card.get('.iframe-frame')
    expect(brand.element.nextElementSibling).toBe(frame.element)
    expect(frame.get('iframe').attributes('src')).toBe(player_url)
    expect(card.get('.carousel-caption > a').attributes('href')).toBe('/notes')
    expect(card.findAll('a')).toHaveLength(1)
  }
  finally { card.unmount() }
})

it('keeps invalid iframe slots and the embed-specific fallback without an iframe', async () => {
  const card = await mountSuspended(MediaCard, {
    props: { kind: 'iframe', resource: { status: 'invalid' }, captioned: true },
    slots: { default: '视频说明' },
  })
  try {
    expect(card.get('.iframe-fallback-frame > .iframe-fallback.content-placeholder-failed').attributes('aria-label')).toBe('渲染失败：嵌入内容不可用')
    expect(card.get('.carousel-caption').text()).toBe('视频说明')
    expect(card.find('a, iframe, .iframe-frame, .image-loading-mask').exists()).toBe(false)

    await card.setProps({ resource: { status: 'ready', url: 'about:blank' } })
    expect(card.find('a, iframe').exists()).toBe(false)
    expect(card.get('.iframe-fallback').attributes('aria-label')).toBe('渲染失败：嵌入内容不可用')
    expect(card.get('.carousel-caption').text()).toBe('视频说明')

    const player_url = 'https://player.bilibili.com/player.html?id=1'
    await card.setProps({ resource: { status: 'ready', url: player_url } })
    expect(card.get('.iframe-frame > iframe').attributes('src')).toBe(player_url)
    expect(card.get('.card-brand-label').text()).toBe('哔哩哔哩')
    expect(card.find('a').exists()).toBe(false)
    expect(card.find('.iframe-fallback').exists()).toBe(false)
    expect(card.get('.carousel-caption').text()).toBe('视频说明')
  }
  finally { card.unmount() }
})
