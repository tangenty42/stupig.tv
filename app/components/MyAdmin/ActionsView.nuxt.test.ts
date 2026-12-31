import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import MultiSelect from 'primevue/multiselect'
import SelectButton from 'primevue/selectbutton'
import { expect, it, onTestFinished, vi } from 'vitest'
import { ref } from 'vue'
import LoadError from '~/components/MyLoadError.vue'
import ActionsView from './ActionsView.vue'
import QueryButtons from './QueryButtons.vue'
import TimeField from './TimeField.vue'

const admin = vi.hoisted(() => ({ list_actions: vi.fn(), search_actions: vi.fn(), audit_detail: vi.fn(), action_detail: vi.fn(), action_resource: vi.fn(), inspect_action: vi.fn() }))
const viewer = ref({ id: 7, is_admin: false, permissions: [{ field: 'admin_access', level: 'readonly' }] })
const toast = vi.hoisted(() => ({ ok: vi.fn(), error: vi.fn() }))
mockNuxtImport('useMyToast', () => () => toast)
mockNuxtImport('useApi', () => () => ({ admin }))
mockNuxtImport('useAuth', () => () => ({ user: viewer }))

async function open(sensitive: boolean) {
  viewer.value.is_admin = sensitive
  const empty = { from: '2026-12-01T00:00:00.000Z', to: '2026-12-02T00:00:00.000Z', summary: [], audits: [], items: [] }
  admin.list_actions.mockReset().mockResolvedValue(empty)
  admin.search_actions.mockReset().mockResolvedValue(empty)
  const wrapper = await mountSuspended(ActionsView, { global: { stubs: {
    MyDialog: { props: ['visible'], template: '<div v-if="visible" role="dialog"><slot name="header" /><slot /></div>' },
  } } })
  onTestFinished(() => wrapper.unmount())
  await flushPromises()
  return wrapper
}

const edition = { key: 'terms', kind: 'agreement', version: 2, title: '用户协议旧版', is_current: false }
const signed = { type: 'policy_decision', relation: 'created', data: { ... edition, decision: 'declined', id: '18446744073709551615', source: 'prompt', at: '2026-12-01T00:00:00.000Z' } }

it('shows identification counts and the degradation rate among operations requiring identification', async () => {
  const wrapper = await open(false)
  const summary = [
    { action: 'sms.send', admitted: 8, limited: 2, failed: 1, unknown: 2, disabled: 7, inconclusive: 2, degraded: 1, required: 3 },
    { action: 'legal.respond', admitted: 10, limited: 0, failed: 0, unknown: 0, disabled: 0, inconclusive: 0, degraded: 0, required: 0 },
    { action: 'auth.register', admitted: 5, limited: 0, failed: 0, unknown: 0, disabled: 0, inconclusive: 0, degraded: 0, required: 5 },
  ]
  admin.list_actions.mockResolvedValueOnce({ from: null, to: '2026-12-01T00:00:00Z', summary, items: [] })
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  const cards = wrapper.findAll('[aria-label="操作概览"] dl')
  expect(cards[0]!.findAll('dt').map(label => label.text())).toEqual(['放行', '限流', '失败', '未知', '未配置', '无唯一结果', '降级占比'])
  expect(cards[0]!.findAll('dd').map(value => value.text())).toEqual(['8', '2', '1', '2', '7', '2', '33.3 %'])
  expect(cards[0]!.findAll('dd').at(- 1)!.attributes('title')).toBe('1 / 3')
  expect(cards[1]!.findAll('dd').at(- 1)!.text()).toBe('—')
  expect(cards[2]!.findAll('dd').at(- 1)!.text()).toBe('0 %')
  expect(wrapper.get('.p-paginator-current').text()).toContain(' / 25')
})

async function resources(full = true) {
  viewer.value.permissions = [{ field: 'admin_access', level: 'readonly' }]
  const wrapper = await open(full)
  const first = 'legal.respond'
  const items = [first, first, 'auth.register'].map((action, i) => ({ action, id: String(i + 1), status: 'succeeded' }))
  admin.list_actions.mockResolvedValueOnce({ summary: [{ action: first, admitted: 3, limited: 0 }], items })
  admin.action_detail.mockImplementation(async id => ({ ... items[Number(id) - 1], linked: id !== '3' }))
  admin.action_resource.mockReset()
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(admin.action_resource).not.toHaveBeenCalled()
  async function select(index: number) {
    await wrapper.findAll('tr[aria-haspopup="dialog"]')[index]!.trigger('click')
    await flushPromises()
    return wrapper.get('[role="dialog"]')
  }
  async function read(index: number) {
    const before = admin.action_resource.mock.calls.length
    const dialog = await select(index)
    expect(admin.action_resource).toHaveBeenCalledTimes(before)
    await dialog.get('button[aria-label="查看协议回答（受审计）"]').trigger('click')
    await flushPromises()
    return dialog
  }
  return { wrapper, select, read }
}

it.each([
  ['sms.send', 'verify_old_phone', '短信发送', '验证旧手机号'],
  ['security.challenge', 'login_password', '设备识别凭证', '密码登录'],
] as const)('groups the purpose of %s under its business divider', async (action, purpose, title, label) => {
  const { select } = await resources()
  const at = '2026-12-01T00:00:00.000Z'
  admin.action_detail.mockResolvedValueOnce({ id: '1', action, purpose, completed_at: at, cooldown_until: at })
  const dialog = await select(0)
  expect(dialog.findAll('[role="separator"]').map(item => item.text())).toEqual(['操作信息', `业务信息：${title}`, '技术信息'])
  const [operation, business, technical] = dialog.findAll('dl').map(list => list.text())
  expect(operation).toContain('完成时间')
  expect(operation).not.toContain('用途')
  expect(business).toContain(label)
  expect(business?.includes('冷却截止')).toBe(action === 'sms.send')
  expect(technical).not.toMatch(/用途|冷却截止|完成时间/)
  expect(admin.action_resource).not.toHaveBeenCalled()
})

