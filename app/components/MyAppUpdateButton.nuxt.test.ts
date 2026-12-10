import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { create_app_update_prompt } from '~/features/app-update/prompt'
import MyAppUpdateButton from './MyAppUpdateButton.vue'

type UpdateModel = ReturnType<typeof create_app_update_prompt>

// The component only reads the update model; the browser layer that provides
// it is replaced so every prompt state can be reached without the network.
let update: UpdateModel | null
vi.mock('~/features/app-update/browser', () => ({ use_app_update: () => update }))

const loaded_build = 'build-1'
const latest_build = 'build-2'

const wrappers: { unmount: () => void }[] = []
afterEach(() => {
  wrappers.splice(0).forEach(wrapper => wrapper.unmount())
  document.body.innerHTML = ''
})

async function mount_button() {
  const wrapper = await mountSuspended(MyAppUpdateButton)
  wrappers.push(wrapper)
  return wrapper
}

it('keeps the version button hidden while the loaded build is the newest one', async () => {
  update = create_app_update_prompt(loaded_build, async () => loaded_build, async () => undefined)
  await update.check()
  const wrapper = await mount_button()

  expect(wrapper.find('button').exists()).toBe(false)
})

it('offers the version button and reports the refresh request once a newer build is detected', async () => {
  update = create_app_update_prompt(loaded_build, async () => latest_build, async () => undefined)
  const wrapper = await mount_button()
  expect(wrapper.find('button').exists()).toBe(false)

  await update.check()
  await nextTick()

  const button = wrapper.get('button')
  expect(button.text()).toBe('更新版本')
  expect(button.attributes('aria-label')).toBe('更新版本')
  await button.trigger('click')
  expect(wrapper.emitted('refresh')).toHaveLength(1)
})

it('keeps the version button busy while the page reload is prepared', async () => {
  const reload = Promise.withResolvers<string | undefined>()
  update = create_app_update_prompt(loaded_build, async () => latest_build, () => reload.promise)
  await update.check()
  const wrapper = await mount_button()
  expect(wrapper.get('button').attributes('disabled')).toBeUndefined()

  await wrapper.get('button').trigger('click')
  expect(wrapper.emitted('refresh')).toHaveLength(1)

  // The page starts the refresh the button asked for.
  void update.refresh()
  await flushPromises()
  expect(wrapper.get('button').attributes('disabled')).toBeDefined()
  expect(wrapper.get('button').text()).toBe('更新版本')

  reload.resolve('草稿保存失败，请确认保存后重试刷新~')
  await flushPromises()
  expect(wrapper.get('button').attributes('disabled')).toBeUndefined()
})

it('renders nothing when the update model is missing', async () => {
  update = null
  const wrapper = await mount_button()

  expect(wrapper.find('button').exists()).toBe(false)
  expect(wrapper.text()).toBe('')
})
