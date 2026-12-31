import type { PermissionGrant } from '@shared/permissions'
import type { AdminUser, AdminUserList } from '@shared/types/user'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { ADMIN_COMMANDS, ADMIN_FILTER_KEYWORDS } from '@shared/admin-command'
import { ADMIN_FILTER_FIELDS } from '@shared/types/user'
import { flushPromises, mount } from '@vue/test-utils'
import AutoComplete from 'primevue/autocomplete'
import Paginator from 'primevue/paginator'
import { afterEach, expect, it, vi } from 'vitest'
import { h, ref } from 'vue'
import { TrpcApiError } from '~/composables/useTrpcClient'
import MyHeightTransition from '../MyHeightTransition.vue'
import UserCard from './UserCard.vue'
import UsersView from './UsersView.vue'

const boundary = vi.hoisted(() => ({ list_users: vi.fn(), filter_users_by_phone: vi.fn(), view_phone: vi.fn(), set_admin_role: vi.fn(), set_permissions: vi.fn(), ok: vi.fn(), error: vi.fn(), warn: vi.fn() }))
const readonly_grant: PermissionGrant = { field: 'admin_access', level: 'readonly' }
const viewer = ref({ id: 7, is_admin: false, permissions: [readonly_grant] })
mockNuxtImport('useApi', () => () => ({ admin: boundary }))
mockNuxtImport('useAuth', () => () => ({ user: viewer }))
mockNuxtImport('useMyToast', () => () => ({ ok: boundary.ok, error: boundary.error, warn: boundary.warn }))
mockNuxtImport('useDataSync', () => () => ({ subscribe: () => () => {} }))

const wrappers: { unmount: () => void }[] = []
afterEach(() => {
  wrappers.splice(0).forEach(wrapper => wrapper.unmount())
  vi.clearAllMocks()
})

function render_toast(mock: typeof boundary.ok) {
  expect(mock).toHaveBeenCalledExactlyOnceWith(expect.any(Function))
  const detail = mock.mock.calls[0]![0]
  const wrapper = mount({ render: () => h('div', [h(detail)]) })
  wrappers.push(wrapper)
  return wrapper
}

async function open(is_admin: boolean, others: Partial<AdminUser>[] = []) {
  viewer.value = { id: 7, is_admin, permissions: is_admin ? [] : [readonly_grant] }
  const user: AdminUser = {
    id: 8, username: '小猪', is_admin: true, is_verified: false, is_banned: false, is_online: false,
    phone: null, avatar_file: null, avatar_version: null, permissions: [], verified_note: null,
    created_at: '2026-11-01T00:00:00Z', last_online_at: null,
  }
  const users = [user, ... others.map(other => ({ ... user, ... other }))]
  boundary.list_users.mockResolvedValue({ total: users.length, users })
  const wrapper = await mountSuspended(UsersView, {
    slots: { header: ({ updated_at }: { updated_at: Date | null }) => h('time', { datetime: updated_at?.toISOString() }) },
    global: { stubs: {
      MyAvatar: true,
      MyDialog: { props: ['visible', 'header'], template: '<div v-if="visible" role="dialog" :aria-label="header"><slot /><slot name="footer" /></div>' },
      MyIcon: true,
    } },
  })
  wrappers.push(wrapper)
  await flushPromises()
  return wrapper
}