it('keeps audit metadata separate from an action with the same id, including zero matches and permission changes', async () => {
  const wrapper = await open(true)
  expect(admin.list_actions).toHaveBeenCalledWith(expect.objectContaining({ scope: 'action' }))
  expect(wrapper.getComponent(SelectButton).props('options')?.map(item => item.label)).toEqual(['操作记录', '受审计查阅记录'])
  const created_at = '2026-12-01T00:00:00.000Z'
  const audit = { kind: 'audit', action: 'user_query', id: '1', actor_user_id: '7', target_user_id: '42', created_at, expires_at: null, match_count: '0', resource_result: null }
  const action = { kind: 'action', action: 'sms.send', id: '1', status: 'succeeded', created_at }
  admin.action_detail.mockReset()
  admin.list_actions.mockResolvedValueOnce({ summary: [{ action: action.action, admitted: 1, limited: 0 }], audits: [], items: [action] })
  await wrapper.get('#field-user_id').setValue('42')
  expect(wrapper.get('button[type="submit"]').text()).toBe('查询（受审计）')
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(wrapper.get('tbody tr').text()).toContain('成功')
  expect(wrapper.text()).toContain('翻页或调整每页条数（受审计）')
  admin.list_actions.mockResolvedValueOnce({ summary: [], audits: [{ action: audit.action, count: 1 }], items: [audit] })
  wrapper.getComponent(SelectButton).vm.$emit('update:modelValue', 'audit')
  await flushPromises()
  expect(admin.list_actions).toHaveBeenLastCalledWith(expect.objectContaining({ scope: 'audit' }))
  expect(admin.list_actions.mock.calls.at(- 1)![0]).not.toHaveProperty('user_id')
  expect(wrapper.get('button[type="submit"]').text()).toBe('查询')
  expect(wrapper.get('.p-paginator-current').text()).toContain('1 ~ 1 / 1')
  expect(wrapper.get('[aria-label="受审计查阅概览"] h2').text()).toBe('受审计查阅')
  expect(wrapper.findAll('thead th').map(cell => cell.text())).toEqual(['查阅事项', '查阅人', '查阅对象', '时间'])
  expect(wrapper.findAll('tbody td').slice(0, 2).map(cell => cell.text())).toEqual(['UID #7', 'UID #42'])
  await wrapper.get('tbody tr').trigger('click')
  const dialog = wrapper.get('[role="dialog"]')
  expect(dialog.findAll('dl')[0]!.text()).toBe('目标用户UID #42命中数量0')
  expect(dialog.text()).toContain('查询用户记录 (audit.query_user)')
  expect(dialog.text()).toContain('审计编号AUD #1')
  expect(dialog.text()).not.toContain('操作编号')
  expect(dialog.text()).toContain('永久保存')
  expect(dialog.text()).not.toContain('请求 UUID')
  expect(admin.action_detail).not.toHaveBeenCalled()
  viewer.value.is_admin = false
  await flushPromises()
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  expect(wrapper.findComponent(SelectButton).exists()).toBe(false)
  expect(wrapper.text()).not.toContain('UID #42')
})

it.each([
  ['search', '反查命中操作', { action_log_id: '42', search_query_id: '104' }, '查询审计编号AUD #104命中操作编号OP #42'],
  ['search', '反查命中操作', { action_log_id: '42' }, '查询审计编号未记录命中操作编号OP #42'],
  ['inspect', '查看敏感主体', { action_log_id: '42' }, '目标操作编号OP #42'],
  ['search_query', '反查 TSI 身份', { match_count: '0' }, 'TSI UUID未记录查询时间范围未记录命中数量0'],
  ['session_query', '查看登录记录', { target_user_id: '42' }, '目标用户UID #42'],
  ['phone_view', '查看手机号', { target_user_id: '42' }, '目标用户UID #42'],
  ['phone_filter', '按手机号筛选或排序', { match_count: '0' }, '命中数量0'],
] as const)('separates %s fields from the audit record itself', async (action, title, fields, expected) => {
  const wrapper = await open(true)
  const item = { kind: 'audit', action, id: '105', actor_user_id: '1', created_at: '2026-12-01T00:00:00.000Z', expires_at: null, ... fields }
  admin.list_actions.mockResolvedValueOnce({ summary: [], audits: [{ action, count: 1 }], items: [item] })
  wrapper.getComponent(SelectButton).vm.$emit('update:modelValue', 'audit')
  await flushPromises()
  await wrapper.get('tbody tr').trigger('click')
  const dialog = wrapper.get('[role="dialog"]')
  expect(dialog.findAll('[role="separator"]').map(section => section.text())).toEqual([`业务信息：${title}`, '审计信息'])
  const [business, audit] = dialog.findAll('dl')
  expect(business!.text()).toBe(expected)
  expect(audit!.findAll('dt').map(field => field.text())).toEqual(['审计编号', '查阅人', '查阅类型', '查阅时间', '保留至'])
  expect(audit!.get('dd').text()).toBe('AUD #105')
  expect(audit!.text()).not.toContain('#42')
})

it.each(['2026-12-01T00:00:00.000Z', null])('expires the masked search value while keeping zero matches and the range starting at %s', async (from) => {
  const wrapper = await open(true)
  const clock = useDisplayTimeContext()
  const expires = clock.value.now_ms + 60000
  const search = {
    from, to: '2026-12-02T00:00:00.000Z',
    masked_uuid: '90d464f4-…-13139a7930', expires_at: new Date(expires).toISOString(),
  }
  const item = { kind: 'audit', action: 'search_query', id: '104', actor_user_id: '1', search, match_count: '0', created_at: search.to, expires_at: null }
  admin.list_actions.mockResolvedValueOnce({ summary: [], audits: [{ action: item.action, count: 1 }], items: [item] })
  wrapper.getComponent(SelectButton).vm.$emit('update:modelValue', 'audit')
  await flushPromises()
  expect(wrapper.text()).not.toContain(search.masked_uuid)
  await wrapper.get('tbody tr').trigger('click')
  const business = wrapper.get('[role="dialog"] dl')
  expect(business.get('dd').text()).toBe(search.masked_uuid)
  const range = from ? /查询时间范围.+ 至 .+命中数量0/ : /查询时间范围截至 .+命中数量0/
  expect(business.text()).toMatch(range)
  const before = clock.value.now_ms
  onTestFinished(() => {
    clock.value.now_ms = before
  })
  clock.value.now_ms = expires
  await flushPromises()
  expect(business.get('dd').text()).toBe('已过期')
  expect(business.text()).toMatch(range)
})

it('gives each recorded access type one metric without a combined count in the heading', async () => {
  const wrapper = await open(true)
  admin.list_actions.mockResolvedValueOnce({
    summary: [], items: [], audits: [{ action: 'inspect', count: 2 }, { action: 'resource', count: 7 }],
  })
  wrapper.getComponent(SelectButton).vm.$emit('update:modelValue', 'audit')
  await flushPromises()
  const overview = wrapper.get('[aria-label="受审计查阅概览"]')
  expect(overview.get('h2').text()).toBe('受审计查阅')
  const cards = overview.findAll('dl > .card')
  expect(cards.map(card => card.get('dt').text())).toEqual(['查看敏感主体', '查看关联资源'])
  expect(cards.map(card => card.get('dd').text())).toEqual(['2', '7'])
})

