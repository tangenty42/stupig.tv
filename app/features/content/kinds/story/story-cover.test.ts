import { expect, it } from 'vitest'
import { cover_alt, story_front_cover_url } from './story-cover'

it('uses the cover file name or the story title as alternative text', () => {
  expect(cover_alt('相册/封面.png', '档案')).toBe('封面.png')
  expect(cover_alt(null, '档案')).toBe('档案')
})

it('resolves attachment covers through their file URL and preserves external covers', () => {
  const static_url = (path: string) => `https://static.example${path}`
  expect(story_front_cover_url(static_url, '相册/封面.png', '/objects/cover.png')).toBe('https://static.example/objects/cover.png')
  expect(story_front_cover_url(static_url, '封面.png')).toBeUndefined()
  expect(story_front_cover_url(static_url, 'https://example.org/cover.png')).toBe('https://example.org/cover.png')
})