it('lets a read-only viewer filter users and explains a typed management command', async () => {
  const wrapper = await open(false)
  const input = wrapper.get('input[role="combobox"]')
  expect(input.attributes('placeholder')).toContain('筛选条件')
  expect(input.attributes('placeholder')).not.toContain('命令')
  expect(wrapper.find('button[aria-label="全选本页"]').exists()).toBe(false)
  expect(wrapper.get('.admin-user-card').find('button').exists()).toBe(false)
  const suggestions = wrapper.getComponent(AutoComplete)
  suggestions.vm.$emit('complete', { originalEvent: new Event('focus'), query: '' })
  await vi.waitFor(() => expect(suggestions.props('suggestions')).toEqual([... ADMIN_FILTER_FIELDS.filter(field => field !== 'phone'), ... ADMIN_FILTER_KEYWORDS]))

  await input.setValue('id > 0 ORDER BY phone')
  await wrapper.get('button[aria-label="应用筛选条件"]').trigger('click')
  expect(wrapper.get('.form-error').text()).toContain('只有管理员')
  expect(boundary.list_users).toHaveBeenCalledOnce()

  await input.setValue('demote')
  await wrapper.get('button[aria-label="应用筛选条件"]').trigger('click')
  expect(wrapper.get('.form-error').text()).toContain('只有管理员')
  expect(boundary.set_admin_role).not.toHaveBeenCalled()

  await input.setValue('id = 8')
  await wrapper.get('button[aria-label="应用筛选条件"]').trigger('click')
  await flushPromises()
  expect(boundary.list_users).toHaveBeenLastCalledWith({ page: 1, page_size: 10, filter: 'id = 8' })
  expect(wrapper.find('.form-error').exists()).toBe(false)
})

it('reveals a single number on demand, does not select the card, and forgets late results after a downgrade', async () => {
  const wrapper = await open(true, [{ id: 9, phone: '130****0009' }])
  const card = wrapper.findAllComponents(UserCard)[1]!
  const phone = card.get('button.link')
  expect(card.findAll('.link')).toHaveLength(1)
  expect(phone.text()).toBe('130****0009（受审计）')
  expect(boundary.view_phone).not.toHaveBeenCalled()
  const lookup = Promise.withResolvers<{ phone: string }>()
  boundary.view_phone.mockReturnValueOnce(lookup.promise)
  await phone.trigger('click')
  expect(phone.attributes('disabled')).toBeDefined()
  expect(phone.attributes('aria-busy')).toBe('true')
  expect(phone.find('.motion-safe\\:animate-spin').exists()).toBe(true)
  await phone.trigger('click')
  lookup.resolve({ phone: '13000000009' })
  await flushPromises()
  expect(boundary.view_phone).toHaveBeenCalledExactlyOnceWith(9)
  expect(card.props('selected')).toBe(false)
  expect(phone.find('.motion-safe\\:animate-spin').exists()).toBe(false)
  expect(phone.text()).toBe('13000000009')
  expect(card.props('user').phone).toBe('130****0009')
  await phone.trigger('click')
  expect(phone.text()).toBe('130****0009（受审计）')
  expect(card.text()).not.toContain('13000000009')
  const pending = Promise.withResolvers<{ phone: string }>()
  boundary.view_phone.mockReturnValueOnce(pending.promise)
  await phone.trigger('click')
  viewer.value = { id: 7, is_admin: false, permissions: [readonly_grant] }
  await flushPromises()
  pending.resolve({ phone: '13000000009' })
  await flushPromises()
  expect(card.text()).not.toContain('13000000009')
  expect(card.text()).toContain('130****0009')
  expect(card.text()).not.toContain('（受审计）')
  expect(card.find('.link').exists()).toBe(false)
})

it('labels actual phone columns, keeps the filter private, and ignores late results after clearing it', async () => {
  const wrapper = await open(true)
  const input = wrapper.get('input[role="combobox"]')
  const button = 'button[aria-label="执行筛选或命令（受审计）"]'
  await input.setValue('username = \'phone\'')
  expect(wrapper.find(button).exists()).toBe(false)
  await input.setValue('id > 0 ORDER BY users.`Phone` DESC')
  expect(wrapper.get(button).text()).toContain('（受审计）')
  const filter = 'NOT (id = 7 OR u.PHONE = \'13000000009\')'
  await input.setValue(filter)
  boundary.filter_users_by_phone.mockResolvedValueOnce({ users: [], total: 0 })
  await wrapper.get(button).trigger('click')
  await flushPromises()
  expect(boundary.filter_users_by_phone).toHaveBeenCalledExactlyOnceWith({ filter, page: 1, page_size: 10 })
  expect(boundary.list_users).toHaveBeenCalledOnce()
  expect(wrapper.text()).not.toContain('13000000009')
  expect(wrapper.text()).toContain('已暂停自动刷新')
  const pending = Promise.withResolvers<AdminUserList>()
  boundary.filter_users_by_phone.mockReturnValueOnce(pending.promise)
  await wrapper.get('button[aria-label="刷新（受审计）"]').trigger('click')
  await wrapper.get('button[aria-label="清除筛选条件"]').trigger('click')
  pending.resolve({ users: [], total: 0 })
  await flushPromises()
  expect(boundary.filter_users_by_phone).toHaveBeenCalledTimes(2)
  expect(boundary.list_users).toHaveBeenCalledTimes(2)
  expect(wrapper.text()).toContain('小猪')
})