it('filters access types without hidden operation filters, and shows the recorded resource outcome', async () => {
  const wrapper = await open(true)
  const select = (key: string) => wrapper.findAllComponents(MultiSelect).find(item => item.props('inputId') === key)!
  select('status').vm.$emit('update:modelValue', ['failed'])
  await wrapper.get('#field-record_id').setValue('invalid')
  wrapper.getComponent(SelectButton).vm.$emit('update:modelValue', 'audit')
  await flushPromises()
  expect(wrapper.find('#field-request_id').exists()).toBe(false)
  expect(wrapper.findAllComponents(MultiSelect)).toHaveLength(1)
  expect(select('action').props('options')).toHaveLength(8)
  expect(select('action').props('options')!.every(item => item.code.startsWith('audit.'))).toBe(true)
  select('action').vm.$emit('update:modelValue', ['resource'])
  const item = { kind: 'audit', action: 'resource', id: '1', actor_user_id: '7', action_log_id: '38', resource_result: 'forbidden', expires_at: null }
  admin.list_actions.mockResolvedValueOnce({ summary: [], audits: [{ action: item.action, count: 1 }], items: [item] })
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  const input = admin.list_actions.mock.calls.at(- 1)![0]
  expect(input).toMatchObject({ scope: 'audit', action: ['resource'] })
  expect(input).not.toHaveProperty('status')
  expect(input).not.toHaveProperty('request_id')
  expect(wrapper.findAll('tbody td')[1]!.text()).toBe('OP #38')
  await wrapper.get('tbody tr').trigger('click')
  const [business, audit] = wrapper.get('[role="dialog"]').findAll('dl')
  expect(business!.text()).toBe('目标操作编号OP #38查阅结果权限不足 (forbidden)')
  expect(audit!.text()).toContain('审计编号AUD #1')
})

it('shows status badges in the list and keeps result codes in the detail dialog', async () => {
  const wrapper = await open(true)
  const created_at = '2026-12-01T00:00:00.000Z'
  const items = [
    { id: '1', action: 'auth.login.password', status: 'succeeded', result_code: 'ok', result_user_id: '42', created_at },
    { id: '2', action: 'sms.send', purpose: 'verify_old_phone', status: 'rate_limited', result_code: 'daily_limit', actor_user_id: '7', created_at },
    { id: '3', action: 'security.challenge', status: 'pending', result_code: null, created_at },
  ]
  admin.list_actions.mockResolvedValueOnce({ summary: [{ action: 'sms.send', admitted: 2, limited: 1 }], items })
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  const table = wrapper.get('table[aria-label="操作记录"]')
  expect(table.findAll('thead th').map(cell => cell.text())).toEqual(['操作', '主体', '时间'])
  const rows = table.findAll('tbody tr')
  expect(rows.map(row => row.get('td').text())).toEqual(['登录用户 UID #42', 'UID #7', '匿名用户'])
  expect(rows.every(row => row.element.children.length === 3)).toBe(true)
  expect(table.text()).not.toMatch(/daily_limit|ok/)
  expect(rows[0]!.get('th').text()).toContain('成功')
  expect(rows[1]!.get('th').text()).toContain('限流')
  expect(rows[2]!.get('th').text()).toContain('进行中')
  expect(rows[1]!.get('th').text()).toContain('短信发送')
  expect(rows[1]!.get('th').text()).not.toContain('验证旧手机号')
  expect(rows[1]!.get('td:last-child time').attributes('datetime')).toBe(created_at)
  admin.action_detail.mockResolvedValueOnce(items[2])
  await rows[2]!.trigger('click')
  await flushPromises()
  expect(wrapper.get('[role="dialog"] dt').text()).toBe('操作者')
  expect(wrapper.get('[role="dialog"]').text()).toContain('结果码—')
})

it('shows the direction of an admin action and labels the two users separately in details', async () => {
  const wrapper = await open(true)
  const item = { id: '11', action: 'admin.reset_password', status: 'succeeded', actor_user_id: '7', target_user_id: '42', identification: 'not_required' }
  admin.list_actions.mockResolvedValueOnce({ summary: [{ action: item.action, admitted: 1, limited: 0 }], items: [item] })
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  const row = wrapper.get('tbody tr')
  expect(row.get('th').text()).toContain('重置用户密码')
  expect(row.get('td').text()).toBe('UID #7 → UID #42')
  admin.action_detail.mockResolvedValueOnce(item)
  await row.trigger('click')
  await flushPromises()
  const dialog = wrapper.get('[role="dialog"]')
  expect(dialog.findAll('dt').slice(0, 2).map(cell => cell.text())).toEqual(['大手发力者', '操作对象'])
  expect(dialog.findAll('dd').slice(0, 2).map(cell => cell.text())).toEqual(['UID #7', 'UID #42'])
  expect(dialog.text()).toContain('操作编号OP #11')
  expect(dialog.text()).not.toMatch(/匿名用户|敏感信息/)
})

it('keeps retry time in technical information and skips an empty business section', async () => {
  const { select } = await resources()
  admin.action_detail.mockResolvedValueOnce({ id: '1', action: 'auth.login.password', status: 'rate_limited', result_code: 'window_limit', denied_by: 'login', retry_at: '2026-12-01T00:00:00.000Z' })
  const dialog = await select(0)
  expect(dialog.findAll('[role="separator"]').map(item => item.text())).toEqual(['操作信息', '技术信息'])
  expect(dialog.findAll('dl')[0]!.text()).not.toContain('可重试时间')
  expect(dialog.findAll('dl')[1]!.text()).toContain('可重试时间')
  expect(dialog.text()).toContain('时间窗口超限 (window_limit)')
  expect(dialog.text()).toContain('登录 (login)')
})

it('leaves unfamiliar result and rule codes intact', async () => {
  const { select } = await resources()
  admin.action_detail.mockResolvedValueOnce({ id: '1', action: 'sms.send', result_code: 'legacy_limit', denied_by: 'retired_sms' })
  const dialog = await select(0)
  const fields = dialog.findAll('dl').at(- 1)!.findAll('dd').map(item => item.text())
  expect(fields).toContain('legacy_limit')
  expect(fields).toContain('retired_sms')
})

it('keeps sensitive resources hidden from read-only viewers', async () => {
  const { select } = await resources(false)
  const dialog = await select(0)
  expect(dialog.text()).not.toContain('查看协议回答')
  expect(admin.action_resource).not.toHaveBeenCalled()
})

