import type { ContentStoryBody } from '@shared/types/content'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { settings } from '@shared/settings'
import { flushPromises } from '@vue/test-utils'
import dayjs from 'dayjs'
import { expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import StoryDetail from './index.vue'

const { mock_story_detail, get_story_visitors, record_story_visit } = vi.hoisted(() => ({
  mock_story_detail: vi.fn(),
  get_story_visitors: vi.fn(),
  record_story_visit: vi.fn(),
}))
const signed_in_user = ref<{ id: number } | null>(null)
const now = ref(dayjs())
mockNuxtImport('useApi', () => () => ({ content: { get_story_visitors, record_story_visit } }))
mockNuxtImport('useAuth', () => () => ({ user: signed_in_user }))
mockNuxtImport('useDataSync', () => () => ({ subscribe: () => () => {} }))
mockNuxtImport('useReactiveDateNow', () => () => now)
vi.mock('~/features/content/kinds/story/stories', () => ({
  useStory: (id: { value: number }) => mock_story_detail(id.value),
  useStories: () => ({ stories: ref([{ id: 1, visit_total: 11 }]), ready: Promise.resolve() }),
}))
vi.mock('~/features/content/attachments/panel', () => ({
  useAttachmentPanel: () => ({ catalog: { data: ref(null) }, ready: Promise.resolve() }),
}))

const saved_story = {
  id: 1,
  title: '测试档案',
  title_revision: 1,
  labels: [],
  desc: null,
  cover: null,
  cover_url: null,
  cover_version: null,
  event_precision: 'day',
  event_dates: [],
  html: { meta: { title: '测试档案' }, nodes: [] },
  referenced_attachments: [],
  has_private: false,
  private_readable: false,
  revision: 1,
  namespace_revision: 1,
  viewer_key: 'public',
  representation_version: '1',
  created_at: '2026-11-25',
  updated_at: '2026-11-25',
} satisfies ContentStoryBody

function setup_story_detail(initial_story: ContentStoryBody | null) {
  const story = ref(initial_story)
  const loading = ref(false)
  const error = ref(false)
  const refresh = vi.fn(async () => {
    loading.value = true
  })
  const detail = { story, loading, error, refresh, ready: Promise.resolve({ refresh }) }
  mock_story_detail.mockReturnValue(detail)
  signed_in_user.value = null
  now.value = dayjs()
  get_story_visitors.mockReset().mockResolvedValue({ total: 0, latest_user: null })
  record_story_visit.mockReset().mockResolvedValue({ total: 0, latest_user: null })
  return detail
}

function mount_detail(route = '/story/1') {
  return mountSuspended(StoryDetail, { route, global: { stubs: {
    transition: false,
    MyHeightSection: { template: '<section><slot /></section>' },
    MyContentHtmlPreview: true,
    MyContentAttachmentWorkspace: true,
    MyContentStoryCalendar: true,
    MyIcon: true,
  } } })
}

it('shares the canonical story query key across zero-padded URLs', async () => {
  setup_story_detail(saved_story)
  const page = await mount_detail('/story/001')
  try {
    expect(mock_story_detail).toHaveBeenLastCalledWith(1)
  }
  finally {
    page.unmount()
  }
})

it.each([
  { event_dates: [], date: '' },
  { event_dates: ['2026-11-24'], date: '2026 年 11 月 24 日' },
])('shows date text and a calendar only for an event with dates ($event_dates)', async ({ event_dates, date }) => {
  setup_story_detail({ ... saved_story, event_dates })
  const page = await mount_detail()
  try {
    const toolbar = page.get('[aria-label="档案操作"]')
    expect(toolbar.find('button[aria-label="返回"]').exists()).toBe(true)
    expect(toolbar.find('button[aria-label="编辑"]').exists()).toBe(false)
    expect(toolbar.element.nextElementSibling).toBe(page.get('.story-header').element)
    expect(page.get('h1').text()).toBe('测试档案')
    expect(page.get('h1').element.nextElementSibling?.textContent?.trim()).toBe(`${date}浏览量0`)
    expect(page.text().includes('事件日历')).toBe(Boolean(date))
    expect(page.find('my-content-story-calendar-stub').exists()).toBe(Boolean(date))
    expect(page.findAll('.my-divider').map(divider => [divider.text(), divider.get('my-icon-stub').attributes('name')])).toEqual([
      ['正文', 'lucide:file-text'],
      ... (date ? [['事件日历', 'lucide:calendar-days']] : []),
      ['附件', 'lucide:paperclip'],
    ])
  }
  finally {
    page.unmount()
  }
})

it('retries a failed story load, showing loading and then the recovered story', async () => {
  const detail = setup_story_detail(null)
  detail.error.value = true
  const page = await mount_detail()
  try {
    expect(page.text()).not.toContain('档案不存在或已被删除')
    const retry = page.get('button[aria-label="重新加载"]')
    await retry.trigger('click')
    expect(detail.refresh).toHaveBeenCalledOnce()
    expect(page.find('[role="status"][aria-label="正在加载档案"]').exists()).toBe(true)
    expect(page.find('button[aria-label="重新加载"]').exists()).toBe(false)

    detail.story.value = saved_story
    detail.error.value = false
    detail.loading.value = false
    await nextTick()
    expect(page.get('h1').text()).toBe('测试档案')

    detail.error.value = true
    await nextTick()
    expect(page.get('h1').text()).toBe('测试档案')
    expect(page.find('button[aria-label="重新加载"]').exists()).toBe(false)
  }
  finally {
    page.unmount()
  }
})

it('shows the missing story message only for confirmed absence', async () => {
  setup_story_detail(null)
  const page = await mount_detail()
  try {
    expect(page.text()).toContain('档案不存在或已被删除')
    expect(page.find('button[aria-label="重新加载"]').exists()).toBe(false)
  }
  finally {
    page.unmount()
  }
})

it('does not mount a cached private view after access changes', async () => {
  const detail = setup_story_detail({ ... saved_story, private_readable: true })
  const page = await mount_detail()
  try {
    expect(page.find('my-content-html-preview-stub').exists()).toBe(false)
    detail.story.value = saved_story
    await nextTick()
    expect(page.find('my-content-html-preview-stub').exists()).toBe(true)
  }
  finally {
    page.unmount()
  }
})

it('starts the visitor read alongside the story and waits for both before displaying the page', async () => {
  const detail = setup_story_detail(saved_story)
  signed_in_user.value = { id: 8 }
  const body = Promise.withResolvers<typeof detail.refresh>()
  detail.ready = body.promise.then(refresh => ({ refresh }))
  const snapshot = Promise.withResolvers<unknown>()
  get_story_visitors.mockReturnValueOnce(snapshot.promise)
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  const mounting = mount_detail()
  try {
    await vi.waitFor(() => expect(get_story_visitors).toHaveBeenCalledExactlyOnceWith(1))
    body.resolve(detail.refresh)
    await flushPromises()
    expect(record_story_visit).not.toHaveBeenCalled()
    snapshot.resolve({ total: 23, sharing: true, latest_user: {
      id: 7, username: '小明', last_viewed_at: new Date().toISOString(),
    } })
    const page = await mounting
    try {
      expect(page.get('h1').text()).toBe(saved_story.title)
      expect(page.get('.story-header .story-views').text()).toBe('浏览量23')
      expect(page.get('.story-visitors').text()).toContain('小明')
      signed_in_user.value = { id: 9 }
      await nextTick()
      expect(page.find('.story-visitors').exists()).toBe(false)
      expect(record_story_visit).not.toHaveBeenCalled()
    }
    finally {
      page.unmount()
    }
  }
  finally {
    visibility.mockRestore()
  }
})

it('keeps the story and list count when the navigation visitor read fails', async () => {
  setup_story_detail(saved_story)
  signed_in_user.value = { id: 8 }
  get_story_visitors.mockRejectedValueOnce(new Error('offline'))
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  const page = await mount_detail()
  try {
    expect(get_story_visitors).toHaveBeenCalledExactlyOnceWith(1)
    expect(page.get('h1').text()).toBe(saved_story.title)
    expect(page.get('.story-header .story-views').text()).toBe('浏览量11')
    expect(page.find('.story-visitors').exists()).toBe(false)
    expect(record_story_visit).not.toHaveBeenCalled()
  }
  finally {
    page.unmount()
    visibility.mockRestore()
  }
})

it('polls for the latest other reader without recording another visit', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const detail = setup_story_detail({ ... saved_story, event_dates: ['2026-11-24'] })
  let visibility: DocumentVisibilityState = 'hidden'
  const visibility_override = vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
  const poll_interval = settings.app.content.kinds.story.visitorPollIntervalSeconds * 1000
  const last_viewed_at = new Date(Date.now() - 18 * 60_000 - 5_000).toISOString()
  const latest_user = { id: 7, username: '小明', avatar_file: null, avatar_version: null, is_verified: true, last_viewed_at }
  signed_in_user.value = { id: 8 }
  record_story_visit.mockResolvedValue({ total: 12, sharing: true, latest_user })
  get_story_visitors.mockResolvedValue({ total: 13, sharing: true, latest_user: { ... latest_user, is_verified: false } })

  async function advance_clock() {
    vi.setSystemTime(Date.now() + poll_interval)
    now.value = dayjs()
    await flushPromises()
  }

  const page = await mount_detail()
  try {
    expect(record_story_visit).not.toHaveBeenCalled()
    expect(page.get('.story-header .story-views').text()).toBe('浏览量13')
    expect(page.get('.story-visitors').text()).toContain('小明')
    expect(get_story_visitors).toHaveBeenCalledExactlyOnceWith(1)
    get_story_visitors.mockClear()
    visibility = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()

    expect(record_story_visit).toHaveBeenCalledExactlyOnceWith(1, expect.any(AbortSignal))
    expect(get_story_visitors).not.toHaveBeenCalled()
    const time = page.get('time')
    expect(time.attributes('datetime')).toBe(last_viewed_at)
    expect(time.element.parentElement?.parentElement?.textContent).toMatch(/小明.*18 分钟前来过/u)
    const count = page.get('.story-header .story-views')
    expect(count.element.previousElementSibling?.textContent).toBe('2026 年 11 月 24 日')
    expect(page.get('.story-header .story-visitors').element).toBe(time.element.parentElement?.parentElement)
    expect(count.get('my-icon-stub').attributes('name')).toBe('lucide:eye')
    expect(count.get('.sr-only').text()).toBe('浏览量')
    expect(count.get('span:not(.sr-only)').text()).toBe('12')
    const profile_link = page.get('.story-visitors a[href="/u/7"]')
    expect(profile_link.attributes('target')).toBe('_blank')
    expect(profile_link.get('my-icon-stub').attributes('name')).toBe('lucide:badge-check')
    expect(profile_link.get('.sr-only').text()).toBe('已认证')

    detail.story.value = { ... saved_story, revision: 2 }
    visibility = 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
    await advance_clock()
    expect(get_story_visitors).not.toHaveBeenCalled()

    visibility = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    await advance_clock()
    expect(get_story_visitors).toHaveBeenCalledExactlyOnceWith(1)
    expect(record_story_visit).toHaveBeenCalledOnce()
    expect(page.get('time').attributes('datetime')).toBe(last_viewed_at)
    expect(count.get('span:not(.sr-only)').text()).toBe('13')
    expect(page.get('.story-visitors').text()).not.toContain('参与访客')
    expect(page.get('.story-visitors').text()).not.toContain('访客设置')
    expect(profile_link.find('my-icon-stub').exists()).toBe(false)
  }
  finally {
    page.unmount()
    visibility_override.mockRestore()
    vi.useRealTimers()
  }
})

it.each([true, false])('shows just the count when the latest reader is absent (signed in: %s)', async (signed_in) => {
  setup_story_detail(saved_story)
  const visibility_override = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  signed_in_user.value = signed_in ? { id: 8 } : null
  const stats = { total: 12_345, latest_user: null }
  record_story_visit.mockResolvedValue(stats)
  get_story_visitors.mockResolvedValue(stats)
  const page = await mount_detail()
  try {
    await flushPromises()
    const count = page.get('.story-header .story-views span:not(.sr-only)')
    expect(page.find('.story-visitors').exists()).toBe(false)
    expect(count.text()).toBe('1.2 万')
    expect(count.attributes('title')).toBe('12345')
    expect(page.find('time').exists()).toBe(false)
    expect(record_story_visit).toHaveBeenCalledExactlyOnceWith(1, expect.any(AbortSignal))
    expect(get_story_visitors).toHaveBeenCalledTimes(signed_in ? 1 : 0)
  }
  finally {
    page.unmount()
    visibility_override.mockRestore()
  }
})
