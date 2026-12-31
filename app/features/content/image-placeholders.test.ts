import { afterEach, expect, it, vi } from 'vitest'
import { image_load_state, observe_image_placeholders, reset_image_placeholder } from './image-placeholders'

function image_boundary(complete = false, naturalWidth = 0, lqip = false) {
  const attributes = new Map<string, string>()
  const source_attributes = new Map([['src', '/image'], ['width', '120'], ['height', '80']])
  const frame = { dataset: {} as Record<string, string>, setAttribute: (key: string, value: string) => attributes.set(key, value), removeAttribute: (key: string) => attributes.delete(key), querySelector: vi.fn<() => HTMLElement | null>(() => null) }
  const image = Object.assign(new EventTarget(), { complete, naturalWidth, parentElement: frame, src: 'https://fixture.test/image', currentSrc: 'https://fixture.test/image',
    getAttribute: (name: string) => source_attributes.get(name) ?? null })
  if (lqip)
    frame.dataset.lqip = ''
  const root = { matches: () => false, querySelectorAll: (selector: string) => selector === '.img-frame > img' || (lqip && selector === '.img-frame[data-lqip] > img') ? [image] : [] }
  return { image, frame, attributes, source_attributes, root: root as unknown as HTMLElement }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function lqip_boundary(complete = false) {
  vi.useFakeTimers()
  const boundary = image_boundary(complete, complete ? 120 : 0, true)
  const layer = new EventTarget()
  boundary.frame.querySelector.mockReturnValue(layer as unknown as HTMLElement)
  function load() {
    boundary.image.complete = true
    boundary.image.naturalWidth = 120
    boundary.image.dispatchEvent(new Event('load'))
  }
  return { ... boundary, load }
}

it.each(['load', 'error'])('switches an already failed attachment to its scoped JPEG before %s', (outcome) => {
  const { root, image, frame, attributes, load, source_attributes } = lqip_boundary()
  const src = '/api/links/attachments/42?version=abcd&policy_version=5#xy'
  frame.dataset.imageSized = ''
  source_attributes.set('src', src)
  image.src = image.currentSrc = new URL(src, image.src).href
  const setAttribute = vi.fn((name: string, value: string) => {
    source_attributes.set(name, value)
    image.src = new URL(value, image.src).href
    image.complete = false
  })
  Object.assign(image, { complete: true, setAttribute })
  const cleanup = observe_image_placeholders(root)
  expect(setAttribute).toHaveBeenCalledWith('src', '/api/links/attachments/42?version=abcd&policy_version=5&role=fallback#xy')
  // The old request's error can still be waiting for dispatch after hydration.
  image.dispatchEvent(new Event('error'))
  expect(attributes.get('aria-busy')).toBe('true')
  expect(frame.dataset.imageError).toBeUndefined()
  vi.advanceTimersByTime(500)
  expect(frame.dataset.imageSlow).toBe('')
  image.currentSrc = image.src
  image.complete = true
  if (outcome === 'load')
    load()
  else
    image.dispatchEvent(new Event('error'))
  expect(frame.dataset[outcome === 'load' ? 'imageLoaded' : 'imageError']).toBe('')
  expect(attributes.has('aria-busy')).toBe(false)
  expect(setAttribute).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
  cleanup()
})

it.each([
  ['https://external.test/api/links/attachments/42?version=v', true],
  ['/api/links/attachments/42?version=v&role=original', true],
  ['/api/links/attachments/42?version=v&role=display', true],
  ['/api/links/attachments/42?version=v', false],
  ['/api/links/attachments/42', true],
] as const)('never rewrites %s (processed: %s)', (src, processed) => {
  const { root, image, frame, source_attributes } = image_boundary(true)
  source_attributes.set('src', src)
  image.src = image.currentSrc = new URL(src, image.src).href
  if (processed)
    frame.dataset.imageSized = ''
  const setAttribute = vi.fn()
  Object.assign(image, { setAttribute })
  const cleanup = observe_image_placeholders(root)
  expect(frame.dataset.imageError).toBe('')
  expect(setAttribute).not.toHaveBeenCalled()
  cleanup()
})

it('delays the spinner for images without an LQIP until 500ms', () => {
  vi.useFakeTimers()
  const { root, frame } = image_boundary()
  const cleanup = observe_image_placeholders(root)
  vi.advanceTimersByTime(499)
  expect(frame.dataset.imageSlow).toBeUndefined()
  vi.advanceTimersByTime(1)
  expect(frame.dataset.imageSlow).toBe('')
  cleanup()
})

it('does not cover a completed image while its load event is queued', () => {
  const { root, image, frame } = lqip_boundary()
  const cleanup = observe_image_placeholders(root)
  image.complete = true
  image.naturalWidth = 120
  vi.advanceTimersByTime(500)
  expect(frame.dataset.imageSlow).toBeUndefined()
  cleanup()
})

it.each([499, 500])('enables the spinner and LQIP crossfade after 500ms (%i ms)', (elapsed) => {
  const { root, frame, attributes, load } = lqip_boundary()
  const cleanup = observe_image_placeholders(root)
  vi.advanceTimersByTime(elapsed)
  expect(frame.dataset.imageSlow).toBe(elapsed === 500 ? '' : undefined)
  load()
  load()
  expect(frame.dataset.imageLoaded).toBe('')
  expect(attributes.has('aria-busy')).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
  cleanup()
})

it.each(['error', 'cleanup'])('cancels delayed loading feedback on %s', (event) => {
  const { root, image, frame } = lqip_boundary()
  const cleanup = observe_image_placeholders(root)
  if (event === 'error') {
    image.complete = true
    image.dispatchEvent(new Event('error'))
  }
  else {
    cleanup()
  }
  expect(vi.getTimerCount()).toBe(0)
  vi.advanceTimersByTime(500)
  expect(frame.dataset.imageSlow).toBeUndefined()
  cleanup()
})

it('uses milliseconds for the frame resize when production CSS expresses the duration in seconds', () => {
  const { image, frame, root } = image_boundary()
  const animate = vi.fn(() => ({ cancel: vi.fn() }))
  Object.assign(frame, {
    animate,
    getBoundingClientRect: () => frame.dataset.imageError === undefined ? { width: 128, height: 128 } : { width: 256, height: 144 },
  })
  vi.stubGlobal('getComputedStyle', () => ({
    getPropertyValue: (property: string) => property === '--image-state-duration' ? '.45s' : 'ease',
  }))
  const cleanup = observe_image_placeholders(root)
  image.complete = true
  image.dispatchEvent(new Event('error'))
  expect(animate).toHaveBeenCalledWith(
    [{ width: '128px', height: '128px' }, { width: '256px', height: '144px' }],
    { duration: 450, easing: 'ease' },
  )
  cleanup()
})

it('displays a cached image synchronously even if load fires again', () => {
  const { root, frame, image, load } = lqip_boundary(true)
  const decode = vi.fn()
  Object.assign(image, { decode })
  const cleanup = observe_image_placeholders(root)
  expect(frame.dataset.imageLoaded).toBe('')
  load()
  expect(decode).not.toHaveBeenCalled()
  expect(frame.dataset.imageSlow).toBeUndefined()
  expect(vi.getTimerCount()).toBe(0)
  cleanup()
})

it('reveals a slow LQIP image as soon as decoding completes', async () => {
  const { root, frame, image, attributes, load } = lqip_boundary()
  const decoded = Promise.withResolvers<void>()
  const decode = vi.fn(() => decoded.promise)
  Object.assign(image, { decode })
  const cleanup = observe_image_placeholders(root)
  vi.advanceTimersByTime(500)
  load()
  load()
  expect(decode).toHaveBeenCalledOnce()
  vi.advanceTimersByTime(2400)
  expect(attributes.get('aria-busy')).toBe('true')
  expect(frame.dataset.imageLoaded).toBeUndefined()

  decoded.resolve()
  await decoded.promise
  expect(frame.dataset.imageSlow).toBe('')
  expect(frame.dataset.imageLoaded).toBe('')
  expect(attributes.has('aria-busy')).toBe(false)
  cleanup()
})

it.each(['cleanup', 'failure', 'source'] as const)('discards a pending decode after %s', async (change) => {
  const { root, frame, image, source_attributes, load } = lqip_boundary()
  const decoded = Promise.withResolvers<void>()
  Object.assign(image, { decode: () => decoded.promise })
  const cleanup = observe_image_placeholders(root)
  load()
  if (change === 'cleanup') {
    cleanup()
  }
  else if (change === 'failure') {
    image.naturalWidth = 0
    image.dispatchEvent(new Event('error'))
  }
  else {
    source_attributes.set('src', '/next')
    image.src = image.currentSrc = 'https://fixture.test/next'
  }
  decoded.resolve()
  await decoded.promise
  expect(frame.dataset.imageLoaded).toBeUndefined()
  expect(frame.dataset.imageError).toBe(change === 'failure' ? '' : undefined)
  cleanup()
})

it('uses native image status if decoding rejects for a completed request', async () => {
  const { root, frame, image, load } = lqip_boundary()
  const decoded = Promise.withResolvers<void>()
  Object.assign(image, { decode: () => decoded.promise })
  const cleanup = observe_image_placeholders(root)
  load()
  decoded.reject(new DOMException('Decode failed', 'EncodingError'))
  await decoded.promise.catch(() => {})
  expect(frame.dataset.imageError).toBeUndefined()
  expect(frame.dataset.imageLoaded).toBe('')
  cleanup()
})

it('preserves an already revealed image across DOM observation rebindings', () => {
  const { root, frame, load } = lqip_boundary()
  let cleanup = observe_image_placeholders(root)
  load()
  cleanup()
  cleanup = observe_image_placeholders(root)
  expect(frame.dataset.imageLoaded).toBe('')
  expect(vi.getTimerCount()).toBe(0)
  cleanup()
})

it.each(['element', 'source'] as const)('immediately displays a cached replacement %s', (replacement) => {
  const { root, frame, image, source_attributes } = lqip_boundary(true)
  let cleanup = observe_image_placeholders(root)
  cleanup()
  let next_root = root
  if (replacement === 'element') {
    const next = image_boundary(true, 120).image
    next.parentElement = frame
    next_root = { matches: () => false, querySelectorAll: (selector: string) => selector === '.img-frame > img' ? [next] : [] } as unknown as HTMLElement
  }
  else {
    source_attributes.set('src', '/next')
    image.src = image.currentSrc = 'https://fixture.test/next'
  }
  const decode = vi.fn()
  Object.assign(next_root.querySelectorAll('.img-frame > img')[0]!, { decode })
  cleanup = observe_image_placeholders(next_root)
  expect(frame.dataset.imageLoaded).toBe('')
  expect(frame.dataset.imageSlow).toBeUndefined()
  expect(decode).not.toHaveBeenCalled()
  cleanup()
})

it.each([false, true])('tracks loading, error, representation changes and cleanup with LQIP=%s', (lqip) => {
  const { image, frame, attributes, source_attributes, root } = image_boundary(false, 0, lqip)
  frame.dataset.imageLoaded = ''
  frame.dataset.imageError = ''
  const cleanup = observe_image_placeholders(root)
  expect(attributes.get('aria-busy')).toBe('true')
  expect(frame.dataset.imageLoaded).toBeUndefined()
  expect(frame.dataset.imageError).toBeUndefined()
  image.complete = true
  image.naturalWidth = 120
  image.dispatchEvent(new Event('load'))
  expect(frame.dataset.imageLoaded).toBe('')
  expect(frame.dataset.imageError).toBeUndefined()
  expect(attributes.has('aria-busy')).toBe(false)
  reset_image_placeholder(image as unknown as HTMLImageElement)
  expect(frame.dataset.imageLoaded).toBeUndefined()
  expect(attributes.get('aria-busy')).toBe('true')
  image.naturalWidth = 0
  image.dispatchEvent(new Event('error'))
  expect(frame.dataset.imageLoaded).toBeUndefined()
  expect(frame.dataset.imageError).toBe('')
  expect(attributes.has('aria-busy')).toBe(false)
  cleanup()
  image.dispatchEvent(new Event('load'))
  expect(frame.dataset.imageLoaded).toBeUndefined()
  expect(frame.dataset.imageError).toBe('')
  expect(frame.dataset.lqip).toBe(lqip ? '' : undefined)
  expect(source_attributes.get('width')).toBe('120')
  expect(source_attributes.get('height')).toBe('80')
})

it.each([null, ''])('does not treat an empty complete image with src=%s as a failed request', (src) => {
  const { image, frame, attributes, source_attributes, root } = image_boundary(true, 0)
  source_attributes.delete('src')
  if (src !== null)
    source_attributes.set('src', src)
  image.src = ''
  image.currentSrc = ''
  expect(image_load_state(image as unknown as HTMLImageElement)).toBe('loading')
  const cleanup = observe_image_placeholders(root)
  expect(frame.dataset.imageError).toBeUndefined()
  expect(frame.dataset.imageLoaded).toBeUndefined()
  expect(attributes.get('aria-busy')).toBe('true')
  cleanup()
})

it('ignores the previous cached source after reassignment and accepts a responsive candidate', () => {
  const { image, frame, attributes, source_attributes, root } = image_boundary(true, 120)
  source_attributes.set('src', '/next')
  image.src = 'https://fixture.test/next'
  const cleanup = observe_image_placeholders(root)
  expect(frame.dataset.imageLoaded).toBeUndefined()
  expect(frame.dataset.imageError).toBeUndefined()
  expect(attributes.get('aria-busy')).toBe('true')
  image.currentSrc = image.src
  image.dispatchEvent(new Event('load'))
  expect(frame.dataset.imageLoaded).toBe('')
  source_attributes.set('srcset', '/large 2x')
  image.currentSrc = 'https://fixture.test/large'
  expect(image_load_state(image as unknown as HTMLImageElement)).toBe('loaded')
  cleanup()
})

it('settles a completed zero-width load as failed and ignores callbacks after release', () => {
  const { image, frame, attributes, root } = image_boundary(false, 0)
  const listeners = vi.spyOn(image, 'addEventListener')
  const cleanup = observe_image_placeholders(root)
  image.complete = true
  image.dispatchEvent(new Event('load'))
  expect(frame.dataset.imageError).toBe('')
  expect(frame.dataset.imageLoaded).toBeUndefined()
  expect(attributes.has('aria-busy')).toBe(false)
  cleanup()
  image.naturalWidth = 120
  for (const [, listener] of listeners.mock.calls) {
    if (typeof listener === 'function')
      listener.call(image, new Event('load'))
  }
  expect(frame.dataset.imageError).toBe('')
  expect(frame.dataset.imageLoaded).toBeUndefined()
})

it.each([0, 120])('settles already-complete images before hydration with natural width %s', (width) => {
  const { frame, attributes, root } = image_boundary(true, width)
  const cleanup = observe_image_placeholders(root)
  expect(frame.dataset[width ? 'imageLoaded' : 'imageError']).toBe('')
  expect(attributes.has('aria-busy')).toBe(false)
  cleanup()
})

it('tracks iframe loading across preview rebindings and resets for a new player', () => {
  const attributes = new Map<string, string>()
  let iframe = Object.assign(new EventTarget(), { contentWindow: null, contentDocument: null })
  const frame = { dataset: {} as Record<string, string>, setAttribute: (key: string, value: string) => attributes.set(key, value), removeAttribute: (key: string) => attributes.delete(key), querySelector: () => iframe }
  const root = { matches: () => false, querySelectorAll: (selector: string) => selector === '.img-frame.iframe-frame' ? [frame] : [] } as unknown as HTMLElement
  let cleanup = observe_image_placeholders(root)
  expect(attributes.get('aria-busy')).toBe('true')
  iframe.dispatchEvent(new Event('load'))
  expect(frame.dataset.imageLoaded).toBe('')
  expect(attributes.has('aria-busy')).toBe(false)
  cleanup()
  cleanup = observe_image_placeholders(root)
  expect(frame.dataset.imageLoaded).toBe('')
  cleanup()
  iframe = Object.assign(new EventTarget(), { contentWindow: null, contentDocument: null })
  cleanup = observe_image_placeholders(root)
  expect(frame.dataset.imageLoaded).toBeUndefined()
  expect(attributes.get('aria-busy')).toBe('true')
  cleanup()
})

it('settles a cross-origin iframe that loaded before observation on a standalone frame', () => {
  const iframe = Object.assign(new EventTarget(), { contentWindow: {}, contentDocument: null })
  const frame = { dataset: {} as Record<string, string>, setAttribute: () => {}, removeAttribute: () => {}, matches: () => true, querySelectorAll: () => [], querySelector: () => iframe }
  const cleanup = observe_image_placeholders(frame as unknown as HTMLElement)
  expect(frame.dataset.imageLoaded).toBe('')
  cleanup()
})
