import { mountSuspended } from '@nuxt/test-utils/runtime'
import { expect, it, vi } from 'vitest'
import MyLoadingRegion from './MyLoadingRegion.vue'

it('fades results in as the spinner leaves within the same measured region', async () => {
  const wrapper = await mountSuspended(MyLoadingRegion, {
    props: { active: true, label: '正在加载协议' },
    slots: { default: '<p>协议列表</p>' },
    global: { stubs: { transition: false, MyIcon: true } },
  })
  try {
    const region = wrapper.get('.my-height-transition-inner')
    expect(region.find('p').exists()).toBe(false)
    await wrapper.setProps({ active: false })
    expect(region.get('.loading-placeholder').classes()).toContain('loading-leave-active')
    expect(region.get('.loading-content-enter-active').text()).toBe('协议列表')
  }
  finally {
    wrapper.unmount()
  }
})

it('fades the previous results out as loading resumes and disables them immediately', async () => {
  const wrapper = await mountSuspended(MyLoadingRegion, {
    props: { active: false, label: '正在加载协议' },
    slots: { default: '<button>查看协议</button>' },
    global: { stubs: { transition: false, MyIcon: true } },
  })
  try {
    const region = wrapper.get('.my-height-transition-inner')
    await wrapper.setProps({ active: true })
    expect(region.get('.loading-placeholder').classes()).toContain('loading-enter-active')
    expect(region.get('.loading-content-leave-active[inert] button').text()).toBe('查看协议')
    await vi.waitFor(() => expect(region.find('button').exists()).toBe(false))
    await wrapper.setProps({ active: false })
    expect(region.get('.loading-content-enter-active').attributes('inert')).toBeUndefined()
  }
  finally {
    wrapper.unmount()
  }
})
