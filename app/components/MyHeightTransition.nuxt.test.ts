import { mountSuspended } from '@nuxt/test-utils/runtime'
import { expect, it, onTestFinished, vi } from 'vitest'
import { nextTick } from 'vue'
import MyHeightTransition from './MyHeightTransition.vue'

// happy-dom ignores propertyName in the TransitionEvent constructor.
function height_end() {
  return Object.assign(new Event('transitionend', { bubbles: true }), { propertyName: 'height' })
}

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
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => content_height)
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
  expect(container.style.overflow).toBe('clip')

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

it('starts each auto-height transition at the last measured height and restores natural flow', async () => {
  const { wrapper, container, resize } = await mount_transition(false)
  await wrapper.setProps({ keepExplicitHeight: false })
  const starts: string[] = []
  vi.spyOn(container, 'offsetHeight', 'get').mockImplementation(() => {
    starts.push(container.style.height)
    return Number.parseFloat(container.style.height)
  })
  for (const height of [100, 0, 75]) {
    resize(height)
    expect(container.style.height).toBe(`${height}px`)
    container.dispatchEvent(height_end())
    expect(container.style.height).toBe('')
    expect(container.style.overflow).toBe('')
  }
  expect(starts).toEqual(['40px', '100px', '0px'])
})

it('follows nested animation frames without restarting a transition on the parent', async () => {
  const { container, resize } = await mount_transition(false)
  const child = container.querySelector('.my-height-transition-inner > div')!
  child.setAttribute('data-height-animating', '')
  for (const height of [55, 80, 110]) {
    resize(height)
    expect(container.style.height).toBe(`${height}px`)
    expect(container.style.transition).toBe('')
  }
  child.removeAttribute('data-height-animating')
  resize(160)
  expect(container.style.transition).toMatch(/^height /)
})

it('can expand late cover content inside a loading region without animating the initial measurement', async () => {
  const { wrapper, container, resize } = await mount_transition(false)
  await wrapper.setProps({ animateFromZero: true })
  expect(container.style.transition).toBe('')
  resize(0)
  container.dispatchEvent(height_end())
  const parent = container.parentElement!
  parent.setAttribute('data-height-animating', '')
  try {
    resize(40)
    expect(container.style.transition).toMatch(/^height /)
    resize(32)
    expect(container.style.transition).toMatch(/^height /)
    expect(container.style.height).toBe('32px')
  }
  finally {
    parent.removeAttribute('data-height-animating')
  }
})

it('lets an already moving ancestor handle a new resize', async () => {
  const { container, resize } = await mount_transition(false)
  const parent = container.parentElement!
  parent.setAttribute('data-height-animating', '')
  try {
    resize(140)
    expect(container.style.height).toBe('140px')
    expect(container.style.transition).toBe('')
  }
  finally {
    parent.removeAttribute('data-height-animating')
  }
})

it('retargets in flight, ignores bubbled events and releases a disabled container', async () => {
  const { wrapper, container, resize } = await mount_transition(false)
  resize(200)
  resize(40)
  container.firstElementChild!.dispatchEvent(height_end())
  expect(container.style.transition).toMatch(/^height /)
  expect(container.style.height).toBe('40px')
  await wrapper.setProps({ active: false })
  expect(container.style.height).toBe('')
  expect(container.style.transition).toBe('')
  expect(container.hasAttribute('data-height-animating')).toBe(false)
  resize(75)
  await wrapper.setProps({ active: true, duration: 0 })
  expect(container.style.height).toBe('')
})
