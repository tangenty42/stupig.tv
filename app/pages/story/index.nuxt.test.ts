import type { ContentStorySummary } from '@shared/types/content'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import Calendar from '~/components/MyContent/Story/Calendar.vue'
import StoryIndex from './index.vue'

function reading_order<T extends { element: Element }>(cards: T[]) {
  // Reconstruct the visual order without depending on the test viewport.
  const columns = [... new Set(cards.map(card => card.element.parentElement))]
  if (columns.length < 2)
    return cards
  expect(columns).toHaveLength(2)
  const left = cards.filter(card => card.element.parentElement === columns[0])
  const right = cards.filter(card => card.element.parentElement === columns[1])
  expect(left).toHaveLength(Math.ceil(cards.length / 2))
  return left.flatMap((card, index) => right[index] ? [card, right[index]] : [card])
}

const stories: ContentStorySummary[] = [
  { id: 1, title: 'A', labels: ['#置顶', 'food'], event_dates: ['2026-09-01'] },
  { id: 2, title: 'B', labels: ['#夯', 'games'], event_dates: ['2026-10-10', '2026-11-10'] },
  { id: 3, title: 'C', labels: ['music'], event_dates: ['2026-12-01'] },
].map(story => ({
  ... story,
  visit_total: story.id === 1 ? 17 : 0,
  event_precision: 'day',
  created_at: '2026-01-01',
  updated_at: '2026-01-01',
  desc: null,
  cover: null,
  cover_url: null,
  cover_version: null,
}))

mockNuxtImport('useAuth', () => () => ({ user: ref(null) }))
const { override_stories_query } = vi.hoisted(() => ({ override_stories_query: vi.fn() }))
vi.mock('~/features/content/kinds/story/stories', () => ({
  useStories: () => override_stories_query() ?? {
    ready: Promise.resolve({ refresh: async () => {} }),
    stories: ref(stories),
    loading: ref(false),
  },
}))

const wrappers: { unmount: () => void }[] = []
afterEach(() => wrappers.splice(0).forEach(wrapper => wrapper.unmount()))

it('renders the pinned pill before ordinary labels and shows the public count on published cards', async () => {
  const page = await mountSuspended(StoryIndex, { global: { stubs: {
    MyContentStoryCalendar: true,
    MyIcon: { props: ['name'], template: '<span :data-icon="name" />' },
  } } })
  wrappers.push(page)
  const card = page.get('.story-card[href="/story/1"]')
  const badges = card.findAll('.badge')
  expect(badges.map(badge => badge.text())).toEqual(['置顶', 'food'])
  expect(badges[0]?.get('[data-icon]').attributes('data-icon')).toBe('lucide:pin')
  expect(card.get('.story-card-title').text()).toBe('A')
  expect(card.get('.story-views [data-icon="lucide:eye"]').element.parentElement?.textContent).toBe('浏览量17')
  expect(card.find('button').exists()).toBe(false)
  expect(card.find('.story-watermark').exists()).toBe(false)
  expect(page.get('.story-card[href="/story/2"] .story-watermark-mask').attributes('style')).toContain('/imgs/ratings/1.svg')
  expect(page.get('.story-card[href="/story/2"]').get('[data-icon="lucide:eye"]').element.parentElement?.textContent).toBe('浏览量0')
})

