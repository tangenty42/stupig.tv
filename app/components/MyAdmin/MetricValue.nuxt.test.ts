import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { expect, it, onTestFinished } from 'vitest'
import MetricValue from './MetricValue.vue'

interface Size { target: Element, contentRect: { width: number } }
let resize: (entries: Size[]) => void
mockNuxtImport('useResizeObserver', () => (_target: unknown, callback: typeof resize) => {
  resize = callback
})

it('fits the whole count to its column and restores normal size when space returns', async () => {
  const wrapper = await mountSuspended(MetricValue, { props: { value: 12345678 } })
  onTestFinished(() => wrapper.unmount())
  const cell = wrapper.get<HTMLElement>('dd').element
  const number = wrapper.get<HTMLElement>('span').element
  expect(cell.title).toBe('12345678')
  expect(number.textContent).toBe('1234.6 万')
  const width = (target: Element, width: number) => ({ target, contentRect: { width } })
  resize([width(cell, 60), width(number, 100)])
  expect(number.style.transform).toBe('scale(0.6)')
  resize([width(cell, 120)])
  expect(number.style.transform).toBe('')
  resize([width(number, 150)])
  expect(number.style.transform).toBe('scale(0.8)')
})