it('names the action target and enables the batch action only after a user is selected', async () => {
  const wrapper = await open(true)
  const card = wrapper.get('.admin-user-card')
  expect(card.get('a[href="/u/8"]').text()).toBe('编辑资料')
  expect(card.find('button[aria-label="撤销管理员身份"]').exists()).toBe(true)
  const demote = wrapper.get('[aria-label="批量操作"]').get('button[aria-label="撤销管理员身份"]')
  expect(demote.attributes('disabled')).toBeDefined()

  await wrapper.get('input[role="combobox"]').setValue('DEMOTE')
  await wrapper.get('button[aria-label="执行筛选或命令"]').trigger('click')
  expect(wrapper.get('.form-error').text()).toContain('请先点选')
  await card.trigger('click')
  const sections = wrapper.findAll('section[aria-labelledby]')
  expect(sections[0]!.find('button[aria-label^="取消选择（"]').exists()).toBe(false)
  expect(wrapper.findAll('button[aria-label^="取消选择（"]')).toHaveLength(1)
  const clear_selection = sections[1]!.get('button[aria-label="取消选择（1）"]')
  expect(clear_selection.text()).toBe('取消选择（1）')
  expect(demote.attributes('disabled')).toBeUndefined()
  await clear_selection.trigger('click')
  expect(demote.attributes('disabled')).toBeDefined()
  expect(wrapper.get<HTMLInputElement>('input[role="combobox"]').element.value).toBe('DEMOTE')
  await card.trigger('click')
  expect(demote.attributes('disabled')).toBeUndefined()
  await wrapper.get('button[aria-label="执行筛选或命令"]').trigger('click')
  await flushPromises()
  expect(boundary.set_admin_role).toHaveBeenCalledExactlyOnceWith(8, false)
  const toast = render_toast(boundary.ok)
  expect(toast.text()).toBe('撤销管理员身份：小猪')
  expect(toast.get('.badge-info-outlined').text()).toBe('小猪')
  expect(wrapper.find('.form-error').exists()).toBe(false)
  expect(demote.attributes('disabled')).toBeDefined()
})

it('summarizes batch verification with the first user badge and the total', async () => {
  const wrapper = await open(true, [{ id: 9, username: '另一只小猪' }])
  const batch = wrapper.get('[aria-label="批量操作"]')
  await batch.get('button[aria-label="全选本页"]').trigger('click')
  await batch.get('button[aria-label="授予认证"]').trigger('click')
  const dialog = wrapper.get('[role="dialog"][aria-label="认证说明"]')
  const username = dialog.get('.badge-info-outlined')
  expect(username.text()).toBe('小猪')
  expect(username.element.parentElement?.textContent?.trim()).toBe('为小猪等，共 2 名用户')
  expect(dialog.text()).not.toContain('另一只小猪')
})

