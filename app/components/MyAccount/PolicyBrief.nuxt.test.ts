import type { PolicyCardItem } from '~/features/account/policies'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { afterEach, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import PolicyBrief from './PolicyBrief.vue'

const toast_ok = vi.hoisted(() => vi.fn())
mockNuxtImport('useAuth', () => () => ({ user: ref({ id: 7, is_admin: false }) }))
mockNuxtImport('useMyToast', () => () => ({ ok: toast_ok }))
const query = vi.hoisted(() => vi.fn())
mockNuxtImport('useApi', () => () => ({ policies: { getPublic: { query } } }))
afterEach(() => query.mockReset())

const item: PolicyCardItem = {
  key: 'privacy', kind: 'notice', title: '隐私告知', version: 3, answered_version: null, answer: null,
  description: '隐私说明', summary: '询问摘要', paused: false, effective_at: '2026-12-15T12:00:00Z',
  scope: { purpose: '保障安全', audience: '所有访客', fields: '登录时间', retention: '三天' },
  changes: ['初版', '缩短保留时间'],
}
const global = { stubs: { MyIcon: true } }

it('shows the summary and scope with the preview choices only for an unanswered question', async () => {
  const wrapper = await mountSuspended(PolicyBrief, { props: { item, question: true, preview: true }, global })
  for (const text of ['首次询问', item.title, item.description!, item.summary, ... Object.values(item.scope)])
    expect(wrapper.text()).toContain(text)
  expect(wrapper.get('dl').text()).not.toContain('发布说明')
  expect(wrapper.get('header .badge-info').text()).toBe('正文 第 3 版')
  await wrapper.get('footer button:last-child').trigger('click')
  expect(wrapper.emitted('choose')).toEqual([[true]])
  await wrapper.setProps({ question: false })
  expect(wrapper.find('footer').exists()).toBe(false)
  wrapper.unmount()
})

it('links the embedded prompt to its exact edition without loading the body or recording a choice', async () => {
  const wrapper = await mountSuspended(PolicyBrief, { props: { item, embedded: true }, global })
  const full = wrapper.get('article a')
  expect(full.text()).toBe('查看完整协议')
  expect(full.attributes('href')).toBe('/legal/privacy/3?from=policy-prompt')
  expect(full.attributes('target')).toBe('_blank')
  expect(full.attributes('rel')).toContain('noopener')
  expect(wrapper.find('header, footer, button').exists()).toBe(false)
  await full.trigger('click')
  expect(query).not.toHaveBeenCalled()
  expect(wrapper.emitted('choose')).toBeUndefined()
  wrapper.unmount()
})

it('centers the standalone agreement link and shows two filled choices with icons', async () => {
  const wrapper = await mountSuspended(PolicyBrief, {
    props: { item: { ... item, kind: 'agreement' }, preview: true, question: true },
    global,
  })
  const full = wrapper.get('button[aria-label="查看完整协议"]')
  expect(full.classes()).toContain('mx-auto')
  expect(full.classes()).toContain('p-button-secondary')
  expect(full.classes()).not.toContain('p-button-outlined')
  const choices = wrapper.findAll('footer button')
  expect(choices[0]!.classes()).toContain('p-button-danger')
  expect(choices.map(choice => choice.text())).toEqual(['不同意', '同意本版'])
  expect(choices.map(choice => choice.get('[name]').attributes('name'))).toEqual(['lucide:x', 'lucide:check'])
  for (const choice of choices) {
    expect(choice.classes()).not.toContain('p-button-outlined')
    await choice.trigger('click')
  }
  expect(wrapper.emitted('choose')).toEqual([[false], [true]])
  wrapper.unmount()
})

it('simulates opening the draft without reading public content and shows changes on renewal', async () => {
  const wrapper = await mountSuspended(PolicyBrief, {
    props: { item: { ... item, answered_version: 2, answer: 'acknowledged', description: item.summary }, preview: true, question: true, pending: true },
    global,
  })
  expect(wrapper.text()).toContain('再次确认')
  expect(wrapper.text()).not.toContain('上次回答')
  expect(wrapper.text().match(/询问摘要/g)).toHaveLength(1)
  expect(wrapper.get('dl').text()).toContain('发布说明')
  expect(wrapper.find('a').exists()).toBe(false)
  expect(wrapper.get('footer button').text()).toBe('稍后查看')
  await wrapper.get('button[aria-label="查看完整协议"]').trigger('click')
  expect(toast_ok).toHaveBeenCalledWith('假装打开协议详情页~')
  expect(wrapper.emitted('choose')).toBeUndefined()
  expect(query).not.toHaveBeenCalled()
  expect(wrapper.get('footer button:last-child').attributes('disabled')).toBeDefined()
  wrapper.unmount()
})
