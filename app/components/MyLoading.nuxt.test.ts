import { mountSuspended } from '@nuxt/test-utils/runtime'
import { expect, it, vi } from 'vitest'
import MyLoading from './MyLoading.vue'

it('fades a named indicator in and out and only shows the description on request', async () => {
  const wrapper = await mountSuspended(MyLoading, {
    props: { label: '正在加载附件', active: false },
    global: { stubs: { transition: false, MyIcon: true } },
  })
  try {
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
    await wrapper.setProps({ active: true })
    const indicator = wrapper.get('[role="status"]')
    expect(indicator.classes()).toContain('loading-enter-active')
    expect(indicator.attributes('aria-label')).toBe('正在加载附件')
    expect(indicator.text()).toBe('')
    await wrapper.setProps({ showLabel: true })
    expect(indicator.text()).toBe('正在加载附件')
    await wrapper.setProps({ active: false })
    expect(indicator.classes()).toContain('loading-leave-active')
    await vi.waitFor(() => expect(wrapper.find('[role="status"]').exists()).toBe(false))
  }
  finally {
    wrapper.unmount()
  }
})