it('offers all local suggestions and lets ALL toggle the current page without a mutation', async () => {
  const wrapper = await open(true, [{ id: 9, username: '另一只小猪', is_admin: false }])
  const suggestions = wrapper.getComponent(AutoComplete)
  suggestions.vm.$emit('complete', { originalEvent: new Event('focus'), query: '' })
  await vi.waitFor(() => expect(suggestions.props('suggestions')).toEqual([... ADMIN_FILTER_FIELDS, ... ADMIN_FILTER_KEYWORDS, ... ADMIN_COMMANDS]))

  const input = wrapper.get('input[role="combobox"]')
  const execute = wrapper.get('button[aria-label="执行筛选或命令"]')
  const cards = wrapper.findAllComponents(UserCard)
  await input.setValue('all')
  await execute.trigger('click')
  expect(cards.map(card => card.props('selected'))).toEqual([true, true])
  await input.setValue('ALL')
  await execute.trigger('click')
  expect(cards.map(card => card.props('selected'))).toEqual([false, false])
  expect(boundary.list_users).toHaveBeenCalledTimes(1)
  expect(boundary.set_admin_role).not.toHaveBeenCalled()
})

it('groups the command and list controls and keeps each selectable result in its own animated card', async () => {
  const wrapper = await open(true, [{ id: 9, username: '另一只小猪', is_admin: false }])
  expect(Number.isFinite(Date.parse(wrapper.get('time').attributes('datetime')!))).toBe(true)
  const sections = wrapper.findAll('section[aria-labelledby]')
  expect(sections.map(section => section.get('h2').text())).toEqual(['命令', '用户列表'])
  expect(sections[0]!.get(':scope > .card').find('input[role="combobox"]').exists()).toBe(true)
  const controls = sections[1]!.get(':scope > .card')
  expect(controls.find('[aria-label="批量操作"]').exists()).toBe(true)
  expect(controls.find('nav[aria-label="用户列表分页"]').exists()).toBe(true)
  expect(controls.find('.admin-user-card').exists()).toBe(false)

  const list = sections[1]!.get('[role="list"][aria-label="用户卡片"]')
  const cards = wrapper.findAllComponents(UserCard)
  expect(cards.every(card => list.element.contains(card.element))).toBe(true)
  expect(list.element.closest('.my-height-transition')?.parentElement).toBe(sections[1]!.element)
  expect(cards.map(card => card.props('user').id)).toEqual([8, 9])
  expect(cards.map(card => card.findAllComponents(MyHeightTransition).length)).toEqual([1, 1])
  await cards[1]!.get('button[aria-label="修改权限"]').trigger('click')
  expect(cards[1]!.emitted('edit-permissions')).toHaveLength(1)
  expect(cards[1]!.emitted('toggle-select')).toBeUndefined()
  await cards[1]!.trigger('click')
  expect(cards.map(card => card.props('selected'))).toEqual([false, true])

  boundary.list_users.mockResolvedValue({ total: 0, users: [] })
  await controls.get('button[aria-label="刷新"]').trigger('click')
  await flushPromises()
  expect(controls.get('[role="status"]').text()).toContain('没有匹配的用户')
  expect(controls.find('button[aria-label^="取消选择（"]').exists()).toBe(false)
  expect(wrapper.findComponent(UserCard).exists()).toBe(false)
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
})

it('closes a batch verification dialog if a refresh removes any target and keeps the remaining selection', async () => {
  const wrapper = await open(true, [{ id: 9, username: '小明' }])
  const batch = wrapper.get('[aria-label="批量操作"]')
  await batch.get('[aria-label="全选本页"]').trigger('click')
  await batch.get('[aria-label="授予认证"]').trigger('click')
  const [first, second] = wrapper.findAllComponents(UserCard).map(card => card.props('user'))
  const refresh = wrapper.get('[aria-label="刷新"]')
  boundary.list_users.mockResolvedValueOnce({ total: 2, users: [second, first] })
  await refresh.trigger('click')
  await flushPromises()
  expect(wrapper.get('[role="dialog"]').text()).toContain('共 2 名用户')
  boundary.list_users.mockResolvedValueOnce({ total: 1, users: [first] })
  await refresh.trigger('click')
  await flushPromises()
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  expect(wrapper.getComponent(UserCard).props('selected')).toBe(true)
  await batch.get('[aria-label="授予认证"]').trigger('click')
  expect(wrapper.get('[role="dialog"]').text()).toContain('用户『小猪』')
})