it('loads a linked answer only after explicit access and marks every retry', async () => {
  const { select, read } = await resources()
  const legacy = await select(2)
  expect(legacy.text()).not.toContain('业务信息：')
  expect(admin.action_resource).not.toHaveBeenCalled()
  admin.action_resource.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(signed)
  const dialog = await read(0)
  expect(dialog.text()).toContain('操作信息')
  expect(dialog.text()).toContain('业务信息：协议回答')
  expect(dialog.text()).toContain('协议回答加载失败')
  await dialog.get('button[aria-label="重新加载（受审计）"]').trigger('click')
  await flushPromises()
  expect(dialog.get('a').attributes('href')).toBe('/legal/terms/2')
  for (const text of ['第 2 版', '已拒绝', '询问弹窗', '决定编号'])
    expect(dialog.text()).toContain(text)
  expect(dialog.findAll('dd').map(cell => cell.text())).toContain(`DEC #${signed.data.id}`)
  expect(admin.action_resource.mock.calls).toEqual([['1'], ['1']])
})

it.each(['created', 'reused', 'replayed', null])('shows only the four original decision fields for relation %s', async (relation) => {
  const { read } = await resources()
  admin.action_resource.mockResolvedValueOnce({ ... signed, relation })
  const dialog = await read(0)
  const fields = dialog.findAll('dl').find(list => list.find('a.story-card').exists())!
  expect(fields.findAll('dt').map(item => item.text())).toEqual(['协议', '申报来源', '决定时间', '决定编号'])
  const card = fields.get('a.story-card')
  expect(card.attributes('href')).toBe('/legal/terms/2')
  expect(card.text()).toContain(signed.data.title)
  expect(card.get('.badge-raw').text()).toBe('历史 第 2 版')
  expect(card.get('.badge-error-outlined').text()).toBe('当时 已拒绝')
  expect(fields.get('time').attributes('datetime')).toBe(signed.data.at)
  expect(dialog.text()).not.toMatch(/本次提交|重复请求|历史日志未记录|客户端申报来源/)
  expect(dialog.text()).toContain('是否放行')
  expect(dialog.text()).not.toContain('占次')
})

it.each([
  ['accepted', 'registration', '注册', '已同意'],
  ['declined', 'settings', '协议阅读页', '已拒绝'],
  ['withdrawn', 'settings', '共享撤回接口', '已撤回'],
  ['acknowledged', 'prompt', '询问弹窗', '已知悉'],
])('shows the recorded %s status on the card and identifies its source', async (decision, source, label, status) => {
  const { read } = await resources()
  admin.action_resource.mockResolvedValueOnce({ ... signed, data: { ... signed.data, decision, source, is_current: true } })
  const dialog = await read(0)
  const card = dialog.get('a.story-card')
  expect(card.findAll('.badge').map(item => item.text())).toEqual(['正文 第 2 版', `当时 ${status}`])
  expect(dialog.findAll('dd').map(item => item.text())).toContain(label)
})

it('filters by exact user ID without a separate decision browser', async () => {
  const wrapper = await open(true)
  const field = wrapper.get('#field-user_id')
  for (const invalid of ['18446744073709551616', '#', '##42', '#01']) {
    await field.setValue(invalid)
    await wrapper.get('form').trigger('submit')
    await flushPromises()
  }
  expect(admin.list_actions).toHaveBeenCalledTimes(1)
  for (const valid of [' 42 ', ' #42 ']) {
    await field.setValue(valid)
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(admin.list_actions).toHaveBeenLastCalledWith(expect.objectContaining({ user_id: '42' }))
  }
  expect(admin.list_actions).toHaveBeenCalledTimes(3)
  expect(wrapper.text()).not.toContain('查看协议回答')
  expect(wrapper.text()).not.toContain('UID #42')
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  viewer.value.is_admin = false
  await flushPromises()
  expect(wrapper.find('#field-user_id').exists()).toBe(false)
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  expect(wrapper.text()).not.toContain('#42')
  expect(admin.list_actions.mock.calls.at(- 1)?.[0]).not.toHaveProperty('user_id')
})

it('ignores late answers and clears the dialog when access changes', async () => {
  const { wrapper, read } = await resources()
  const delayed = Promise.withResolvers<unknown>()
  admin.action_resource.mockReturnValueOnce(delayed.promise).mockResolvedValueOnce({ ... signed, data: { ... signed.data, id: '9', decision: 'accepted' }, relation: 'reused' })
  const button = (await read(0)).get('button[aria-label="查看协议回答（受审计）"]')
  expect(button.attributes('disabled')).toBeDefined()
  await button.trigger('click')
  expect(admin.action_resource).toHaveBeenCalledTimes(1)
  const dialog = await read(1)
  delayed.resolve(signed)
  await flushPromises()
  expect(dialog.text()).toContain('DEC #9')
  expect(dialog.get('a.story-card').text()).toContain('已同意')
  expect(dialog.text()).not.toContain(signed.data.id)
  viewer.value.is_admin = false
  await flushPromises()
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
})

it.each([['missing', '不存在'], ['forbidden', '无权']])('keeps operation details for %s resources', async (type, text) => {
  const { read } = await resources()
  admin.action_resource.mockResolvedValueOnce({ type })
  const dialog = await read(0)
  expect(dialog.text()).toContain('提交协议回答')
  expect(dialog.text()).toContain(text)
  expect(dialog.find('a').exists()).toBe(false)
})

it('tracks the selected time range across shortcuts, manual edits and reset', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  vi.setSystemTime(new Date(2026, 11, 15, 12, 34, 56))
  const wrapper = await open(false)
  const buttons = () => wrapper.findAll('button[aria-pressed]')
  const selected = () => buttons().map(button => button.attributes('aria-pressed') === 'true')
  const start = () => wrapper.get<HTMLInputElement>('#from').element.value
  expect(start()).toContain('2026-12-14 12:34')
  expect(admin.list_actions).toHaveBeenLastCalledWith(expect.objectContaining({ from: new Date(2026, 11, 14, 12, 34).toISOString() }))
  expect(selected()).toEqual([false, true, false])
  await buttons()[2]!.trigger('click')
  expect(start()).toContain('2026-12-08 12:34')
  expect(selected()).toEqual([false, false, true])
  wrapper.getComponent(TimeField).vm.$emit('update:modelValue', new Date())
  await flushPromises()
  expect(selected()).toEqual([false, false, false])
  vi.setSystemTime(new Date(2026, 11, 15, 12, 35))
  wrapper.getComponent(QueryButtons).vm.$emit('reset')
  await flushPromises()
  expect(start()).toContain('2026-12-14 12:35')
  expect(selected()).toEqual([false, true, false])
})

