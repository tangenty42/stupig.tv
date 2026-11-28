import { mountSuspended } from '@nuxt/test-utils/runtime'
import { expect, it, onTestFinished, vi } from 'vitest'
import { nextTick } from 'vue'
import MyHeightTransition from './MyHeightTransition.vue'

async function mount_transition(initially_reduced: boolean) {
  const query = '(prefers-reduced-motion: reduce)'
  const preference = window.matchMedia(query)
  const match_media = window.matchMedia.bind(window)
  let reduced = initially_reduced
  let content_height = 40
  let notify_resize: (() => void) | undefined
  const observe = vi.fn()
  const disconnect = vi.fn()

  vi.spyOn(preference, 'matches', 'get').mockImplementation(() => reduced)
  vi.spyOn(window, 'matchMedia').mockImplementation(value => value === query ? preference : match_media(value))
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return new DOMRect(0, 0, 100, this.style.height ? Number.parseFloat(this.style.height) : content_height)
  })
  vi.stubGlobal('ResizeObserver', class implements ResizeObserver {
    constructor(callback: ResizeObserverCallback) {
      notify_resize = () => callback([{ contentRect: new DOMRect(0, 0, 100, content_height) } as ResizeObserverEntry], this)
    }

    observe = observe
    disconnect = disconnect
    unobserve() {}
  })

  let wrapper: Awaited<ReturnType<typeof mountSuspended<typeof MyHeightTransition>>> | undefined
  onTestFinished(() => {
    wrapper?.unmount()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })
  wrapper = await mountSuspended(MyHeightTransition, { slots: { default: '<div>Content</div>' } })

  return {
    wrapper,
    container: wrapper.get<HTMLElement>('.my-height-transition').element,
    observe,
    disconnect,
    resize(height: number) {
      content_height = height
      notify_resize?.()
    },
    async set_reduced(matches: boolean) {
      reduced = matches
      preference.dispatchEvent(Object.assign(new Event('change'), { matches }))
      await nextTick()
    },
  }
}

it('keeps natural height when reduced motion is enabled before mounting', async () => {
  const { wrapper, container, observe, resize } = await mount_transition(true)
  expect(observe).not.toHaveBeenCalled()
  expect(container.style.height).toBe('')

  resize(80)
  await wrapper.setProps({ duration: 150 })
  expect(container.style.height).toBe('')
  expect(container.style.transition).toBe('')
})

it('cancels an ongoing transition on preference change and resumes from the current height', async () => {
  const { container, observe, disconnect, resize, set_reduced } = await mount_transition(false)
  expect(container.style.height).toBe('40px')
  resize(80)
  expect(container.style.height).toBe('80px')
  expect(container.style.transition).toMatch(/^height /)
  expect(container.style.overflow).toBe('hidden')

  await set_reduced(true)
  expect(disconnect).toHaveBeenCalledOnce()
  resize(120)
  expect(container.style.height).toBe('')
  expect(container.style.transition).toBe('')
  expect(container.style.overflow).toBe('')
  expect(container.style.willChange).toBe('')

  await set_reduced(false)
  expect(observe).toHaveBeenCalledTimes(2)
  expect(container.style.height).toBe('120px')
  expect(container.style.transition).toBe('')
  resize(160)
  expect(container.style.height).toBe('160px')
  expect(container.style.transition).toMatch(/^height /)
})
