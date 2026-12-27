import type { SessionOverview } from '@shared/types/session'
import type { Profile } from '@shared/types/user'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import ProfileSessions from './ProfileSessions.vue'

const { mock_sessions } = vi.hoisted(() => ({ mock_sessions: vi.fn() }))
vi.mock('~/features/account/profile', () => ({ useAccountSessions: () => mock_sessions() }))

async function mount_sessions(initial: SessionOverview | null, failed = false, editable = false, other = true) {
  const sessions = ref(initial)
  const active = ref(true)
  const loading = ref(false)
  const load_failed = ref(failed)
  const refresh = vi.fn(async () => {
    loading.value = true
  })
  const clear_sessions = () => {
    sessions.value = null
  }
  mock_sessions.mockReturnValue({ sessions, active, loading, load_failed, pending_id: ref(null), ready: Promise.resolve(), refresh, clear_sessions, force_logout: vi.fn() })
  const wrapper = await mountSuspended(ProfileSessions, {
    props: { profile: { id: 7, editable, sensitive_readable: true } as Profile, isViewingOther: other },
    global: { stubs: { MyHeightSection: { template: '<section><slot /></section>' }, MyIcon: true } },
  })
  return { wrapper, sessions, active, loading, load_failed, refresh }
}

it('groups logged out sessions with expired sessions and only offers logout on active remote devices', async () => {
  const active = {
    id: 1, is_logged_out: false, is_expired: false, is_online: true,
    login_at: '2026-01-01T00:00:00.000Z', last_seen_at: '2026-01-01T01:00:00.000Z',
    ip: '192.0.2.1', device: '远程设备', is_current: false,
  }
  const { wrapper } = await mount_sessions({ records: [
    active,
    { ... active, id: 2, device: '本机', is_current: true },
    { ... active, id: 3, device: '退出设备', is_logged_out: true, is_online: false },
    { ... active, id: 4, device: '过期设备', is_expired: true, is_online: false },
  ] }, false, true)
  try {
    expect(wrapper.text()).toContain('远程设备')
    expect(wrapper.text()).not.toContain('退出设备')
    expect(wrapper.findAll('button[aria-label="强制退出"]')).toHaveLength(1)
    await wrapper.findAll('button').find(button => button.text().includes('已失效'))!.trigger('click')
    expect(wrapper.text()).toContain('退出设备')
    expect(wrapper.text()).toContain('过期设备')
    expect(wrapper.text()).not.toContain('远程设备')
    expect(wrapper.text()).not.toContain('强制退出')
  }
  finally {
    wrapper.unmount()
  }
})

it('shows the title before an audited read, loads on the button and offers manual refresh and collapse', async () => {
  const { wrapper, sessions, loading, load_failed, refresh } = await mount_sessions(null, false, true)
  try {
    expect(wrapper.get('h2').text()).toBe('登录记录')
    expect(wrapper.text()).not.toMatch(/仅供管理员|已失效|刷新|暂无记录/)
    const load = wrapper.get('button[aria-label="管理登录设备（受审计）"]')
    await load.trigger('click')
    expect(load.attributes('aria-busy')).toBe('true')
    expect(load.attributes('disabled')).toBeDefined()
    loading.value = false
    load_failed.value = true
    await nextTick()
    await wrapper.get('button[aria-label="重新加载（受审计）"]').trigger('click')
    load_failed.value = false
    sessions.value = { records: [] }
    loading.value = false
    await nextTick()
    expect(wrapper.text()).toContain('暂无记录')
    const reload = wrapper.get('button[aria-label="刷新（受审计）"]')
    await reload.trigger('click')
    expect(reload.attributes('aria-busy')).toBe('true')
    expect(refresh).toHaveBeenCalledTimes(3)
    loading.value = false
    await nextTick()
    await wrapper.get('button[aria-label="收起"]').trigger('click')
    expect(wrapper.get('h2').text()).toBe('登录记录')
    expect(wrapper.text()).toContain('管理登录设备（受审计）')
  }
  finally {
    wrapper.unmount()
  }
})

it('offers reload after the first failure and only shows the empty state after a successful response', async () => {
  const { wrapper, sessions, loading, load_failed, refresh } = await mount_sessions(null, true, true, false)
  try {
    expect(wrapper.text()).not.toContain('？！暂无记录！？')
    await wrapper.get('button[aria-label="重新加载"]').trigger('click')
    expect(refresh).toHaveBeenCalledOnce()
    expect(wrapper.find('[role="status"][aria-label="正在加载登录记录"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="重新加载"]').exists()).toBe(false)

    sessions.value = { records: [] }
    loading.value = false
    load_failed.value = false
    await nextTick()
    expect(wrapper.text()).toContain('？！暂无记录！？')
    expect(wrapper.find('button[aria-label="重新加载"]').exists()).toBe(false)
  }
  finally {
    wrapper.unmount()
  }
})

it('keeps readable sessions on a background failure and hides them after access is lost', async () => {
  const { wrapper, active } = await mount_sessions({ records: [{
    id: 1, is_logged_out: false, is_expired: false, is_online: true,
    login_at: '2026-01-01T00:00:00.000Z', last_seen_at: '2026-01-01T01:00:00.000Z',
    ip: '192.0.2.1', device: '未知设备', is_current: false,
  }] }, true)
  try {
    expect(wrapper.text()).toContain('192.0.2.1')
    expect(wrapper.text()).not.toContain('强制退出')
    expect(wrapper.find('button[aria-label="重新加载"]').exists()).toBe(false)

    active.value = false
    await nextTick()
    expect(wrapper.text()).not.toContain('192.0.2.1')
  }
  finally {
    wrapper.unmount()
  }
})
