import { mountSuspended } from '@nuxt/test-utils/runtime'
import { story_rating_rank } from '@shared/types/content'
import { afterEach, expect, it } from 'vitest'
import EntrySummary from '../EntrySummary.vue'

const mounted: { unmount: () => void }[] = []

afterEach(() => {
  mounted.splice(0).forEach(wrapper => wrapper.unmount())
})

async function mount_summary(labels: string[]) {
  const wrapper = await mountSuspended(EntrySummary, {
    props: { title: '测试档案', variant: 'card', rating: story_rating_rank(labels) },
  })
  mounted.push(wrapper)
  return wrapper
}

it('only adds a single decorative mask for a ranked story', async () => {
  const wrapper = await mount_summary(['标签', '#置顶'])
  expect(wrapper.find('.story-watermark').exists()).toBe(false)

  await wrapper.setProps({ rating: story_rating_rank(['#夯']) })
  const layer = wrapper.get('.story-watermark')
  expect(layer.attributes('aria-hidden')).toBe('true')
  expect(layer.findAll('.story-watermark-mask')).toHaveLength(1)
  expect(layer.get('.story-watermark-mask').attributes('style')).toContain('/imgs/ratings/1.svg')
  expect(layer.find('img').exists()).toBe(false)
})

it('updates the mask on a rating change and removes it when the rating is cleared', async () => {
  const wrapper = await mount_summary(['#夯'])
  await wrapper.setProps({ rating: story_rating_rank(['#NPC']) })
  expect(wrapper.get('.story-watermark-mask').attributes('style')).toContain('/imgs/ratings/4.svg')
  expect(wrapper.get('.story-watermark').attributes('data-rating')).toBe('2')
  await wrapper.setProps({ rating: 0 })
  expect(wrapper.find('.story-watermark').exists()).toBe(false)
})
