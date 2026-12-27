import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { afterEach, expect, it, vi } from 'vitest'
import { h } from 'vue'
import LinkCard from './LinkCard.vue'
import PrivateContent from './PrivateContent.vue'

const info = vi.hoisted(() => vi.fn())
mockNuxtImport('useMyToast', () => () => ({ info }))
mockNuxtImport('useStaticUrl', () => () => (path: string) => path)

const stubs = { MyIcon: { props: ['name'], template: '<span :data-icon="name" />' } }
const wrappers: { unmount: () => void }[] = []
afterEach(() => {
  wrappers.splice(0).forEach(wrapper => wrapper.unmount())
  info.mockClear()
})

it('keeps the legacy hit area and separates both anchor targets in a nested link label', async () => {
  const wrapper = await mountSuspended(LinkCard, {
    props: { sourceKind: 'link', resource: { status: 'ready', url: '/outer', privacy: 'private' }, nested: true },
    attrs: { 'data-line': 3 },
    slots: { default: () => h(LinkCard, { sourceKind: 'link', resource: { status: 'ready', url: '/inner' } }, () => '内层') },
    global: { stubs },
  })
  wrappers.push(wrapper)
  expect(wrapper.attributes('data-line')).toBe('3')
  expect(wrapper.attributes('data-card-brand-theme')).toBe('private')
  expect(wrapper.get('.link-group-action > a').attributes()).toMatchObject({ 'href': '/outer', 'target': '_blank', 'aria-label': '打开外层链接' })
  expect(wrapper.get('.link-card-label > a').attributes('href')).toBe('/inner')
  expect(wrapper.get('.link-card-label > a').attributes('data-card-brand-theme')).toBeUndefined()
  expect(wrapper.find('a a').exists()).toBe(false)
})

it('uses a noninteractive brand inside the story reference link', async () => {
  const wrapper = await mountSuspended(LinkCard, {
    props: {
      sourceKind: 'story',
      resource: {
        status: 'ready',
        url: '/story/42',
        story: { id: 42, title: '测试档案', labels: [], event_dates: [], event_precision: 'day', created_at: '', updated_at: '', desc: null },
      },
    },
    global: { stubs },
  })
  wrappers.push(wrapper)
  expect(wrapper.element.tagName).toBe('A')
  expect(wrapper.attributes('href')).toBe('/story/42')
  expect(wrapper.attributes('data-card-brand-theme')).toBe('primary')
  const header = wrapper.get('span.card-brand')
  expect(header.get('.card-brand-label').text()).toBe('蠢猪档案')
  expect(header.find('[data-icon="lucide:book-open"]').exists()).toBe(true)
  expect(header.get('.card-brand-out').attributes('data-icon')).toBe('lucide:external-link')
  expect(wrapper.find('a a').exists()).toBe(false)
})

it('preserves an invalid link label and keyboard action while an authorization denial removes the label', async () => {
  const label = vi.fn(() => h('strong', '标签'))
  const wrapper = await mountSuspended(LinkCard, {
    props: { sourceKind: 'link', resource: { status: 'invalid' } },
    slots: { default: label },
    global: { stubs },
  })
  wrappers.push(wrapper)
  const invalid = wrapper.get('a[data-invalid-link]')
  expect(invalid.attributes('href')).toBeUndefined()
  expect(invalid.attributes('tabindex')).toBe('0')
  expect(invalid.get('strong').text()).toBe('标签')
  await invalid.trigger('keydown', { key: 'Enter' })
  await invalid.trigger('auxclick', { button: 1 })
  expect(info.mock.calls).toEqual([['链接无效~'], ['链接无效~']])

  label.mockClear()
  await wrapper.setProps({ resource: { status: 'denied' } })
  expect(wrapper.get('.content-placeholder-denied').text()).toBe('你无权查看此处的机密附件')
  expect(wrapper.find('a, strong').exists()).toBe(false)
  expect(label).not.toHaveBeenCalled()
})

it('keeps folder card metadata and supports keyboard activation', async () => {
  const wrapper = await mountSuspended(LinkCard, {
    props: { sourceKind: 'folder', resource: { status: 'ready', url: '', title: '资料', folder: 'work/资料', itemCount: 2, privacy: 'private' }, folderOpenable: true },
    global: { stubs },
  })
  wrappers.push(wrapper)
  expect(wrapper.element.tagName).toBe('SPAN')
  expect(wrapper.attributes()).toMatchObject({ 'role': 'button', 'tabindex': '0', 'data-folder-card': 'work/资料', 'aria-label': '在附件中展开：资料', 'data-card-brand-theme': 'private' })
  expect(wrapper.get('.attachment-privacy-brand').text()).toBe('机密文件夹')
  expect(wrapper.get('.file-card-name').text()).toBe('资料')
  expect(wrapper.get('.file-card-size').text()).toBe('2 项')
  await wrapper.trigger('keydown', { key: ' ' })
  expect(wrapper.emitted('folder-open')).toEqual([['work/资料']])
})

it('keeps the file body and rich caption as independent targets and withholds captions for denied files', async () => {
  const caption = vi.fn(() => h('a', { href: '/caption' }, '说明链接'))
  const wrapper = await mountSuspended(LinkCard, {
    props: { sourceKind: 'file', captioned: true, resource: { status: 'ready', url: '/download', title: '说明.txt', bytes: 8 } },
    slots: { default: caption },
    global: { stubs },
  })
  wrappers.push(wrapper)
  const body = wrapper.get('.file-card-body')
  expect(body.attributes('href')).toBe('/download')
  expect(body.get('.file-card-name').text()).toBe('说明.txt')
  expect(wrapper.get('.carousel-caption > a').attributes('href')).toBe('/caption')
  expect(wrapper.find('a a').exists()).toBe(false)
  await body.trigger('click')
  expect(wrapper.emitted('activate')).toHaveLength(1)

  await wrapper.setProps({ resource: { status: 'invalid' } })
  expect(wrapper.get('.content-placeholder-failed.content-placeholder-inline.content-placeholder-attachment').text()).toBe('渲染失败：附件不存在')
  expect(wrapper.get('.carousel-caption > a').attributes('href')).toBe('/caption')
  expect(wrapper.get('.carousel-caption').text()).toBe('说明链接')

  caption.mockClear()
  await wrapper.setProps({ resource: { status: 'denied' } })
  expect(wrapper.find('.content-placeholder-denied.content-placeholder-attachment').exists()).toBe(true)
  expect(wrapper.find('.carousel-caption').exists()).toBe(false)
  expect(caption).not.toHaveBeenCalled()
})

it('keeps the legacy block redaction DOM without rendering anything from its content slot', async () => {
  const slot = vi.fn(() => h('a', { href: '/private' }, '内部'))
  const wrapper = await mountSuspended(PrivateContent, { props: { block: true, denied: true }, slots: { default: slot }, global: { stubs } })
  wrappers.push(wrapper)
  expect(wrapper.element.tagName).toBe('DIV')
  expect(wrapper.classes()).toEqual(['content-placeholder', 'content-placeholder-denied', 'content-placeholder-block', 'content-placeholder-private'])
  expect(wrapper.attributes('aria-label')).toBe('你无权查看此处的机密内容')
  expect(wrapper.find('a').exists()).toBe(false)
  expect(slot).not.toHaveBeenCalled()
})