it('sorts by rating by default, pins stories in both sorts and shows the union of the selected labels', async () => {
  const page = await mountSuspended(StoryIndex, { global: { stubs: {
    MyHeightSection: { template: '<section><slot /></section>' },
    MyContentStoryCard: { props: ['story'], template: '<article :data-story="story.id" />' },
    MyContentStoryCalendar: true,
    MyIcon: { props: ['name'], template: '<span :data-icon="name" />' },
  } } })
  wrappers.push(page)
  const cards = () => reading_order(page.findAll('[data-story]')).map(card => card.attributes('data-story'))
  const badge = (label: string) => page.findAll('.badge-button').find(button => button.text() === label)!
  const sort = page.get('button[aria-label="排序"]')
  const calendar_divider = page.get('.my-divider')
  expect(calendar_divider.text()).toBe('事件日历')
  expect(calendar_divider.get('[data-icon]').attributes('data-icon')).toBe('lucide:calendar-days')
  expect(cards()).toEqual(['1', '2', '3'])
  expect(sort.text()).toContain('排序：按评分')
  expect(sort.attributes('aria-pressed')).toBe('true')
  expect(sort.get('[data-icon]').attributes('data-icon')).toBe('lucide:star')
  await sort.trigger('click')
  expect(sort.text()).toContain('排序：按时间')
  expect(sort.attributes('aria-pressed')).toBe('false')
  expect(sort.get('[data-icon]').attributes('data-icon')).toBe('lucide:calendar-days')
  expect(cards()).toEqual(['1', '3', '2'])
  await sort.trigger('click')
  expect(cards()).toEqual(['1', '2', '3'])
  await badge('games').trigger('click')
  expect(cards()).toEqual(['2'])
  await badge('food').trigger('click')
  expect(cards()).toEqual(['1', '2'])
  await badge('清除').trigger('click')
  expect(cards()).toEqual(['1', '2', '3'])
})

it('shows a published list failure, then loading and the confirmed empty state after retry', async () => {
  const result = ref<ContentStorySummary[] | null>(null)
  const loading = ref(false)
  const response = Promise.withResolvers<ContentStorySummary[]>()
  const refresh = vi.fn(async () => {
    loading.value = true
    result.value = await response.promise
    loading.value = false
  })
  override_stories_query.mockReturnValueOnce({ stories: result, loading, ready: Promise.resolve({ refresh }) })
  const page = await mountSuspended(StoryIndex, { global: { stubs: {
    MyHeightSection: { template: '<section><slot /></section>' },
    MyContentStoryCalendar: true,
    MyDivider: true,
  } } })
  wrappers.push(page)

  expect(page.get('[role="alert"]').text()).toBe('重新加载')
  expect(page.text()).not.toContain('还没有档案~')
  expect(page.text()).not.toContain('0 份の')
  await page.get('button[aria-label="重新加载"]').trigger('click')
  expect(refresh).toHaveBeenCalledOnce()
  expect(page.find('[aria-label="正在加载已发布档案"]').exists()).toBe(true)
  expect(page.find('[role="alert"]').exists()).toBe(false)
  response.resolve([])
  await flushPromises()
  expect(page.text()).toContain('还没有档案~')
  expect(page.text()).toContain('0 份の')
  expect(page.find('[role="alert"]').exists()).toBe(false)
})

it('sorts a nonempty list without ordinary labels', async () => {
  const result = ref(stories.map(story => ({ ... story, labels: story.labels.filter(label => label.startsWith('#')) })))
  override_stories_query.mockReturnValueOnce({ stories: result, loading: ref(false), ready: Promise.resolve({ refresh: async () => {} }) })
  const page = await mountSuspended(StoryIndex, { global: { stubs: {
    MyHeightSection: { template: '<section><slot /></section>' },
    MyContentStoryCard: { props: ['story'], template: '<article :data-story="story.id" />' },
    MyContentStoryCalendar: true,
    MyDivider: true,
    MyIcon: true,
  } } })
  wrappers.push(page)
  const cards = () => reading_order(page.findAll('[data-story]')).map(card => card.attributes('data-story'))
  expect(cards()).toEqual(['1', '2', '3'])
  const sort = page.get('button[aria-label="排序"]')
  await sort.trigger('click')
  expect(sort.attributes('aria-pressed')).toBe('false')
  expect(cards()).toEqual(['1', '3', '2'])
})

