import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import Catalog from '~/components/MyPolicy/Catalog.vue'
import Versions from '~/components/MyPolicy/Versions.vue'
import { policy_poll_seconds } from '~/features/account/policies'
import LegalPage from './[...path].vue'

const api = vi.hoisted(() => ({ query: vi.fn(), subscribe: vi.fn((_resource: string, _listener: () => unknown) => vi.fn()) }))
mockNuxtImport('useApi', () => () => ({ policies: { versions: { query: api.query }, getPublic: { query: api.query }, listPublic: { query: api.query } } }))
mockNuxtImport('useDataSync', () => () => api)

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

it.each([
  ['latest', 'agreement'],
  ['latest', 'document'],
  ['2', 'document'],
])('polls only visible latest bodies for guests (%s, %s)', async (version, kind) => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  const body = { title: '第一份正文', key: 'terms', kind, state: 'live', version: 2, current: 2, effective_at: '2026-12-01T00:00:00Z', nodes: [] }
  api.query.mockResolvedValueOnce(body).mockResolvedValue({ ... body, title: '已更新正文', version: 3, current: 3 })
  const wrapper = await mountSuspended(LegalPage, {
    route: `/legal/terms/${version}`,
    global: { stubs: { MyContentAttachmentPolicyBody: true, MyIcon: true } },
  })
  try {
    await vi.advanceTimersByTimeAsync(policy_poll_seconds * 1000)
    expect(api.query).toHaveBeenCalledOnce()
    visibility.mockReturnValue('visible')
    await vi.advanceTimersByTimeAsync(policy_poll_seconds * 1000)
    await flushPromises()
    expect(api.query).toHaveBeenCalledTimes(version === 'latest' ? 2 : 1)
    expect(wrapper.get('h1').text()).toBe(version === 'latest' ? '已更新正文' : '第一份正文')
  }
  finally {
    wrapper.unmount()
  }
})

it('waits for a notification after a public 404 and resumes polling once the latest version exists', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const timers = vi.spyOn(globalThis, 'setTimeout')
  api.query.mockRejectedValueOnce(createError({ statusCode: 404 }))
    .mockResolvedValue({ title: '首次发布', key: 'notice', kind: 'document', state: 'live', version: 1, current: 1, effective_at: '2026-12-01T00:00:00Z', nodes: [] })
  const wrapper = await mountSuspended(LegalPage, {
    route: '/legal/notice/latest',
    global: { stubs: { MyContentAttachmentPolicyBody: true, MyIcon: true } },
  })
  try {
    expect(wrapper.text()).toContain('暂无可公开的版本')
    expect(timers).not.toHaveBeenCalledWith(expect.any(Function), 5000)
    await vi.advanceTimersByTimeAsync(policy_poll_seconds * 2000)
    expect(api.query).toHaveBeenCalledOnce()
    const notify = api.subscribe.mock.calls.find(([key]) => key === 'policies:all')![1]
    await notify()
    await flushPromises()
    expect(wrapper.get('h1').text()).toBe('首次发布')
    await vi.advanceTimersByTimeAsync(policy_poll_seconds * 1000)
    expect(api.query).toHaveBeenCalledTimes(3)
  }
  finally {
    wrapper.unmount()
  }
})

it('links public entries through the shared cards', async () => {
  api.query.mockResolvedValueOnce([{ key: 'terms', title: '用户协议', description: '使用说明', summary: '询问摘要', version: 3, effective_at: '2026-12-01T00:00:00Z' }])
  const wrapper = await mountSuspended(LegalPage, { route: '/legal' })
  try {
    expect(wrapper.findComponent(Catalog).exists()).toBe(true)
    const card = wrapper.get('a.story-card')
    expect(card.attributes('href')).toBe('/legal/terms')
    expect(card.text()).toContain('使用说明')
    expect(card.findAll('.badge').map(b => b.text())).toEqual(['正文 第 3 版'])
  }
  finally {
    wrapper.unmount()
  }
})

it.each([404, 503])('only retries temporary public policy failures (%i)', async (statusCode) => {
  const timers = vi.spyOn(globalThis, 'setTimeout')
  api.query.mockRejectedValueOnce(createError({ statusCode }))
    .mockResolvedValue({ title: '公开协议', key: 'terms', kind: 'agreement', state: 'live', version: 2, current: 2, effective_at: '2026-12-01T00:00:00Z', history: [2, 1], nodes: [] })
  const wrapper = await mountSuspended(LegalPage, {
    route: `/legal/terms/${statusCode}`,
    global: { stubs: { MyContentAttachmentPolicyBody: true, MyIcon: true } },
  })
  try {
    expect(wrapper.text()).not.toContain('重试')
    expect(wrapper.text()).toContain(statusCode === 404 ? '暂无可公开的版本' : '暂时无法加载协议')
    if (statusCode === 404) {
      expect(timers).not.toHaveBeenCalledWith(expect.any(Function), 5000)
      expect(api.query).toHaveBeenCalledOnce()
    }
    else {
      await vi.waitFor(() => expect(wrapper.get('h1').text()).toBe('公开协议'), { timeout: 8000 })
      expect(wrapper.findAll('.story-header-band .badge').map(b => b.text())).toEqual(['正文 第 2 版'])
      expect(wrapper.find('nav[aria-label="历史版本"]').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('自动；')
      expect(api.query).toHaveBeenCalledTimes(2)
    }
  }
  finally {
    wrapper.unmount()
  }
})

it('keeps the current title in the breadcrumb when reading a historical version', async () => {
  api.query.mockResolvedValueOnce({
    title: '历史标题', current_title: '现行标题', key: 'terms', kind: 'agreement', state: 'live', version: 1, current: 2, effective_at: '2026-12-01T00:00:00Z', nodes: [],
    description: '协议说明', summary: '询问摘要', scope: { purpose: '用途', audience: '适用对象', fields: '涉及信息', retention: '保留方式' },
  })
  const wrapper = await mountSuspended(LegalPage, {
    route: '/legal/terms/1',
    global: { stubs: { MyContentAttachmentPolicyBody: true, MyIcon: true } },
  })
  try {
    expect(wrapper.get('h1').text()).toBe('历史标题')
    expect(wrapper.text()).toContain('协议说明')
    expect(wrapper.text()).not.toContain('询问摘要')
    expect(wrapper.find('dl').exists()).toBe(false)
    expect(useBreadcrumbLabel().value).toBe('现行标题')
  }
  finally {
    wrapper.unmount()
  }
})

it('shows only public versions between the catalog and a body', async () => {
  api.query.mockResolvedValueOnce([2, 1].map(version => ({ version, title: '用户协议', description: '正文简介', effective_at: '2026-12-01T00:00:00Z' })))
  const wrapper = await mountSuspended(LegalPage, { route: '/legal/terms' })
  try {
    const toolbar = wrapper.getComponent(Versions).get('[aria-label="协议操作"]')
    expect(toolbar.element.parentElement?.classList.contains('space-y-6')).toBe(true)
    expect(toolbar.text()).toContain('每 60 秒')
    expect(wrapper.findAll('h2').map(title => title.text())).toEqual(['正文', '历史版本'])
    expect(wrapper.findAll('a.story-card').map(card => card.attributes('href'))).toEqual(['/legal/terms/2', '/legal/terms/1'])
    expect(wrapper.text()).not.toContain('草稿')
    expect(wrapper.findAll('a.story-card .badge').map(b => b.text())).toEqual(['正文 第 2 版', '历史 第 1 版'])
  }
  finally {
    wrapper.unmount()
  }
})
