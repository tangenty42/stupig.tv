import { mountSuspended } from '@nuxt/test-utils/runtime'
import { afterEach, expect, it } from 'vitest'
import Watermark from './Watermark.vue'

const layer = '.story-watermark-image'
const mounted: { unmount: () => void }[] = []

afterEach(() => {
  mounted.splice(0).forEach(wrapper => wrapper.unmount())
})

async function mount_watermark(labels: string[], attrs?: Record<string, unknown>) {
  const wrapper = await mountSuspended(Watermark, { props: { labels }, attrs })
  mounted.push(wrapper)
  return wrapper
}

it('renders watermark tiles only for a ranked story', async () => {
  const wrapper = await mount_watermark(['标签', '#置顶'])
  expect(wrapper.find('img').exists()).toBe(false)
  expect(wrapper.find(layer).exists()).toBe(false)

  await wrapper.setProps({ labels: ['#夯'] })
  expect(wrapper.get('.story-watermark-tiles').classes()).toContain('i-stupig:ratings-1')
  expect(wrapper.find('img').exists()).toBe(false)
})

it('replaces tiles when the rating changes and removes them when the rating is cleared', async () => {
  const wrapper = await mount_watermark(['#夯'])
  await wrapper.setProps({ labels: ['#NPC'] })
  expect(wrapper.get('.story-watermark-tiles').classes()).toContain('i-stupig:ratings-4')
  expect(wrapper.get('.story-watermark').attributes('data-rating')).toBe('2')
  await wrapper.setProps({ labels: [] })
  expect(wrapper.find(layer).exists()).toBe(false)
})

it('lets the caller override the watermark color', async () => {
  const wrapper = await mount_watermark(['#人上人'], { style: { color: 'rebeccapurple' } })
  expect(wrapper.get('.story-watermark').attributes('style')).toContain('color: rebeccapurple')
  expect(wrapper.get('.story-watermark-tiles').classes()).toContain('i-stupig:ratings-3')
})