it('can clear a selected label after an update removes all ordinary labels', async () => {
  const result = ref(stories)
  override_stories_query.mockReturnValueOnce({ stories: result, loading: ref(false), ready: Promise.resolve({ refresh: async () => {} }) })
  const page = await mountSuspended(StoryIndex, { global: { stubs: {
    MyHeightSection: { template: '<section><slot /></section>' },
    MyContentStoryCard: { props: ['story'], template: '<article :data-story="story.id" />' },
    MyContentStoryCalendar: true,
    MyDivider: true,
    MyIcon: true,
  } } })
  wrappers.push(page)
  const badge = (label: string) => page.findAll('.badge-button').find(button => button.text() === label)!
  await badge('games').trigger('click')
  result.value = stories.map(story => ({ ... story, labels: story.labels.filter(label => label.startsWith('#')) }))
  await flushPromises()
  expect(page.text()).toContain('没有符合筛选条件的档案~')
  expect(page.find('button[aria-label="排序"]').exists()).toBe(true)
  await badge('清除').trigger('click')
  expect(page.text()).not.toContain('没有符合筛选条件的档案~')
  expect(page.findAll('[data-story]')).toHaveLength(stories.length)
})

it('passes list cover geometry and LQIP to the shared frame and switches to its failure placeholder', async () => {
  const story = {
    ... stories[0]!,
    cover: 'cover.jpg',
    cover_url: '/objects/cover.webp',
    cover_image: { width: 480, height: 240, revision: 1, lqip: 'data:image/jpeg;base64,/9j/2Q==', has_original: false },
  }
  override_stories_query.mockReturnValueOnce({
    stories: ref(stories.map(item => ({ ... item, cover: story.cover, cover_url: story.cover_url, cover_image: story.cover_image }))),
    loading: ref(false),
    ready: Promise.resolve({ refresh: async () => {} }),
  })
  const page = await mountSuspended(StoryIndex, { global: { stubs: {
    MyHeightSection: { template: '<section><slot /></section>' },
    MyContentStoryCalendar: true,
    MyDivider: true,
    MyIcon: true,
  } } })
  wrappers.push(page)

  const frames = page.findAll<HTMLElement>('.story-card .img-frame')
  expect(frames).toHaveLength(3)
  const covers = [1, 2, 3].map(id => page.get(`.story-card[href="/story/${id}"] img`))
  expect(covers.map(image => image.attributes('loading'))).toEqual(['eager', 'eager', 'lazy'])
  expect(covers.map(image => image.attributes('fetchpriority'))).toEqual(['high', undefined, undefined])
  for (const frame of frames) {
    expect(frame.attributes('data-image-sized')).toBeDefined()
    expect(frame.attributes('data-lqip')).toBeDefined()
    expect(frame.element.style.getPropertyValue('--content-image-ratio')).toBe('2')
    expect(frame.find('.image-lqip').exists()).toBe(true)
    const image = frame.get('img')
    expect(image.attributes('width')).toBe('480')
    await image.trigger('error')
    expect(frame.attributes('data-image-error')).toBeDefined()
    expect(frame.get('.image-unavailable').attributes('aria-label')).toBe('图片加载失败')
  }
})

it('shows undated stories first within each pin group in time order and omits their date rows', async () => {
  const undated = (story: ContentStorySummary, id: number) => ({ ... story, id, event_dates: [] })
  override_stories_query.mockReturnValueOnce({
    stories: ref([... stories, undated(stories[0]!, 4), undated(stories[2]!, 5)]),
    loading: ref(false),
    ready: Promise.resolve({ refresh: async () => {} }),
  })
  const page = await mountSuspended(StoryIndex, { global: { stubs: {
    MyHeightSection: { template: '<section><slot /></section>' },
    MyContentStoryCalendar: true,
    MyDivider: true,
    MyIcon: true,
  } } })
  wrappers.push(page)

  const cards = () => reading_order(page.findAll('.story-card'))
  const card_paths = () => cards().map(card => card.attributes('href'))
  expect(card_paths()).toEqual(['/story/1', '/story/4', '/story/2', '/story/3', '/story/5'])
  await page.get('button[aria-label="排序"]').trigger('click')
  expect(card_paths()).toEqual(['/story/4', '/story/1', '/story/5', '/story/3', '/story/2'])
  expect(cards().map(card => card.find('.story-card-date').exists())).toEqual([false, true, false, true, true])
})