it('stops a pending batch when a target leaves the same page, even if the target returns before the response', async () => {
  const wrapper = await open(true, [{ id: 9, username: '小明' }, { id: 10, username: '小红' }])
  const batch = wrapper.get('[aria-label="批量操作"]')
  const pending = Promise.withResolvers<void>()
  boundary.set_admin_role.mockReturnValueOnce(pending.promise)
  await batch.get('[aria-label="全选本页"]').trigger('click')
  await batch.get('[aria-label="撤销管理员身份"]').trigger('click')
  expect(boundary.set_admin_role).toHaveBeenCalledExactlyOnceWith(8, false)
  const refresh = wrapper.get('[aria-label="刷新"]')
  const users = wrapper.findAllComponents(UserCard).map(card => card.props('user'))
  boundary.list_users.mockResolvedValueOnce({ total: 2, users: users.slice(0, 2) })
  await refresh.trigger('click')
  await flushPromises()
  await refresh.trigger('click')
  await flushPromises()
  pending.resolve()
  await flushPromises()
  expect(boundary.set_admin_role).toHaveBeenCalledExactlyOnceWith(8, false)
  expect(wrapper.findAllComponents(UserCard).map(card => card.props('selected'))).toEqual([true, true, false])
  expect(boundary.ok).not.toHaveBeenCalled()
})

it('keeps processing a pending batch if all targets remain on the refreshed page', async () => {
  const wrapper = await open(true, [{ id: 9, username: '小明' }])
  const batch = wrapper.get('[aria-label="批量操作"]')
  const pending = Promise.withResolvers<void>()
  boundary.set_admin_role.mockReturnValueOnce(pending.promise)
  await batch.get('[aria-label="全选本页"]').trigger('click')
  await batch.get('[aria-label="撤销管理员身份"]').trigger('click')
  await wrapper.get('[aria-label="刷新"]').trigger('click')
  await flushPromises()
  pending.resolve()
  await flushPromises()
  expect(boundary.set_admin_role.mock.calls).toEqual([[8, false], [9, false]])
  expect(boundary.ok).toHaveBeenCalledOnce()
})

it('drops previous targets immediately on a page or filter change, including after a failed or late response', async () => {
  const wrapper = await open(true)
  const card = wrapper.getComponent(UserCard)
  const first_user = card.props('user')
  await card.trigger('click')
  await card.get('button[aria-label="授予认证"]').trigger('click')
  expect(wrapper.get('[role="dialog"]').text()).toContain(`用户『${first_user.username}』`)

  const late_page = Promise.withResolvers<AdminUserList>()
  boundary.list_users.mockReturnValueOnce(late_page.promise)
  wrapper.getComponent(Paginator).vm.$emit('page', { first: 10, rows: 10 })
  await flushPromises()
  expect(boundary.list_users).toHaveBeenLastCalledWith({ page: 2, page_size: 10, filter: undefined })
  expect(wrapper.findComponent(UserCard).exists()).toBe(false)
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  expect(wrapper.get('[aria-label="批量操作"] [aria-label="撤销管理员身份"]').attributes('disabled')).toBeDefined()

  boundary.list_users.mockRejectedValueOnce(new Error('offline'))
  const input = wrapper.get('input[role="combobox"]')
  const execute = wrapper.get('button[aria-label="执行筛选或命令"]')
  await input.setValue('id = 9')
  await execute.trigger('click')
  await flushPromises()
  late_page.resolve({ users: [first_user], total: 11 })
  await flushPromises()
  expect(wrapper.text()).toContain('用户列表读取失败')
  expect(wrapper.findComponent(UserCard).exists()).toBe(false)
  await input.setValue('DEMOTE')
  await execute.trigger('click')
  expect(wrapper.get('.form-error').text()).toContain('请先点选')
  expect(boundary.set_admin_role).not.toHaveBeenCalled()

  boundary.list_users.mockResolvedValueOnce({ total: 1, users: [{ ... first_user, id: 9, username: '另一只猪' }] })
  await wrapper.get('button[aria-label="刷新"]').trigger('click')
  await flushPromises()
  const new_card = wrapper.getComponent(UserCard)
  expect(new_card.props('user').id).toBe(9)
  expect(new_card.props('selected')).toBe(false)
})