it('keeps both cleared time fields and the user and policy filters when paging', async () => {
  const wrapper = await open(true)
  const action = wrapper.findAllComponents(MultiSelect).find(item => item.props('inputId') === 'action')!
  action.vm.$emit('update:modelValue', ['legal.respond'])
  await wrapper.get('#field-user_id').setValue('#42')
  const fields = wrapper.findAllComponents(TimeField)
  fields[1]!.vm.$emit('update:modelValue', new Date())
  await flushPromises()
  for (const field of fields)
    field.vm.$emit('update:modelValue', null)
  await flushPromises()
  expect(wrapper.get<HTMLInputElement>('#from').element.value).toBe('')
  expect(wrapper.get<HTMLInputElement>('#to').element.value).toBe('')
  expect(wrapper.get('[aria-label="快捷时间范围"]').find('[aria-pressed="true"]').exists()).toBe(false)
  const to = '2026-12-02T00:00:00.000Z'
  const page = { from: null, to, cursor: 'next', summary: [{ action: 'legal.respond', admitted: 11, limited: 0 }], items: [{ id: '33', action: 'legal.respond' }] }
  admin.list_actions.mockResolvedValue(page)
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  const filters = { scope: 'action', action: ['legal.respond'], user_id: '42', limit: 10, from: null }
  expect(admin.list_actions).toHaveBeenLastCalledWith({ ... filters, to: undefined })
  expect(wrapper.text()).not.toContain('查看协议回答')
  await wrapper.get('.p-paginator-next').trigger('click')
  await flushPromises()
  expect(admin.list_actions).toHaveBeenLastCalledWith({ ... filters, to, cursor: 'next' })
})

it('uses server codes for filters and clears incompatible purposes when switching actions', async () => {
  const wrapper = await open(false)
  expect(wrapper.find('#field-uuid').exists()).toBe(false)
  const select = (id: string) => wrapper.findAllComponents(MultiSelect).find(item => item.props('inputId') === id)!
  expect(select('action').props('filterFields')).toContain('value')
  const codes = select('action').props('options')!.map(option => option.value as string)
  expect(codes.filter(code => code.startsWith('legal.')).sort()).toEqual(['legal.respond'])
  expect(codes.filter(code => code.startsWith('admin.'))).toHaveLength(14)
  expect(codes).toHaveLength(20)
  expect(codes.some(code => code.startsWith('policy.'))).toBe(false)
  select('action').vm.$emit('update:modelValue', ['sms.send'])
  await flushPromises()
  for (const [id, value] of Object.entries({ purpose: 'login', denied_by: 'sms', result_code: 'daily_limit' })) {
    expect(select(id).props('options')).toContainEqual(expect.objectContaining({ value }))
    select(id).vm.$emit('update:modelValue', [value])
  }
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(admin.list_actions).toHaveBeenLastCalledWith(expect.objectContaining({ action: ['sms.send'], purpose: ['login'], denied_by: ['sms'], result_code: ['daily_limit'] }))
  select('action').vm.$emit('update:modelValue', ['sms.send', 'security.challenge'])
  await flushPromises()
  select('purpose').vm.$emit('update:modelValue', ['login', 'login_password'])
  select('denied_by').vm.$emit('update:modelValue', ['sms', 'challenge'])
  await flushPromises()
  expect(admin.list_actions).toHaveBeenCalledTimes(2)
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(admin.list_actions).toHaveBeenLastCalledWith(expect.objectContaining({
    action: ['sms.send', 'security.challenge'], purpose: ['login', 'login_password'], denied_by: ['sms', 'challenge'],
  }))
  select('action').vm.$emit('update:modelValue', ['security.challenge'])
  await flushPromises()
  expect(select('purpose').props('modelValue')).toEqual(['login_password'])
  expect(select('denied_by').props('modelValue')).toEqual(['challenge'])
  select('action').vm.$emit('update:modelValue', ['auth.register'])
  await flushPromises()
  expect(select('purpose').props('modelValue')).toEqual([])
  expect(select('denied_by').props('modelValue')).toEqual([])
  expect(admin.search_actions).not.toHaveBeenCalled()
})

it('shows a single spinner without results and keeps both populated cards during a refresh', async () => {
  const wrapper = await open(false)
  const first = Promise.withResolvers<unknown>()
  admin.list_actions.mockReturnValueOnce(first.promise)
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  const cards = () => wrapper.findAll('section[aria-busy="true"]')
  expect(wrapper.findAll('[role="status"][aria-label="正在加载操作记录"]')).toHaveLength(1)
  first.resolve({
    from: '2026-12-01T00:00:00.000Z', to: '2026-12-02T00:00:00.000Z',
    summary: [{ action: 'sms.send', admitted: 1, limited: 0 }], items: [{ id: '33', action: 'sms.send' }],
  })
  await flushPromises()
  const row = wrapper.get('tbody tr').element
  expect(wrapper.findAll('thead th').map(cell => cell.text())).toEqual(['操作', '时间'])
  expect(row.children).toHaveLength(2)
  expect(row.textContent).not.toContain('匿名用户')
  const refresh = Promise.withResolvers<unknown>()
  admin.list_actions.mockReturnValueOnce(refresh.promise)
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(cards()).toHaveLength(2)
  expect(wrapper.find('.loading-placeholder').exists()).toBe(false)
  expect(wrapper.get('tbody tr').element).toBe(row)
  refresh.reject(new Error('offline'))
  await flushPromises()
  expect(cards()).toHaveLength(0)
  expect(wrapper.get('tbody tr').element).toBe(row)
  expect(wrapper.find('[role="alert"]').exists()).toBe(true)
})

it('distinguishes a failed query without results from a successful empty retry', async () => {
  const wrapper = await open(false)
  admin.list_actions.mockRejectedValueOnce(new Error('offline'))
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(wrapper.getComponent(LoadError).attributes('role')).toBe('alert')
  expect(wrapper.get('[aria-label="操作概览"] [role="alert"]').text()).toContain('查询操作日志失败')
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(wrapper.findComponent(LoadError).exists()).toBe(false)
  expect(wrapper.find('[aria-label="操作概览"] [role="status"]').exists()).toBe(true)
  admin.list_actions.mockRejectedValueOnce(new Error('offline'))
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  const overview = wrapper.get('[aria-label="操作概览"]')
  expect(overview.get('[role="alert"]').text()).toContain('查询操作日志失败')
  expect(overview.find('[role="status"]').exists()).toBe(false)
})

