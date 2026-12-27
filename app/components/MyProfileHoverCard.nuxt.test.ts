import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { expect, it, onTestFinished, vi } from 'vitest'
import { nextTick } from 'vue'
import MyProfileHoverCard from './MyProfileHoverCard.vue'

const confirm = vi.hoisted(() => vi.fn())
mockNuxtImport('useMyConfirm', () => () => ({ confirm_require: confirm }))

async function mount_menu() {
  const wrapper = await mountSuspended(MyProfileHoverCard, {
    attachTo: document.body,
    props: { profile: { id: 7, username: '小猪', is_admin: true, phone: '', avatar_file: null, avatar_version: null, is_verified: false } },
    global: { stubs: { MyUserIdentity: true, MyIcon: true } },
  })
  onTestFinished(() => wrapper.unmount())
  return { wrapper, trigger: wrapper.get<HTMLElement>('[role="button"]') }
}

it('supports keyboard disclosure, tabbing to the links and returning focus on Escape', async () => {
  const { wrapper, trigger } = await mount_menu()
  trigger.element.focus()
  await trigger.trigger('keydown', { key: 'Enter' })
  expect(trigger.attributes('aria-expanded')).toBe('true')
  const profile = wrapper.get<HTMLAnchorElement>('a[href="/u/7"]')
  profile.element.focus()
  expect(trigger.attributes('aria-expanded')).toBe('true')
  await profile.trigger('keydown', { key: 'Escape' })
  expect(trigger.attributes('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(trigger.element)
  await trigger.trigger('keydown', { key: ' ' })
  expect(trigger.attributes('aria-expanded')).toBe('true')
  const outside = document.createElement('button')
  document.body.append(outside)
  onTestFinished(() => outside.remove())
  outside.focus()
  await nextTick()
  expect(trigger.attributes('aria-expanded')).toBe('false')
})

it('keeps the first click open after mouseenter and preserves the logout prompt anchor', async () => {
  const { wrapper, trigger } = await mount_menu()
  await wrapper.trigger('mouseenter')
  expect(trigger.attributes('aria-expanded')).toBe('true')
  await trigger.trigger('click')
  expect(trigger.attributes('aria-expanded')).toBe('true')
  await trigger.trigger('click')
  expect(trigger.attributes('aria-expanded')).toBe('false')
  await trigger.trigger('click')
  await wrapper.get('[aria-label="退出登录"]').trigger('click')
  const options = confirm.mock.lastCall![3]
  await trigger.trigger('keydown', { key: 'Escape' })
  expect(trigger.attributes('aria-expanded')).toBe('true')
  options.reject()
  await trigger.trigger('keydown', { key: 'Escape' })
  expect(trigger.attributes('aria-expanded')).toBe('false')
  expect(wrapper.emitted('logout')).toBeUndefined()
})