it('shows the selected permission level and omits the permission badge title', async () => {
  const wrapper = await open(true, [{
    id: 9, username: '另一只猪', is_admin: false,
    permissions: [{ field: 'story_access', level: 'private_read' }],
  }])
  const card = wrapper.findAllComponents(UserCard)[1]!
  const badge = card.get('.badge-info-outlined')
  expect(badge.text()).toBe('蠢猪档案·机密可读')
  expect(badge.attributes('title')).toBeUndefined()

  await card.get('button[aria-label="修改权限"]').trigger('click')
  const dialog = wrapper.get('[role="dialog"][aria-label="修改权限"]')
  const [admin_levels, action_levels, content_levels, policy_levels] = dialog.findAll('[role="group"]')
  expect(dialog.text()).toContain('控制台·操作日志')
  expect(action_levels!.text()).toContain('敏感主体排查')
  expect(policy_levels!.text()).toContain('完全')
  const admin_unassigned = '无权访问控制台、不能以管理员身份访问用户主页'
  const content_unassigned = '无权查看蠢猪档案的机密内容、不能管理蠢猪档案'
  expect(dialog.text()).toContain(admin_unassigned)
  expect(dialog.text()).toContain('查看蠢猪档案完整的机密内容、附件')
  expect(dialog.text()).not.toContain(content_unassigned)

  await admin_levels!.findAll('button').find(button => button.text() === '只读')!.trigger('click')
  await content_levels!.findAll('button').find(button => button.text() === '未授予')!.trigger('click')
  expect(dialog.text()).toContain('遮盖后的手机号')
  expect(dialog.text()).not.toContain(admin_unassigned)
  expect(dialog.text()).toContain(content_unassigned)
})

it('discards a pending permission edit if a refresh makes its target an administrator', async () => {
  const wrapper = await open(true, [{ id: 9, username: '小明', is_admin: false }])
  const card = wrapper.findAllComponents(UserCard)[1]!
  const pending = Promise.withResolvers<void>()
  boundary.set_permissions.mockReturnValueOnce(pending.promise)
  await card.get('[aria-label="修改权限"]').trigger('click')
  await wrapper.get('[role="dialog"] [aria-label="保存"]').trigger('click')
  expect(boundary.set_permissions).toHaveBeenCalledExactlyOnceWith(9, [])
  boundary.list_users.mockResolvedValueOnce({ total: 1, users: [{ ... card.props('user'), is_admin: true }] })
  await wrapper.get('[aria-label="刷新"]').trigger('click')
  await flushPromises()
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  pending.resolve()
  await flushPromises()
  expect(boundary.ok).not.toHaveBeenCalled()
  expect(boundary.list_users).toHaveBeenCalledTimes(2)
})

it('clears open management controls on downgrade and the list itself on a denied refresh', async () => {
  const activity = { is_online: true, last_online_at: '2026-11-05T11:00:00Z' }
  const wrapper = await open(true, [
    { id: 9, username: '另一只猪', phone: '130****0009', is_admin: false, ... activity },
    { id: 7, username: '我', ... activity },
  ])
  const card = wrapper.findAllComponents(UserCard)[1]!
  const self = wrapper.findAllComponents(UserCard)[2]!
  expect(card.find('.avatar-online-badge').exists()).toBe(true)
  expect(card.text()).toContain('活跃')
  expect(card.text()).not.toContain('登录')
  await card.trigger('click')
  await card.get('button[aria-label="修改权限"]').trigger('click')
  expect(wrapper.get('[role="dialog"] .badge-info-outlined').text()).toBe('另一只猪')

  viewer.value = { id: 7, is_admin: false, permissions: [readonly_grant] }
  await flushPromises()
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  expect(wrapper.find('[aria-label="批量操作"]').exists()).toBe(false)
  expect(card.props('selected')).toBe(false)
  expect(card.text()).toContain('130****0009')
  expect(card.find('.avatar-online-badge').exists()).toBe(false)
  expect(card.text()).not.toMatch(/登录|活跃/)
  expect(self.find('.avatar-online-badge').exists()).toBe(true)
  expect(self.text()).toContain('活跃')
  expect(self.text()).not.toContain('登录')
  await card.trigger('click')
  expect(card.props('selected')).toBe(true)

  boundary.list_users.mockRejectedValueOnce({ data: { httpStatus: 403 } })
  await wrapper.get('button[aria-label="刷新"]').trigger('click')
  await flushPromises()
  expect(wrapper.emitted('access-denied')).toHaveLength(1)
  expect(wrapper.findComponent(UserCard).exists()).toBe(false)
  expect(wrapper.text()).not.toContain('130****0009')
  expect(wrapper.get('time').attributes('datetime')).toBeUndefined()
})