it('shows both page numbers for 15 records and retries a failed next page with the original cursor', async () => {
  const wrapper = await open(false)
  const action = wrapper.findAllComponents(MultiSelect).find(item => item.props('inputId') === 'action')!
  action.vm.$emit('update:modelValue', ['sms.send'])
  const times = { from: '2026-12-01T00:00:00.000Z', to: '2026-12-02T00:00:00.000Z' }
  const page = { ... times, summary: [{ action: 'sms.send', admitted: 15, limited: 0 }], items: [{ id: '33', action: 'sms.send' }] }
  admin.list_actions.mockResolvedValueOnce({ ... page, cursor: 'next' })
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(wrapper.findAll('.p-paginator-page').map(button => button.text())).toEqual(['1', '2'])
  action.vm.$emit('update:modelValue', ['auth.register'])
  admin.list_actions.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(page)
  const next = () => wrapper.get('.p-paginator-next')
  await next().trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('翻页失败')
  expect(wrapper.get('.p-paginator-current').text()).toContain('1 ~ 10 / 15')
  await next().trigger('click')
  await flushPromises()
  expect(wrapper.get('.p-paginator-current').text()).toContain('11 ~ 15 / 15')
  expect(next().attributes('disabled')).toBeDefined()
  for (const [query] of admin.list_actions.mock.calls.slice(- 2))
    expect(query).toEqual({ ... times, action: ['sms.send'], limit: 10, cursor: 'next' })
})

it('jumps directly to an unseen page and back without querying skipped pages', async () => {
  const wrapper = await open(true)
  const times = { from: '2026-12-01T00:00:00.000Z', to: '2026-12-02T00:00:00.000Z' }
  const page = { ... times, summary: [{ action: 'sms.send', admitted: 31, limited: 0 }], items: [{ id: '33', action: 'sms.send' }] }
  admin.list_actions.mockResolvedValue({ ... page, cursor: 'next' })
  await wrapper.get('#field-user_id').setValue('42')
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  await wrapper.get('#field-user_id').setValue('99')
  const buttons = () => wrapper.findAll('.p-paginator-page')
  expect(buttons().map(button => button.text())).toEqual(['1', '2', '3', '4'])
  const query = { ... times, scope: 'action', user_id: '42', limit: 10 }
  admin.list_actions.mockClear()
  await buttons()[2]!.trigger('click')
  await flushPromises()
  expect(admin.list_actions.mock.calls).toEqual([[{ ... query, offset: 20 }]])
  expect(wrapper.get('.p-paginator-current').text()).toContain('21 ~ 30 / 31')
  await buttons()[1]!.trigger('click')
  await flushPromises()
  expect(admin.list_actions).toHaveBeenLastCalledWith({ ... query, offset: 10 })
  await buttons()[0]!.trigger('click')
  await flushPromises()
  expect(admin.list_actions).toHaveBeenLastCalledWith(query)
  expect(wrapper.get('.p-paginator-current').text()).toContain('1 ~ 10 / 31')
})

it('shows the detail loader only on the selected row and clears it on failure', async () => {
  const { wrapper } = await resources()
  const pending = Promise.withResolvers<unknown>()
  admin.action_detail.mockReturnValueOnce(pending.promise)
  const rows = wrapper.findAll('tbody tr')
  const selected = rows[1]!
  await selected.trigger('keydown', { key: 'Enter' })
  await flushPromises()
  const loader = '[role="status"][aria-label="正在加载操作详情"]'
  expect(wrapper.findAll(loader)).toHaveLength(1)
  expect(selected.get(loader).isVisible()).toBe(true)
  expect(selected.attributes('aria-busy')).toBe('true')
  expect(rows[0]!.attributes('aria-busy')).toBe('false')
  expect(selected.element.children).toHaveLength(3)
  pending.reject(new Error('offline'))
  await flushPromises()
  expect(wrapper.find(loader).exists()).toBe(false)
  expect(selected.attributes('aria-busy')).toBe('false')
  expect(selected.get('[role="alert"]').text()).toContain('读取详情失败')
})

it('keeps a retired rule available for its observed action and reports stale details beside the row', async () => {
  const wrapper = await open(false)
  const row = { id: '345', action: 'sms.send', denied_by: 'retired_sms', status: 'rate_limited' }
  admin.list_actions.mockResolvedValueOnce({
    from: '2026-12-01T00:00:00.000Z', to: '2026-12-02T00:00:00.000Z',
    summary: [{ action: row.action, admitted: 0, limited: 1 }], items: [row],
  })
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  admin.action_detail.mockRejectedValueOnce({ statusCode: 404 })
  await wrapper.get('tbody tr').trigger('click')
  await flushPromises()
  expect(wrapper.get('tbody tr [role="alert"]').text()).toContain('已过期')
  const select = (id: string) => wrapper.findAllComponents(MultiSelect).find(item => item.props('inputId') === id)!
  select('action').vm.$emit('update:modelValue', [row.action])
  await flushPromises()
  expect(select('denied_by').props('options')).toContainEqual(expect.objectContaining({ value: row.denied_by }))
  select('denied_by').vm.$emit('update:modelValue', [row.denied_by])
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(admin.list_actions).toHaveBeenLastCalledWith(expect.objectContaining({ denied_by: [row.denied_by] }))
  select('action').vm.$emit('update:modelValue', ['auth.register'])
  await flushPromises()
  expect(select('denied_by').props('modelValue')).toEqual([])
})

it('hides identity search when ThirdSword is not configured', async () => {
  const config: { thirdsword: ReturnType<typeof useRuntimeConfig>['public']['thirdsword'] | null } = useRuntimeConfig().public
  const original = config.thirdsword
  config.thirdsword = null
  onTestFinished(() => {
    config.thirdsword = original
  })
  const wrapper = await open(true)
  expect(wrapper.find('#field-uuid').exists()).toBe(false)
})

it('uses the configured application for audited searches and clears the identity on permission loss', async () => {
  const config = useRuntimeConfig().public
  const original = config.thirdsword
  config.thirdsword = { appId: 'local', collectOrigin: 'https://collect.example.test' }
  onTestFinished(() => {
    config.thirdsword = original
  })
  const wrapper = await open(true)
  const uuid = '46c1c07d-46f0-47aa-9a66-53a4f6fd0912'
  expect(wrapper.find('#field-app').exists()).toBe(false)
  for (const id of ['record_id', 'uuid']) {
    const input = wrapper.get(`#field-${id}`)
    const error = () => wrapper.find(`#field-${id}-error`)
    await input.setValue('invalid')
    expect(error().exists()).toBe(false)
    await input.trigger('blur')
    await flushPromises()
    expect(error().text()).toMatch(/\p{Script=Han}/u)
    await input.setValue('')
    await input.trigger('blur')
    await flushPromises()
    expect(error().exists()).toBe(false)
  }
  expect(admin.list_actions).toHaveBeenCalledTimes(1)
  await wrapper.get('#field-uuid').setValue('invalid')
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(admin.search_actions).not.toHaveBeenCalled()
  await wrapper.get('#field-uuid').setValue(uuid)
  expect(wrapper.get('button[type="submit"]').text()).toBe('查询（受审计）')
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  expect(admin.search_actions).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ app: 'local', uuid }))
  viewer.value.is_admin = false
  await flushPromises()
  expect(wrapper.find('#field-uuid').exists()).toBe(false)
  expect(admin.list_actions).toHaveBeenCalledTimes(2)
})

