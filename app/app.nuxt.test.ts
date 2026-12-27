import type { ToastMessageOptions } from 'primevue/toast'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { afterEach, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { MyBadge } from '#components'
import App from './app.vue'

const toast = vi.hoisted(() => ({ add: vi.fn(), removeAllGroups: vi.fn() }))
mockNuxtImport('useAuth', () => () => ({ user: ref({ id: 7, is_admin: true, permissions: [] }) }))
vi.mock('primevue/usetoast', () => ({ useToast: () => toast }))
vi.mock('~/features/account/auth', () => ({
  useAccountIdentity: () => ({ user: ref(null), ready: Promise.resolve() }),
}))

const wrappers: { unmount: () => void }[] = []
afterEach(() => {
  wrappers.splice(0).forEach(wrapper => wrapper.unmount())
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

it('uses the server-provided time zone for the footer until the browser supplies its own', async () => {
  const host = defineComponent({
    setup() {
      const time = useDisplayTimeContext()
      const original = time.value
      time.value = { now_ms: Date.parse('2028-12-31T16:15:00Z'), timezone: 'UTC' }
      onUnmounted(() => {
        time.value = original
      })
      return () => h(App)
    },
  })
  const wrapper = await mountSuspended(host, { route: '/contact', global: { stubs: {
    NuxtPage: true, MyAccountAuthDialog: true, Toast: true, ConfirmPopup: true, MyIcon: true,
  } } })
  wrappers.push(wrapper)
  expect(wrapper.get('footer').text()).toContain('© 2028')
  useDisplayTimeContext().value.timezone = 'Asia/Shanghai'
  await nextTick()
  expect(wrapper.get('footer').text()).toContain('© 2029')
})

it.each([
  ['/legal/terms/2', ['协议与政策', '已发布标题', '第 2 版']],
  ['/legal/custom', ['协议与政策', '已发布标题']],
  ['/legal/privacy/latest', ['协议与政策', '已发布标题', '最新正文']],
  ['/legal/new/edit', ['协议与政策', '—', '编辑']],
  ['/story', ['蠢猪档案']],
  ['/story/42', ['蠢猪档案', '已发布标题']],
  ['/story/42/edit', ['蠢猪档案', '已发布标题', '编辑']],
])('uses the page breadcrumb for %s', async (route, labels) => {
  const wrapper = await mountSuspended(App, { route, global: { stubs: {
    NuxtPage: defineComponent({
      setup() {
        useBreadcrumbTitle(() => route === '/legal/new/edit' ? null : '已发布标题')
        return () => null
      },
    }), MyAccountAuthDialog: true, Toast: true, ConfirmPopup: true, MyIcon: true,
  } } })
  wrappers.push(wrapper)
  const breadcrumbs = wrapper.get('.breadcrumb-row')
  expect(breadcrumbs.text()).toBe(['首页', ... labels].join(''))
  if (route.startsWith('/story/')) {
    const links = breadcrumbs.findAll('a').map(link => link.attributes('href'))
    expect(links).toEqual(route === '/story/42/edit' ? ['/', '/story', '/story/42'] : ['/', '/story'])
  }
})

it('clears every toast group on Escape and ignores other keys', async () => {
  const wrapper = await mountSuspended(App, { route: '/contact', global: { stubs: {
    NuxtPage: true, MyAccountAuthDialog: true, Toast: true, ConfirmPopup: true, MyIcon: true,
  } } })
  wrappers.push(wrapper)
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
  expect(toast.removeAllGroups).not.toHaveBeenCalled()
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  expect(toast.removeAllGroups).toHaveBeenCalledOnce()
})

it('renders plain details and caller-supplied components through the toast service', async () => {
  const messages = ref<ToastMessageOptions[]>([])
  toast.add.mockImplementation((message: ToastMessageOptions) => messages.value.push(message))
  const badge = (name: string) => h(MyBadge, { outlined: true, type: 'info' }, () => name)
  const host = defineComponent({
    setup() {
      const { error, info, ok, warn } = useMyToast()
      onMounted(() => {
        error('请重试')
        ok(() => ['封禁：', badge('<小猪>'), '等，共 2 名用户'])
        warn(() => [
          h('div', [badge('小明'), '等 67 个用户：用户不存在']),
          h('div', [badge('小红'), '：不能封禁自己']),
        ])
        info(() => ['你', h('strong', '无权打开此机密附件'), '，但可查看其删减版~'])
      })
      return () => h(App)
    },
  })
  const wrapper = await mountSuspended(host, { route: '/contact', global: { stubs: {
    NuxtPage: true,
    MyAccountAuthDialog: true,
    ConfirmPopup: true,
    MyIcon: true,
    Toast: { setup: () => ({ messages }), template: `
      <div>
        <slot v-for="(message, index) in messages" :key="index" name="message" :message="message" />
      </div>
    ` },
  } } })
  wrappers.push(wrapper)
  await vi.waitFor(() => expect(wrapper.findAll('.p-toast-detail')).toHaveLength(4))
  expect(messages.value.map(({ summary, severity, life }) => [summary, severity, life])).toEqual([
    ['出错了', 'warn', 3000],
    ['搞定', 'success', 3000],
    ['出错了', 'warn', 3000],
    ['提示', 'info', 3000],
  ])
  const [plain, rich, grouped, emphasized] = wrapper.findAll('.p-toast-detail')
  expect(plain!.text()).toBe('请重试')
  expect(rich!.text()).toBe('封禁：<小猪>等，共 2 名用户')
  expect(rich!.get('.badge-info-outlined').text()).toBe('<小猪>')
  expect(grouped!.findAll('.badge-info-outlined').map(badge => badge.text())).toEqual(['小明', '小红'])
  expect(grouped!.element.children).toHaveLength(2)
  expect(Array.from(grouped!.element.children, row => row.textContent?.trim())).toEqual([
    '小明等 67 个用户：用户不存在',
    '小红：不能封禁自己',
  ])
  expect(emphasized!.text()).toBe('你无权打开此机密附件，但可查看其删减版~')
  expect(emphasized!.get('strong').text()).toBe('无权打开此机密附件')
})

it('hides the logo link at full collapse and restores it at the top', async () => {
  vi.stubGlobal('scrollY', 0)
  const wrapper = await mountSuspended(App, { route: '/contact', global: { stubs: {
    NuxtPage: true, MyAccountAuthDialog: true, Toast: true, ConfirmPopup: true, MyIcon: true,
  } } })
  wrappers.push(wrapper)
  const logo = wrapper.get('a[aria-label="Stupig Logo"]')
  for (const scroll_y of [0, 40, 80, 0]) {
    vi.stubGlobal('scrollY', scroll_y)
    window.dispatchEvent(new Event('scroll'))
    await nextTick()
    expect(logo.classes().includes('invisible')).toBe(scroll_y >= 80)
  }
})
