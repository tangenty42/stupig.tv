// @vitest-environment happy-dom
import type { EditorView } from '@codemirror/view'
import { EditorState } from '@codemirror/state'
import { expect, it, onTestFinished, vi } from 'vitest'
import { ref } from 'vue'
import { useMarkdownEditorScrollSync } from './scroll-sync'

function setup() {
  const frames = new Map<number, FrameRequestCallback>()
  let frame_id = 0
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++ frame_id, callback)
    return frame_id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))

  const observers = new Set<LayoutObserver>()
  class LayoutObserver {
    readonly targets = new Set<Element>()

    constructor(readonly callback: ResizeObserverCallback) {
      observers.add(this)
    }

    observe(target: Element) {
      this.targets.add(target)
    }

    unobserve(target: Element) {
      this.targets.delete(target)
    }

    disconnect() {
      observers.delete(this)
      this.targets.clear()
    }
  }
  vi.stubGlobal('ResizeObserver', LayoutObserver)

  const scroller = document.createElement('div')
  const content = scroller.appendChild(document.createElement('div'))
  const pane = document.createElement('div')
  const body = pane.appendChild(document.createElement('div'))
  document.body.append(scroller, pane)
  body.className = 'story-body'
  body.setAttribute('data-flow-scroll', '')
  body.innerHTML = '<!--archive-scroll:4:5--><p style="display:block">11111111222222</p><!--/archive-scroll-->'
  const paragraph = body.querySelector('p')!
  const pane_dimensions = { clientHeight: { value: 240 }, clientWidth: { value: 500 } }
  Object.defineProperties(scroller, { ... pane_dimensions, scrollHeight: { value: 440 } })
  Object.defineProperties(pane, { ... pane_dimensions, scrollHeight: { value: 1040 } })
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 240))
  vi.spyOn(pane, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 240))

  let paragraph_y = 180
  vi.spyOn(paragraph, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, paragraph_y - pane.scrollTop, 500, 24))
  vi.spyOn(body, 'getBoundingClientRect').mockImplementation(() => {
    const height = paragraph_y + 24 + (Number.parseFloat(body.style.paddingBottom) || 0)
    return new DOMRect(0, - pane.scrollTop, 500, height)
  })

  const state = EditorState.create({ doc: Array.from({ length: 22 }, (_, index) => `line ${index}`).join('\n') })
  const line_at = (index: number) => ({ from: state.doc.line(index + 1).from, top: index * 20, height: 20 })
  const geometry = {
    state,
    dom: scroller,
    scrollDOM: scroller,
    contentDOM: content,
    get documentTop() { return - scroller.scrollTop },
    lineBlockAt: (position: number) => line_at(state.doc.lineAt(position).number - 1),
    lineBlockAtHeight: (height: number) => line_at(Math.max(0, Math.min(Math.floor(height / 20), state.doc.lines - 1))),
  }
  let suspended = false
  const sync = useMarkdownEditorScrollSync(() => geometry as unknown as EditorView, ref(pane), () => 0, () => suspended)
  onTestFinished(() => {
    sync.detach()
    scroller.remove()
    pane.remove()
    vi.unstubAllGlobals()
  })

  return {
    ... sync,
    scroller,
    pane,
    tick() {
      const work = [... frames.values()]
      frames.clear()
      for (const callback of work)
        callback(performance.now())
    },
    shift_paragraph(pixels: number, notify_resize = true) {
      paragraph_y += pixels
      if (! notify_resize)
        return
      for (const observer of observers) {
        const entries = [body, pane].filter(target => observer.targets.has(target))
          .map(target => ({ target, contentRect: target.getBoundingClientRect(), borderBoxSize: [], contentBoxSize: [], devicePixelContentBoxSize: [] }))
        if (entries.length)
          observer.callback(entries, observer)
      }
    },
    suspend(value: boolean) { suspended = value },
    alignment() { return [scroller.scrollTop, Math.round(paragraph.getBoundingClientRect().top)] },
  }
}

it('aligns the preview to the existing editor position when fullscreen scroll sync attaches', () => {
  const fixture = setup()
  fixture.scroller.scrollTop = 80

  fixture.attach()
  fixture.tick()

  expect(fixture.alignment()).toEqual([80, 0])
})

it('keeps the source line aligned when earlier preview content changes height without a scroll event', () => {
  const fixture = setup()
  fixture.attach()
  fixture.tick()
  fixture.scroller.dispatchEvent(new WheelEvent('wheel'))
  fixture.scroller.scrollTop = 80
  fixture.scroller.dispatchEvent(new Event('scroll'))
  expect(fixture.alignment()).toEqual([80, 0])

  fixture.shift_paragraph(270)
  fixture.tick()

  expect(fixture.alignment()).toEqual([80, 0])
})

it('remeasures preview anchors on a nested details toggle without a resize notification', () => {
  const fixture = setup()
  const body = fixture.pane.querySelector('.story-body')!
  const details = body.appendChild(document.createElement('details'))
  fixture.scroller.scrollTop = 80
  fixture.attach()
  fixture.tick()
  expect(fixture.alignment()).toEqual([80, 0])

  fixture.shift_paragraph(140, false)
  details.dispatchEvent(new Event('toggle'))
  fixture.tick()
  expect(fixture.alignment()).toEqual([80, 0])
})

it('pads the preview to the lowest edge of its last inline flow', () => {
  const fixture = setup()
  const body = fixture.pane.querySelector<HTMLElement>('.story-body')!
  body.querySelector('p')!.style.display = 'inline-block'
  body.insertAdjacentHTML('beforeend', '<!--archive-scroll:5:6--><span style="display:inline-block">Short</span><!--/archive-scroll-->')
  vi.spyOn(body.querySelector('span')!, 'getBoundingClientRect')
    .mockImplementation(() => new DOMRect(500, 190 - fixture.pane.scrollTop, 30, 10))

  fixture.attach()
  fixture.tick()
  expect(body.style.paddingBottom).toBe('240px')
})

it('preserves the source position when the browser scrolls the reflowed preview before refresh', () => {
  const fixture = setup()
  fixture.scroller.scrollTop = 80
  fixture.attach()
  fixture.tick()
  fixture.pane.dispatchEvent(new Event('scroll'))

  fixture.shift_paragraph(270)
  fixture.pane.scrollTop += 40
  fixture.pane.dispatchEvent(new Event('scroll'))

  expect(fixture.alignment()).toEqual([80, 0])
})

it('leaves position restoration alone and realigns once it resumes', () => {
  const fixture = setup()
  fixture.scroller.scrollTop = 80
  fixture.attach()
  fixture.tick()
  fixture.suspend(true)
  fixture.shift_paragraph(270)
  fixture.tick()
  expect(fixture.alignment()).toEqual([80, 270])

  fixture.suspend(false)
  fixture.refresh()
  fixture.tick()

  expect(fixture.alignment()).toEqual([80, 0])
})

it('discards queued alignment when fullscreen scroll sync detaches', () => {
  const fixture = setup()
  fixture.attach()
  fixture.tick()
  fixture.scroller.scrollTop = 80
  fixture.scroller.dispatchEvent(new Event('scroll'))
  fixture.shift_paragraph(270)
  fixture.detach()
  fixture.tick()

  expect(fixture.alignment()).toEqual([80, 270])
  expect(fixture.pane.querySelector<HTMLElement>('.story-body')!.style.paddingBottom).toBe('')
})