it('shows permanent retention without exposing the database expiry marker', async () => {
  const wrapper = await open(true)
  const row = { id: '80', action: 'legal.respond', identification: 'not_required', expires_at: null }
  admin.list_actions.mockResolvedValueOnce({ summary: [{ action: row.action, admitted: 1, limited: 0 }], items: [row] })
  admin.action_detail.mockResolvedValueOnce(row)
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  await wrapper.get('tbody tr').trigger('click')
  await flushPromises()
  const dialog = wrapper.get('[role="dialog"]')
  expect(dialog.findAll('[role="separator"]').map(item => item.text())).toContain('技术信息')
  expect(dialog.find('details').exists()).toBe(false)
  expect(dialog.text()).toContain('永久保存')
})

it('copies the inspected TSI only on demand without displaying it', async () => {
  const wrapper = await open(true)
  const row = { id: '81', action: 'auth.register', identification: 'reused' }
  const uuid = '46c1c07d-46f0-47aa-9a66-53a4f6fd0912'
  const write = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('denied')).mockResolvedValue(undefined)
  onTestFinished(() => {
    write.mockRestore()
  })
  admin.list_actions.mockResolvedValueOnce({ summary: [{ action: row.action, admitted: 1, limited: 0 }], items: [row] })
  admin.action_detail.mockResolvedValueOnce(row)
  admin.inspect_action.mockResolvedValueOnce({ app: 'private-app', uuid, expires_at: new Date(Date.now() + 60000).toISOString() })
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  await wrapper.get('tbody tr').trigger('click')
  await flushPromises()
  const dialog = wrapper.get('[role="dialog"]')
  await dialog.get('button[aria-label="查看敏感信息（受审计）"]').trigger('click')
  await flushPromises()
  expect(dialog.findAll('button[aria-label="复制主体 TSI UUID"]')).toHaveLength(1)
  expect(dialog.text()).not.toContain(uuid)
  expect(dialog.text()).not.toContain('private-app')
  expect(write).not.toHaveBeenCalled()
  await dialog.get('button[aria-label="复制主体 TSI UUID"]').trigger('click')
  await flushPromises()
  expect(toast.error).toHaveBeenCalledOnce()
  await dialog.get('button[aria-label="复制主体 TSI UUID"]').trigger('click')
  await flushPromises()
  expect(write).toHaveBeenLastCalledWith(uuid)
  expect(toast.ok).toHaveBeenCalledOnce()
})

it('keeps the detail open after inspection fails and discards the retry on permission loss', async () => {
  const wrapper = await open(true)
  const row = { id: '82', action: 'auth.register', status: 'succeeded', result_code: 'ok', identification: 'new' }
  admin.list_actions.mockResolvedValueOnce({
    from: '2026-12-01T00:00:00.000Z', to: '2026-12-02T00:00:00.000Z',
    summary: [{ action: row.action, admitted: 1, limited: 0 }], items: [row],
  })
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  admin.action_detail.mockResolvedValueOnce(row)
  await wrapper.get('tbody tr').trigger('keydown', { key: 'Enter' })
  await flushPromises()
  const dialog = wrapper.get('[role="dialog"]')
  expect(dialog.text()).toContain('成功 (ok)')
  expect(dialog.text()).not.toMatch(/原因|拒绝规则|用途|冷却截止|可重试时间/)
  admin.inspect_action.mockRejectedValueOnce(new Error('offline'))
  await dialog.get('button[aria-label="查看敏感信息（受审计）"]').trigger('click')
  await flushPromises()
  expect(dialog.get('[role="alert"]').text()).toContain('读取敏感主体失败')
  const retry = Promise.withResolvers<unknown>()
  admin.inspect_action.mockReturnValueOnce(retry.promise)
  await dialog.get('button[aria-label="查看敏感信息（受审计）"]').trigger('click')
  viewer.value.is_admin = false
  retry.resolve({ app: 'private-app', uuid: 'private-uuid' })
  await flushPromises()
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  expect(wrapper.text()).not.toContain('private-uuid')
})

it('parses typed record IDs without losing precision or mixing namespaces', async () => {
  const wrapper = await open(true)
  const submit = async (value: string) => {
    await wrapper.get('#field-record_id').setValue(value)
    await wrapper.get('form').trigger('submit')
    await flushPromises()
  }
  expect(wrapper.text()).not.toContain('请求 UUID')
  await wrapper.get('#field-user_id').setValue('UID #7')
  for (const invalid of ['AUD #42', 'UID #42', 'DEC #42', 'OP #0', 'OP #18446744073709551616'])
    await submit(invalid)
  expect(admin.list_actions).toHaveBeenCalledTimes(1)
  for (const valid of ['42', '#42', ' OP #42 ']) {
    await submit(valid)
    expect(admin.list_actions).toHaveBeenLastCalledWith(expect.objectContaining({ record_id: '42', user_id: '7', scope: 'action' }))
  }
  expect(admin.list_actions).toHaveBeenCalledTimes(4)
  wrapper.getComponent(SelectButton).vm.$emit('update:modelValue', 'audit')
  await flushPromises()
  expect(wrapper.get<HTMLInputElement>('#field-record_id').element.value).toBe('')
  await submit('OP #42')
  expect(wrapper.get('#field-record_id-error').text()).toContain('编号类型不匹配')
  expect(admin.list_actions).toHaveBeenCalledTimes(5)
  await submit('AUD #18446744073709551615')
  expect(admin.list_actions).toHaveBeenLastCalledWith(expect.objectContaining({ record_id: '18446744073709551615', scope: 'audit' }))
})

