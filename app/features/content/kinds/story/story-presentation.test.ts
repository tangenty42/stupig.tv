import { expect, it } from 'vitest'
import { story_rating_src, visible_story_labels } from './story-presentation'

it('uses one rating image mapping for ranked stories', () => {
  expect([1, 2, 3, 4, 5].map(story_rating_src)).toEqual([
    'public://imgs/ratings/5.svg',
    'public://imgs/ratings/4.svg',
    'public://imgs/ratings/3.svg',
    'public://imgs/ratings/2.svg',
    'public://imgs/ratings/1.svg',
  ])
})

it('keeps ordinary labels and removes internal labels from display', () => {
  expect(visible_story_labels(['公开标签', '#置顶', '#夯', '#记录', '另一个标签'])).toEqual(['公开标签', '#记录', '另一个标签'])
})
