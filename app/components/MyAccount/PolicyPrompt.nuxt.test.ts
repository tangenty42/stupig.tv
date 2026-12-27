import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { reactive, ref } from 'vue'
import PolicyPrompt from './PolicyPrompt.vue'

const choices = vi.hoisted(() => vi.fn())
const route = vi.hoisted(() => vi.fn())
mockNuxtImport('useRoute', () => route)
mockNuxtImport('useAuth', () => () => ({ user: ref({ id: 7, is_admin: false }) }))
beforeEach(() => route.mockReturnValue({ path: '/', query: {} }))
vi.mock('~/features/account/policies', () => ({ useChoices: choices }))
mockNuxtImport('useCaptcha', () => () => ({ showing: ref(false) }))
mockNuxtImport('useApi', () => () => ({ policies: {} }))

it('skips only the marked edition and resumes prompting on navigation without answering', async () => {
  const current = reactive({ path: '/legal/sample/3', query: { from: 'policy-prompt' } })
  route.mockReturnValue(current)
  const answer = vi.fn()
  const item = { id: '7', key: 'sample', version: 3, kind: 'sharing', pending: true }
  choices.mockReturnValue({ data: ref({ session: 'reading', items: [item] }), pending: ref(false), answer })
  const wrapper = await mountSuspended(PolicyPrompt, {
    props: { blocked: false },
    global: { stubs: { MyDialog: { props: ['visible'], template: '<div v-if="visible" role="dialog" />' } } },
  })
  onTestFinished(() => wrapper.unmount())
  const visible = () => wrapper.find('[role="dialog"]').exists()
  await flushPromises()
  expect(visible()).toBe(false)
  for (const path of ['/admin', '/u/7', '/legal', '/legal/sample/edit', '/legal/sample/latest', '/story']) {
    current.path = path
    await flushPromises()
    expect(visible()).toBe(true)
  }
  current.path = '/legal/sample/3'
  await flushPromises()
  expect(visible()).toBe(false)
  current.query.from = ''
  await flushPromises()
  expect(visible()).toBe(true)
  expect(answer).not.toHaveBeenCalled()
})

it('keeps one non-dismissible dialog and advances without a counter after each saved answer', async () => {
  const items = [1, 2, 3].map(id => ({
    id, key: `notice_${id}`, kind: 'notice', pending: true, title: `告知 ${id}`, version: 1,
    changes: ['首次发布'], summary: `摘要 ${id}`,
    scope: { purpose: '安全', fields: '时间', audience: '访客', retention: '三天' },
  }))
  const data = ref({ user_id: 7, session: 'dialog-test', items })
  const answer = vi.fn(async () => {
    data.value.items.shift()
    return true
  })
  choices.mockReturnValue({ data, pending: ref(false), answer })
  const wrapper = await mountSuspended(PolicyPrompt, {
    props: { blocked: false },
    global: { stubs: {
      MyIcon: true,
      MyDialog: { props: ['visible'], template: '<div v-if="visible" role="dialog"><header><slot name="header" /></header><slot /><footer><slot name="footer" /></footer></div>' },
    } },
  })
  onTestFinished(() => wrapper.unmount())
  await flushPromises()
  const dialog = wrapper.get('[role="dialog"]').element
  for (const page of [1, 2, 3]) {
    expect(wrapper.get('[role="dialog"]').element).toBe(dialog)
    expect(wrapper.get('header').text()).toContain(`告知 ${page}`)
    expect(wrapper.get('header').text()).toContain('正文 第 1 版')
    expect(wrapper.get('header').text()).not.toContain(`notice_${page}`)
    expect(wrapper.get('article').text()).toContain(`摘要 ${page}`)
    expect(wrapper.get('[role="dialog"]').attributes('closable')).toBe('false')
    expect(wrapper.get('footer').text()).not.toMatch(/\d+\s*\/\s*\d+/u)
    await wrapper.get('footer button:last-child').trigger('click')
    await flushPromises()
  }
  expect(answer).toHaveBeenCalledTimes(3)
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
})

it.each([
  ['sharing', true, '不同意，不再共享', '同意，开启共享'],
  ['sharing', false, '不同意，不开启共享', '同意，开启共享'],
  ['agreement', false, '不同意', '同意本版'],
] as const)('matches the preview controls for %s (paused %s) and links to the actual version', async (kind, paused, no, yes) => {
  const item = {
    id: '7', key: paused ? 'story_visits' : 'sample', version: 3, title: '测试', kind, paused, pending: true, changes: [],
    scope: { purpose: '安全', fields: '时间', audience: '访客', retention: '三天' },
  }
  const answer = vi.fn()
  choices.mockReturnValue({ data: ref({ session: 'prompt-test', items: [item] }), pending: ref(false), answer })
  const wrapper = await mountSuspended(PolicyPrompt, {
    props: { blocked: false },
    global: { stubs: {
      MyIcon: true,
      MyDialog: { props: ['visible'], template: '<div v-if="visible"><slot /><footer><slot name="footer" /></footer></div>' },
    } },
  })
  onTestFinished(() => wrapper.unmount())
  await flushPromises()
  const full = wrapper.get('article a')
  expect(full.text()).toBe('查看完整协议')
  expect(full.attributes('href')).toBe(`/legal/${item.key}/3?from=policy-prompt`)
  expect(full.attributes('target')).toBe('_blank')
  expect(full.classes()).toContain('mx-auto')
  expect(wrapper.text()).not.toContain('展开正文')
  const buttons = wrapper.findAll('footer button')
  expect(wrapper.text()).not.toContain('此项共享已暂停')
  expect(buttons.map(b => b.text())).toEqual([no, yes])
  expect(buttons.map(b => b.get('[name]').attributes('name'))).toEqual(['lucide:x', 'lucide:check'])
  expect(buttons[0]!.classes()).toContain('p-button-danger')
  expect(wrapper.find('footer .p-button-outlined').exists()).toBe(false)
  await buttons[0]!.trigger('click')
  expect(answer).toHaveBeenCalledWith(item, 'declined', 'prompt')
})
