import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { expect, it, onTestFinished, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import Reader from '~/components/MyPolicy/Reader.vue'
import { personal_label, providePolicyCenter } from '~/features/account/policy-center'

const { choices, auth, confirm_require } = vi.hoisted(() => ({ choices: vi.fn(), auth: vi.fn(), confirm_require: vi.fn() }))
mockNuxtImport('useMyConfirm', () => () => ({ confirm_require }))
vi.mock('~/features/account/policies', () => ({ useChoices: choices }))
mockNuxtImport('useAuth', () => auth)
mockNuxtImport('useApi', () => () => {
  const query = async () => ({
    id: '20', key: 'story_visits', kind: 'sharing', title: '共享记录', state: 'live',
    version: 2, current: 2, effective_at: '2026-12-01T00:00:00Z', content_hash: 'hash', nodes: [],
  })
  return { policies: { getPublic: { query } }, manage_policies: { getVersion: { query } } }
})
mockNuxtImport('useDataSync', () => () => ({ subscribe: () => () => {} }))

const prior = { kind: 'agreement', version: 2, answered_version: 1, answer: 'accepted', valid: true, paused: false, pending: false } as const

it.each([true, false])('loads personal actions below the version labels with full access %s', async (full) => {
  auth.mockReturnValue({ user: ref({ id: 7, is_admin: full }) })
  const item = { ... prior, id: '20', key: 'story_visits', title: '共享记录', kind: 'sharing', content_hash: 'hash' }
  const data = ref<{ user_id: number, items: typeof item[] } | null>(null)
  choices.mockReturnValue({ data, failed: ref(false), pending: ref(false) })
  const host = defineComponent({
    setup() {
      providePolicyCenter(item.key)
      return () => h(Reader, { full, entryKey: item.key, version: '2' })
    },
  })
  const wrapper = await mountSuspended(host, {
    route: '/legal/story_visits/2',
    global: { stubs: { MyAccountPolicyScope: true, MyContentAttachmentPolicyBody: true, MyIcon: true } },
  })
  onTestFinished(() => wrapper.unmount())
  await vi.waitFor(() => expect(wrapper.text()).toContain('正在加载我的回答'))
  data.value = { user_id: 7, items: [item] }
  await flushPromises()
  expect(wrapper.text()).not.toContain('正在加载我的回答')
  const actions = wrapper.get('[role="group"][aria-label="共享记录"]')
  expect(actions.text()).toContain('我已开启共享')
  const labels = wrapper.get('h1').element.parentElement!.previousElementSibling!
  expect(labels.firstElementChild?.textContent?.includes(' / story_visits')).toBe(full)
  expect(labels.firstElementChild?.textContent).toContain('第 2 版')
  expect(labels.lastElementChild?.contains(actions.element)).toBe(true)
  expect(labels.children).toHaveLength(2)
})

it.each([true, false])('confirms only withdrawal of currently active visit sharing (paused %s)', async (paused) => {
  auth.mockReturnValue({ user: ref({ id: 7 }) })
  const item = { ... prior, id: '20', key: 'story_visits', title: '共享记录', kind: 'sharing', content_hash: 'hash', valid: ! paused, pending: paused, paused }
  const answer = vi.fn()
  confirm_require.mockClear()
  choices.mockReturnValue({ data: ref({ user_id: 7, items: [item] }), failed: ref(false), pending: ref(false), answer })
  const host = defineComponent({
    setup() {
      providePolicyCenter(item.key)
      return () => h(Reader, { full: false, entryKey: item.key, version: '2' })
    },
  })
  const wrapper = await mountSuspended(host, {
    route: '/legal/story_visits/2',
    global: { stubs: { MyAccountPolicyScope: true, MyContentAttachmentPolicyBody: true, MyIcon: true } },
  })
  onTestFinished(() => wrapper.unmount())
  await flushPromises()
  const action = wrapper.get('[role="group"][aria-label="共享记录"] button')
  expect(action.text()).toBe(paused ? '不同意，不再共享' : '撤回共享')
  await action.trigger('click')
  if (paused) {
    expect(confirm_require).not.toHaveBeenCalled()
    expect(answer).toHaveBeenCalledExactlyOnceWith(item, 'declined', 'settings')
  }
  else {
    expect(answer).not.toHaveBeenCalled()
    expect(confirm_require).toHaveBeenCalledOnce()
    confirm_require.mock.calls[0]![2]()
    expect(answer).toHaveBeenCalledExactlyOnceWith(item, 'withdrawn', 'settings')
  }
})

it('distinguishes a carried decision from a renewed request and a paused share', () => {
  expect(personal_label(prior).icon).toBe('lucide:circle-check')
  expect(personal_label(prior).text).toBe('沿用第 1 版：我已同意')
  expect(personal_label({ ... prior, valid: false, pending: true }).text).toBe('待重新确认')
  expect(personal_label({ ... prior, kind: 'sharing', valid: false, pending: true, paused: true }).text).toContain('已暂停')
  expect(personal_label({ ... prior, kind: 'sharing', valid: false, answer: 'withdrawn' }).text).toBe('我已撤回共享')
  expect(personal_label({ ... prior, kind: 'sharing', valid: false, answer: 'declined' }).text).toBe('我已拒绝共享')
  expect(personal_label({ ... prior, valid: false, answer: 'declined' }).text).toBe('我已拒绝')
  expect(personal_label({ ... prior, kind: 'notice', answer: 'acknowledged' }).text).toBe('沿用第 1 版：我已知悉')
  expect(personal_label({ ... prior, kind: 'sharing' }).text).toBe('沿用第 1 版：我已开启共享')
})

it.each(['latest', '2'])('uses the current decision without requesting history for %s', async (edition) => {
  auth.mockReturnValue({ user: ref({ id: 7 }) })
  const data = ref({ user_id: 7, items: [{ ... prior, id: '20', key: 'terms', previous: '1' }] })
  const query = vi.fn()
  choices.mockReturnValue({ data, policies: { versionDecisions: { query } } })
  const host = defineComponent({
    setup() {
      const center = providePolicyCenter('terms', edition)
      return () => h('div', center.labels('terms', 2)[0]?.text)
    },
  })
  const wrapper = await mountSuspended(host)
  onTestFinished(() => wrapper.unmount())
  expect(wrapper.text()).toBe('沿用第 1 版：我已同意')
  expect(query).not.toHaveBeenCalled()
})

it('shares a single history lookup across embedded versions of another entry', async () => {
  auth.mockReturnValue({ user: ref({ id: 7 }) })
  const data = ref({ user_id: 7, items: [{ ... prior, id: '20', key: 'terms', previous: '1' }] })
  const query = vi.fn().mockResolvedValue([{ version: 1, decision: 'accepted' }])
  choices.mockReturnValue({ data, policies: { versionDecisions: { query } } })
  const host = defineComponent({
    setup() {
      const center = providePolicyCenter('privacy')
      center.trackCard('terms', 2)
      expect(query).not.toHaveBeenCalled()
      center.trackCard('terms', 1)
      center.trackCard('terms', 1)
      return () => h('div', center.labels('terms', 1)[0]?.text)
    },
  })
  const wrapper = await mountSuspended(host)
  onTestFinished(() => wrapper.unmount())
  await flushPromises()
  expect(query).toHaveBeenCalledTimes(1)
  expect(wrapper.text()).toBe('当时 已同意')
})

it('keeps version-specific decisions distinct and discards a late response after switching users', async () => {
  const user = ref({ id: 7 })
  auth.mockReturnValue({ user })
  const data = ref({ user_id: 7, items: [{ ... prior, id: '20', key: 'terms', previous: '1' }] })
  const records = [{ decision: 'accepted', version: 1 }]
  let finish!: (rows: typeof records) => void
  const query = vi.fn().mockResolvedValueOnce(records).mockImplementationOnce(() => new Promise((resolve) => {
    finish = resolve
  }))
  choices.mockReturnValue({ data, policies: { versionDecisions: { query } } })
  const host = defineComponent({
    setup() {
      const { labels } = providePolicyCenter('terms')
      return () => h('div', [1, 2, 3].map(v => h('p', labels('terms', v).map(label => label.text).join())))
    },
  })
  const wrapper = await mountSuspended(host)
  onTestFinished(() => wrapper.unmount())
  await flushPromises()
  expect(query).toHaveBeenCalledWith({ key: 'terms' })
  expect(wrapper.findAll('p').map(p => p.text())).toEqual(['当时 已同意', '沿用第 1 版：我已同意', ''])
  data.value.items[0]!.previous = '2'
  user.value = { id: 8 }
  finish(records)
  await flushPromises()
  expect(wrapper.text()).toBe('')
})
