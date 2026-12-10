import { mountSuspended } from '@nuxt/test-utils/runtime'
import { DOMWrapper, flushPromises } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { create_app_update_prompt } from '~/features/app-update/prompt'
import MyAppUpdate from './MyAppUpdate.vue'

type UpdateModel = ReturnType<typeof create_app_update_prompt>

// The component only reads the update model; the browser layer that provides
// it is replaced so every prompt state can be reached without the network.
let update: UpdateModel
vi.mock('~/features/app-update/browser', () => ({ use_app_update: () => update }))

const loaded_build = 'build-1'
const latest_build = 'build-2'

const wrappers: { unmount: () => void }[] = []
afterEach(() => {
  wrappers.splice(0).forEach(wrapper => wrapper.unmount())
  document.body.innerHTML = ''
})

function create_update(read: (current: string) => Promise<string>, refresh_page: () => Promise<string | undefined>) {
  return create_app_update_prompt(loaded_build, read, refresh_page)
}

async function mount_update() {
  const wrapper = await mountSuspended(MyAppUpdate, {
    attachTo: document.body,
    global: { stubs: { MyIcon: true, transition: false } },
  })
  wrappers.push(wrapper)
  return wrapper
}

it('keeps the update prompt hidden while the loaded build is the newest one', async () => {
  update = create_update(async () => loaded_build, async () => undefined)
  await update.check()
  const wrapper = await mount_update()
  const body = new DOMWrapper(document.body)

  expect(wrapper.find('button[aria-label="有新版本，查看更新提示"]').exists()).toBe(false)
  expect(body.find('[role="dialog"]').exists()).toBe(false)
})

it('offers the new build in a dialog and reopens it from the header button after dismissal', async () => {
  update = create_update(async () => latest_build, async () => undefined)
  await update.check()
  const wrapper = await mount_update()
  const body = new DOMWrapper(document.body)

  const dialog = body.get('[role="dialog"]')
  expect(dialog.attributes('aria-label')).toBe('有新版本')
  expect(dialog.text()).toContain('新版本刚刚上线！！！')
  expect(wrapper.find('button[aria-label="有新版本，查看更新提示"]').exists()).toBe(false)

  await body.get('[role="dialog"] button[aria-label="关闭"]').trigger('click')
  await expect.poll(() => body.find('[role="dialog"]').exists()).toBe(false)
  await expect.poll(() => wrapper.find('button[aria-label="有新版本，查看更新提示"]').exists()).toBe(true)

  const trigger = wrapper.get('button[aria-label="有新版本，查看更新提示"]')
  expect(trigger.attributes('title')).toBe('有新版本')
  await trigger.trigger('click')
  await expect.poll(() => body.find('[role="dialog"]').exists()).toBe(true)
  expect(body.get('[role="dialog"]').text()).toContain('新版本刚刚上线！！！')
})

it('shows the preparing state and blocks the refresh button while the reload is prepared', async () => {
  const reload = Promise.withResolvers<string | undefined>()
  update = create_update(async () => latest_build, () => reload.promise)
  await update.check()
  await mount_update()
  const body = new DOMWrapper(document.body)

  expect(body.get('[role="dialog"] button[aria-label="Good，刷新页面"]').attributes('disabled')).toBeUndefined()
  await body.get('[role="dialog"] button[aria-label="Good，刷新页面"]').trigger('click')
  await flushPromises()

  expect(body.get('[role="status"]').text()).toBe('正在准备刷新……')
  expect(body.get('[role="dialog"] button[aria-label="Good，刷新页面"]').attributes('disabled')).toBeDefined()
  expect(body.find('[role="dialog"] button[aria-label="关闭"]').exists()).toBe(false)
})

it('reports a failed reload and clears the preparing state', async () => {
  const reload = Promise.withResolvers<string | undefined>()
  update = create_update(async () => latest_build, () => reload.promise)
  await update.check()
  await mount_update()
  const body = new DOMWrapper(document.body)

  await body.get('[role="dialog"] button[aria-label="Good，刷新页面"]').trigger('click')
  await flushPromises()
  expect(body.find('[role="status"]').exists()).toBe(true)

  reload.resolve('草稿保存超时。请确认保存后重试刷新')
  await flushPromises()

  expect(body.get('[role="alert"]').text()).toBe('草稿保存超时。请确认保存后重试刷新')
  expect(body.find('[role="status"]').exists()).toBe(false)
  expect(body.get('[role="dialog"] button[aria-label="Good，刷新页面"]').attributes('disabled')).toBeUndefined()
})

it('never reloads the page after a failed version probe', async () => {
  const read = vi.fn().mockResolvedValueOnce(latest_build).mockRejectedValueOnce(new Error('offline'))
  const refresh_page = vi.fn(async () => undefined)
  update = create_update(read, refresh_page)
  await update.check()
  await mount_update()
  const body = new DOMWrapper(document.body)

  await body.get('[role="dialog"] button[aria-label="Good，刷新页面"]').trigger('click')
  await flushPromises()

  expect(body.get('[role="alert"]').text()).toBe('暂时无法确认新版本可用，请稍后重试')
  expect(refresh_page).not.toHaveBeenCalled()
  expect(body.find('[role="status"]').exists()).toBe(false)
})