it('uses the same set-admin wording in the action and its success toast', async () => {
  const wrapper = await open(true, [{ id: 9, username: '小明', is_admin: false }])
  boundary.set_admin_role.mockResolvedValue(undefined)
  const card = wrapper.findAllComponents(UserCard).find(item => item.props('user').id === 9)!
  await card.get('button[aria-label="设为管理员"]').trigger('click')
  await flushPromises()
  expect(boundary.set_admin_role).toHaveBeenCalledExactlyOnceWith(9, true)
  const toast = render_toast(boundary.ok)
  expect(toast.text()).toBe('设为管理员：小明')
  expect(toast.get('.badge-info-outlined').text()).toBe('小明')
})

it('continues confirmed pre-write rejections in order and groups each reason with its first target and count', async () => {
  const wrapper = await open(true, [
    { id: 9, username: '小明' },
    { id: 10, username: '小红' },
    { id: 11, username: '小蓝' },
    { id: 12, username: '小绿' },
  ])
  const first_request = Promise.withResolvers<void>()
  boundary.set_admin_role
    .mockReturnValueOnce(first_request.promise)
    .mockRejectedValueOnce(new TrpcApiError('小明：不能修改该用户', 400, { code: 'ADMIN_TARGET_REJECTED' }))
    .mockRejectedValueOnce(new TrpcApiError('用户不存在', 404, { code: 'ADMIN_TARGET_REJECTED' }))
    .mockRejectedValueOnce(new TrpcApiError('小蓝: 不能修改该用户', 400, { code: 'ADMIN_TARGET_REJECTED' }))
    .mockResolvedValueOnce(undefined)
  const batch = wrapper.get('[aria-label="批量操作"]')
  await batch.get('[aria-label="全选本页"]').trigger('click')
  await batch.get('[aria-label="撤销管理员身份"]').trigger('click')
  await flushPromises()
  expect(boundary.set_admin_role.mock.calls).toEqual([[8, false]])
  first_request.resolve()
  await flushPromises()
  expect(boundary.set_admin_role.mock.calls).toEqual([[8, false], [9, false], [10, false], [11, false], [12, false]])
  const toast = render_toast(boundary.warn)
  expect(toast.findAll('.badge-info-outlined').map(badge => badge.text())).toEqual(['小明', '小红'])
  expect(toast.findAll('.break-words').map(row => row.text())).toEqual([
    '小明等 2 个用户：不能修改该用户',
    '小红：用户不存在',
  ])
  expect(boundary.error).not.toHaveBeenCalled()
  expect(boundary.ok).not.toHaveBeenCalled()
  expect(boundary.list_users).toHaveBeenCalledTimes(2)
})