it('follows audit and action links in place, returns without requerying, and never loads sensitive data automatically', async () => {
  const wrapper = await open(true)
  const hit = { kind: 'audit', id: '43', actor_user_id: '7', action: 'search', action_log_id: '42', search_query_id: '42', expires_at: null }
  const query = { ... hit, id: '42', action: 'search_query', action_log_id: null, search_query_id: null, match_count: '1' }
  admin.list_actions.mockResolvedValueOnce({ summary: [], audits: [{ action: hit.action, count: 1 }], items: [hit] })
  admin.audit_detail.mockReset().mockResolvedValueOnce(query)
  admin.action_detail.mockReset().mockRejectedValueOnce({ statusCode: 404 }).mockResolvedValueOnce({
    kind: 'action', id: '42', action: 'legal.respond', actor_user_id: '7', linked: true, status: 'succeeded',
  })
  admin.action_resource.mockClear()
  admin.inspect_action.mockClear()
  wrapper.getComponent(SelectButton).vm.$emit('update:modelValue', 'audit')
  await flushPromises()
  expect(wrapper.get('tbody a').attributes('href')).toBe('/u/7')
  expect(wrapper.findAll('tbody .link').map(item => item.text())).toEqual(['UID #7', 'OP #42'])
  await wrapper.get('tbody a').trigger('keydown', { key: 'Enter' })
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  await wrapper.get('tbody tr').trigger('click')
  const follow = async (selector: string) => {
    await wrapper.get(`[role="dialog"] ${selector}`).trigger('click')
    await flushPromises()
    expect(wrapper.findAll('[role="dialog"]')).toHaveLength(1)
  }
  const back = 'button[aria-label="返回上一条查阅详情"]'
  const linkedNumbers = () => wrapper.findAll('[role="dialog"] .link').map(item => item.text()).filter(text => /^(?:OP|AUD) #/.test(text))
  expect(linkedNumbers()).toEqual(['AUD #42', 'OP #42'])
  await follow('[data-target="audit"]')
  expect(admin.audit_detail).toHaveBeenCalledExactlyOnceWith('42')
  expect(wrapper.get('[role="dialog"]').text()).toContain('审计编号AUD #42')
  expect(linkedNumbers()).toEqual([])
  const focus = vi.spyOn(HTMLElement.prototype, 'focus')
  onTestFinished(() => focus.mockRestore())
  await follow(back)
  expect(focus.mock.contexts.at(- 1)).toBe(wrapper.get('[role="dialog"] [data-target="audit"]').element)
  expect(wrapper.get('[role="dialog"]').text()).toContain('审计编号AUD #43')
  await follow('[data-target="action"]')
  expect(wrapper.get('[role="dialog"] [role="alert"]').text()).toContain('过期')
  await follow('[data-target="action"]')
  expect(admin.action_detail).toHaveBeenLastCalledWith('42')
  expect(wrapper.get('[role="dialog"]').text()).toContain('操作编号OP #42')
  expect(linkedNumbers()).toEqual([])
  expect(wrapper.get('[role="dialog"]').text()).toContain('查看协议回答（受审计）')
  expect(admin.action_resource).not.toHaveBeenCalled()
  expect(admin.inspect_action).not.toHaveBeenCalled()
  await follow(back)
  expect(focus.mock.contexts.at(- 1)).toBe(wrapper.get('[role="dialog"] [data-target="action"]').element)
  expect(wrapper.get('[role="dialog"]').text()).toContain('审计编号AUD #43')
  expect(admin.list_actions).toHaveBeenCalledTimes(2)
})

it('copies the full typed identifier for a signed decision', async () => {
  const { read } = await resources()
  admin.action_resource.mockResolvedValueOnce(signed)
  const dialog = await read(0)
  expect(dialog.findAll('.link').some(item => item.text().startsWith('DEC #'))).toBe(false)
  const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
  onTestFinished(() => {
    write.mockRestore()
  })
  await dialog.get('button[aria-label^="复制 DEC #"]').trigger('click')
  expect(write).toHaveBeenCalledExactlyOnceWith(`DEC #${signed.data.id}`)
})

it('keeps operation links styled across rows while a detail request prevents repeat clicks', async () => {
  const wrapper = await open(true)
  const items = ['49', '40'].map((id, index) => ({
    kind: 'audit', id: String(index + 1), actor_user_id: '7', action: 'inspect', action_log_id: id, expires_at: null,
  }))
  admin.list_actions.mockResolvedValueOnce({ summary: [], audits: [{ action: 'inspect', count: items.length }], items })
  wrapper.getComponent(SelectButton).vm.$emit('update:modelValue', 'audit')
  await flushPromises()
  const pending = Promise.withResolvers<unknown>()
  admin.action_detail.mockReset().mockReturnValueOnce(pending.promise)
  const links = wrapper.findAll('tbody [data-target="action"]')
  const disabled = () => wrapper.findAll<HTMLButtonElement>('tbody button.link').map(link => link.element.disabled)
  expect(links.map(link => link.text())).toEqual(['OP #49', 'OP #40'])
  expect(disabled()).toEqual([false, false])
  await links[0]!.trigger('click')
  expect(disabled()).toEqual([true, true])
  await links[1]!.trigger('click')
  expect(admin.action_detail).toHaveBeenCalledExactlyOnceWith('49')
  pending.resolve({ kind: 'action', id: '49', action: 'auth.login.password', status: 'succeeded' })
  await flushPromises()
  expect(disabled()).toEqual([false, false])
  expect(wrapper.get('[role="dialog"]').text()).toContain('操作编号OP #49')
})

it('does not reopen linked records when audit permission is lost during navigation', async () => {
  const wrapper = await open(true)
  const hit = { kind: 'audit', id: '102', actor_user_id: '7', action: 'search', action_log_id: '42', search_query_id: '101', expires_at: null }
  admin.list_actions.mockResolvedValueOnce({ summary: [], audits: [{ action: hit.action, count: 1 }], items: [hit] })
  wrapper.getComponent(SelectButton).vm.$emit('update:modelValue', 'audit')
  await flushPromises()
  const pending = Promise.withResolvers<unknown>()
  admin.audit_detail.mockReset().mockReturnValueOnce(pending.promise)
  await wrapper.get('tbody tr').trigger('click')
  await wrapper.get('[role="dialog"] [data-target="audit"]').trigger('click')
  expect(admin.audit_detail).toHaveBeenCalledExactlyOnceWith('101')
  expect(wrapper.findAll('[role="dialog"] [data-target].link:disabled')).toHaveLength(2)
  viewer.value.is_admin = false
  pending.resolve({ ... hit, id: '101', action: 'search_query', action_log_id: null, search_query_id: null })
  await flushPromises()
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  expect(wrapper.text()).not.toContain('AUD #101')
  expect(wrapper.find('#field-user_id').exists()).toBe(false)
})
