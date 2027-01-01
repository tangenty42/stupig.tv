import type { ContentAttachment } from '@shared/types/content'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { settings } from '@shared/settings'
import { expect, it, onTestFinished, vi } from 'vitest'
import ImageFrame from './ImageFrame.vue'

const image = { revision: 1, width: 120, height: 80, lqip: 'data:image/jpeg;base64,/9j/2Q==', has_original: false }

async function mount_cover(src: string | undefined, metadata: ContentAttachment['image'], layout: 'cover' | 'constrained-cover' = 'constrained-cover') {
  const wrapper = await mountSuspended(ImageFrame, {
    props: { src, alt: 'a"<b>', image: metadata, layout },
    global: { stubs: { MyIcon: true } },
  })
  onTestFinished(() => wrapper.unmount())
  return wrapper.get<HTMLElement>('.img-frame')
}

it('reserves cover space and keeps the source and alternative text as literal attributes while loading', async () => {
  const complete = vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(false)
  onTestFinished(() => complete.mockRestore())
  const frame = await mount_cover('/image?x=1&y=2', image)
  expect(frame.classes()).toContain('content-cover-constrained')
  expect(frame.attributes('data-image-sized')).toBeDefined()
  expect(frame.attributes('data-lqip')).toBeDefined()
  expect(frame.attributes('aria-busy')).toBe('true')
  expect(frame.element.style.getPropertyValue('--content-lqip')).toContain(image.lqip)
  expect(frame.get('.image-lqip').attributes('aria-hidden')).toBe('true')
  const img = frame.get('img')
  expect(img.attributes()).toMatchObject({
    src: '/image?x=1&y=2', alt: 'a"<b>', width: '120', height: '80',
    loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer',
  })
  expect(frame.find('b').exists()).toBe(false)
  complete.mockReturnValue(true)
  await img.trigger('error')
  expect(frame.attributes('aria-busy')).toBeUndefined()
  expect(frame.attributes('data-image-error')).toBeDefined()
  expect(frame.get('.image-unavailable').attributes()).toMatchObject({ 'role': 'img', 'aria-label': '图片加载失败' })
})

it('uses the loading mask without trusting invalid cover dimensions', async () => {
  const frame = await mount_cover('/raw.gif', { ... image, width: 0 }, 'cover')
  expect(frame.attributes('data-image-sized')).toBeUndefined()
  expect(frame.attributes('data-lqip')).toBeUndefined()
  expect(frame.find('.image-lqip').exists()).toBe(false)
  expect(frame.get('img').attributes('width')).toBeUndefined()
  expect(frame.element.style.cssText).not.toContain('--content-image-')
  expect(frame.get('.image-loading-mask').attributes('role')).toBe('status')
})

it.each(['inline', 'cover', 'constrained-cover'] as const)('keeps the %s frame while switching a processed attachment to JPEG', async (layout) => {
  const src = '/api/links/attachments/41?version=abc'
  const complete = vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(false)
  onTestFinished(() => complete.mockRestore())
  const wrapper = await mountSuspended(ImageFrame, {
    props: { src, image, layout, alt: '封面', previewIndex: 0 },
    global: { stubs: { MyIcon: true } },
  })
  onTestFinished(() => wrapper.unmount())
  const frame = wrapper.get('.img-frame')
  const img = frame.get('img')
  expect(img.attributes('src')).toBe(src)
  complete.mockReturnValueOnce(true)
  await img.trigger('error')
  expect(img.attributes('src')).toBe(`${src}&role=fallback`)
  expect(frame.attributes('aria-busy')).toBe('true')
  expect(frame.attributes('data-image-error')).toBeUndefined()
  complete.mockReturnValue(true)
  Object.defineProperty(img.element, 'naturalWidth', { value: 120 })
  await img.trigger('load')
  await img.trigger('click')
  expect(wrapper.emitted('preview')).toEqual([[`${src}&role=fallback`]])
  complete.mockReturnValue(false)
  await wrapper.setProps({ src: '/api/links/attachments/41?version=next' })
  expect(wrapper.get('img').attributes('src')).toBe('/api/links/attachments/41?version=next')
})

it('ignores stale image metadata when the cover source is missing', async () => {
  const frame = await mount_cover(undefined, image, 'cover')
  expect(frame.attributes('data-image-error')).toBeDefined()
  expect(frame.attributes('data-lqip')).toBeUndefined()
  expect(frame.attributes('data-image-sized')).toBeUndefined()
  expect(frame.find('img').exists()).toBe(false)
})

it.each([
  { reason: 'missing', lqip: null },
  { reason: 'unsafe', lqip: '");color:red' },
  { reason: 'oversized', lqip: `data:image/jpeg;base64,${'AAAA'.repeat(Math.ceil(settings.app.content.attachment.image.lqipMaxBytes / 3) + 1)}` },
])('reserves constrained cover space even when the LQIP is $reason', async ({ lqip }) => {
  const frame = await mount_cover('/image', { ... image, width: 800, height: 320, lqip })
  expect(frame.attributes('data-lqip')).toBeUndefined()
  expect(frame.find('.image-lqip').exists()).toBe(false)
  expect(frame.element.style.getPropertyValue('--content-lqip')).toBe('')
  expect(frame.attributes('data-image-sized')).toBeDefined()
  expect(frame.element.style.getPropertyValue('--content-image-width')).toBe('800px')
  expect(frame.element.style.getPropertyValue('--content-image-ratio')).toBe('2.5')
  expect(frame.get('img').attributes()).toMatchObject({ width: '800', height: '320' })
})

it.each([
  [2400, 800, 3],
  [800, 2400, 1 / 3],
  [24, 16, 1.5],
])('reserves the actual %s by %s aspect without imposing a square minimum', async (width, height, ratio) => {
  const frame = await mount_cover('/image', { ... image, width, height })
  expect(frame.element.style.getPropertyValue('--content-image-width')).toBe(`${width}px`)
  expect(frame.element.style.getPropertyValue('--content-image-ratio')).toBe(String(ratio))
})
