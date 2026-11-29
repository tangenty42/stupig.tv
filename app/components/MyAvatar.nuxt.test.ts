import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { expect, it, onTestFinished, vi } from 'vitest'
import MyAvatar from './MyAvatar.vue'

mockNuxtImport('useStaticUrl', () => () => (path: string) => path)

it.each([false, true])('shows the spinner until the image loads (lazy: %s)', async (lazy) => {
  const complete = vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(false)
  const natural_width = vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(0)
  onTestFinished(() => {
    complete.mockRestore()
    natural_width.mockRestore()
  })
  const avatar = await mountSuspended(MyAvatar, { props: { user: { id: 1, username: 'Kai', avatar_file: '1.jpg' }, lazy } })
  onTestFinished(() => avatar.unmount())
  const image = avatar.get('img')
  const spinner = '[role="status"][aria-label="正在加载头像"]'
  expect(image.attributes('loading')).toBe(lazy ? 'lazy' : 'eager')
  expect(image.classes()).toContain('opacity-0')
  expect(avatar.get(spinner).find('.motion-safe\\:animate-spin').exists()).toBe(true)

  complete.mockReturnValue(true)
  natural_width.mockReturnValue(128)
  await image.trigger('load')
  expect(avatar.find(spinner).exists()).toBe(false)
  expect(image.classes()).not.toContain('opacity-0')
  expect(image.classes()).toContain('avatar-image-fade')
})

it('does not leave a spinner on a cached avatar or an account without one', async () => {
  const complete = vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true)
  const natural_width = vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(128)
  onTestFinished(() => {
    complete.mockRestore()
    natural_width.mockRestore()
  })
  const user = { id: 1, username: 'Kai', avatar_file: '1.jpg' }
  const avatar = await mountSuspended(MyAvatar, { props: { user } })
  onTestFinished(() => avatar.unmount())
  expect(avatar.get('img').classes()).not.toContain('opacity-0')
  expect(avatar.get('img').classes()).not.toContain('avatar-image-fade')
  expect(avatar.find('[role="status"]').exists()).toBe(false)

  await avatar.setProps({ user: { ... user, avatar_file: null } })
  expect(avatar.text()).toBe('K')
  expect(avatar.find('[role="status"]').exists()).toBe(false)
})

it('keeps initials after the current avatar fails and retries only when its URL changes', async () => {
  const complete = vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(false)
  onTestFinished(() => complete.mockRestore())
  const user = { id: 1, username: 'Kai', avatar_file: '1.jpg', avatar_version: 'old' }
  const avatar = await mountSuspended(MyAvatar, { props: { user, lazy: true } })
  onTestFinished(() => avatar.unmount())
  const frame = avatar.get('.avatar-wrapper').element
  const old_image = avatar.get('img')
  await old_image.trigger('error')
  expect(avatar.get('.avatar-wrapper').element).toBe(frame)
  expect(avatar.find('img').exists()).toBe(false)
  expect(avatar.find('[role="status"]').exists()).toBe(false)
  expect(avatar.text()).toBe('K')

  await avatar.setProps({ user: { ... user, username: 'Ren' } })
  expect(avatar.find('img').exists()).toBe(false)
  expect(avatar.text()).toBe('R')

  await avatar.setProps({ user: { ... user, avatar_version: 'new' } })
  expect(avatar.get('.avatar-wrapper').element).toBe(frame)
  expect(avatar.get('img').attributes('src')).toBe('/avatar/1.jpg?version=new')
  expect(avatar.find('[role="status"]').exists()).toBe(true)
  await old_image.trigger('error')
  expect(avatar.get('img').attributes('src')).toBe('/avatar/1.jpg?version=new')
  expect(avatar.find('[role="status"]').exists()).toBe(true)
})