const calendar_stories = [... stories, { ... stories[1]!, id: 4, event_dates: [] }]

it('reserves space only on the side where a cross-month event runs past the grid', async () => {
  const event = { ... stories[0]!, event_dates: ['2025-08-31', '2025-10-01'] }
  const calendar = await mountSuspended(Calendar, {
    props: { stories: [event], initial_month: '2025-08' },
    global: { stubs: { MyIcon: true } },
  })
  wrappers.push(calendar)
  const grid = calendar.get<HTMLElement>('.overflow-x-auto > div').element
  const next = calendar.get('button[aria-label="下个月"]')
  expect(grid.style.marginRight).toBe('28px')
  expect(grid.style.marginLeft).toBe('')
  await next.trigger('click')
  expect(grid.style.marginLeft).toBe('28px')
  expect(grid.style.marginRight).toBe('')
  await calendar.setProps({ stories: [{ ... event, event_dates: ['2025-09-01', '2025-10-01'] }] })
  expect(grid.style.marginLeft).toBe('')
  expect(grid.style.marginRight).toBe('')
})

it('keeps the same underline across weeks and highlights every segment on hover or focus', async () => {
  const calendar = await mountSuspended(Calendar, {
    props: { stories: calendar_stories, initial_month: '2026-10' },
    global: { stubs: { MyIcon: true } },
  })
  wrappers.push(calendar)
  const links = calendar.findAll('a[href="/story/2"]')
  expect(links.length).toBeGreaterThan(1)
  const lines = links.map(link => link.get('span[aria-hidden="true"]'))
  expect(links.every(link => link.classes().includes('text-sky-500'))).toBe(true)
  for (const line of lines) {
    expect(line.classes()).toEqual(expect.arrayContaining(['bottom-0', 'h-0.5', 'bg-current']))
    expect(line.classes().some(name => name.startsWith('rounded'))).toBe(false)
  }
  expect(lines[0]!.classes()).not.toContain('continues-left')
  expect(lines.slice(1).every(line => line.classes().includes('continues-left'))).toBe(true)
  expect(lines.at(- 1)!.classes()).toContain('continues-right')
  await links[0]!.trigger('mouseenter')
  expect(lines.every(line => line.classes().includes('h-1'))).toBe(true)
  await links[0]!.trigger('mouseleave')
  expect(lines.every(line => line.classes().includes('h-0.5'))).toBe(true)
  await links[1]!.trigger('focus')
  expect(lines.every(line => line.classes().includes('h-1'))).toBe(true)
  await links[1]!.trigger('blur')
  await calendar.setProps({ highlight_id: 2 })
  expect(links.every(link => link.classes().includes('text-sky-500'))).toBe(true)
  expect(lines.every(line => line.classes().includes('h-0.5'))).toBe(true)
})

it.each([
  { props: { stories: calendar_stories }, months: [12, 11, 10, 9], direction: '上个月', other: '下个月' },
  { props: { stories: calendar_stories, highlight_id: 2, initial_month: '2026-10' }, months: [10, 11], direction: '下个月', other: '上个月' },
])('opens at the default month and stops at the event bounds ($months)', async ({ props, months, direction, other }) => {
  const calendar = await mountSuspended(Calendar, { props, global: { stubs: { MyIcon: true } } })
  wrappers.push(calendar)
  const move = calendar.get(`button[aria-label="${direction}"]`)
  expect(calendar.get(`button[aria-label="${other}"]`).attributes('disabled')).toBeDefined()
  for (const [index, month] of months.entries()) {
    if (index > 0) {
      expect(move.attributes('disabled')).toBeUndefined()
      await move.trigger('click')
    }
    expect(calendar.text()).toContain(`2026 年 ${month} 月`)
    expect(calendar.find('a[href="/story/4"]').exists()).toBe(false)
  }
  expect(move.attributes('disabled')).toBeDefined()
})