it.each([
  { label: 'plain failure', status: undefined, marked: false },
  { label: 'unmarked business rejection', status: 400, marked: false },
  { label: 'unknown transport result', status: undefined, marked: true },
  { label: 'server failure', status: 500, marked: true },
  { label: 'permission denial', status: 403, marked: true },
  { label: 'unauthorized session', status: 401, marked: true },
])('stops at $label without trying later targets or treating the unknown result as a confirmed rejection', async ({ status, marked }) => {
  const wrapper = await open(true, [{ id: 9, username: '小明' }, { id: 10, username: '小红' }])
  const failure = new TrpcApiError('操作失败', status, marked ? { code: 'ADMIN_TARGET_REJECTED' } : undefined)
  boundary.set_admin_role
    .mockRejectedValueOnce(new TrpcApiError('不能修改该用户', 400, { code: 'ADMIN_TARGET_REJECTED' }))
    .mockRejectedValueOnce(failure)
  const batch = wrapper.get('[aria-label="批量操作"]')
  await batch.get('[aria-label="全选本页"]').trigger('click')
  await batch.get('[aria-label="撤销管理员身份"]').trigger('click')
  await flushPromises()
  expect(boundary.set_admin_role.mock.calls).toEqual([[8, false], [9, false]])
  if (status === 401) {
    expect(boundary.error).not.toHaveBeenCalled()
    expect(boundary.warn).not.toHaveBeenCalled()
    expect(boundary.list_users).toHaveBeenCalledTimes(1)
  }
  else {
    expect(boundary.error).toHaveBeenCalledExactlyOnceWith(failure)
    const toast = render_toast(boundary.warn)
    expect(toast.text()).toBe('小猪：不能修改该用户')
    expect(toast.get('.badge-info-outlined').text()).toBe('小猪')
    expect(boundary.list_users).toHaveBeenCalledTimes(2)
  }
  expect(boundary.ok).not.toHaveBeenCalled()
})

it.each(['page', 'filter', 'downgrade', 'account', 'unmount'] as const)('stops the old batch after a pending response if its %s changes', async (change) => {
  const wrapper = await open(true, [{ id: 9, username: '小明' }])
  const pending = Promise.withResolvers<void>()
  boundary.set_admin_role.mockReturnValueOnce(pending.promise)
  const batch = wrapper.get('[aria-label="批量操作"]')
  await batch.get('[aria-label="全选本页"]').trigger('click')
  await batch.get('[aria-label="撤销管理员身份"]').trigger('click')
  await flushPromises()
  expect(boundary.set_admin_role).toHaveBeenCalledExactlyOnceWith(8, false)

  if (change === 'page') {
    wrapper.getComponent(Paginator).vm.$emit('page', { first: 10, rows: 10 })
  }
  else if (change === 'filter') {
    await wrapper.get('input[role="combobox"]').setValue('id = 9')
    await wrapper.get('button[aria-label="执行筛选或命令"]').trigger('click')
  }
  else if (change === 'downgrade') {
    viewer.value = { id: 7, is_admin: false, permissions: [readonly_grant] }
  }
  else if (change === 'account') {
    viewer.value = { id: 70, is_admin: true, permissions: [] }
  }
  else {
    wrapper.unmount()
    wrappers.splice(wrappers.indexOf(wrapper), 1)
  }
  await flushPromises()
  const refresh_count = boundary.list_users.mock.calls.length
  if (change === 'page')
    pending.resolve()
  else
    pending.reject(new TrpcApiError('用户不存在', 404, { code: 'ADMIN_TARGET_REJECTED' }))
  await flushPromises()
  expect(boundary.set_admin_role).toHaveBeenCalledExactlyOnceWith(8, false)
  expect(boundary.list_users).toHaveBeenCalledTimes(refresh_count)
  expect(boundary.warn).not.toHaveBeenCalled()
  expect(boundary.error).not.toHaveBeenCalled()
  expect(boundary.ok).not.toHaveBeenCalled()
})

it.each([false, true])('keeps a single-user error unchanged, including a marked rejection: %s', async (marked) => {
  const wrapper = await open(true)
  const failure = marked ? new TrpcApiError('用户不存在', 404, { code: 'ADMIN_TARGET_REJECTED' }) : new Error('用户不存在')
  boundary.set_admin_role.mockRejectedValueOnce(failure)
  await wrapper.getComponent(UserCard).get('button[aria-label="撤销管理员身份"]').trigger('click')
  await flushPromises()
  expect(boundary.set_admin_role).toHaveBeenCalledExactlyOnceWith(8, false)
  expect(boundary.error).toHaveBeenCalledExactlyOnceWith(failure)
  expect(boundary.warn).not.toHaveBeenCalled()
})
