import { mountSuspended } from '@nuxt/test-utils/runtime'
import { find_draft_attachment_delete_references } from '@shared/content/references/delete-impact'
import { afterEach, expect, it } from 'vitest'
import DeleteImpact from './DeleteImpact.vue'

const wrappers: { unmount: () => void }[] = []
afterEach(() => wrappers.splice(0).forEach(wrapper => wrapper.unmount()))

async function open() {
  const wrapper = await mountSuspended(DeleteImpact, {
    props: { visible: true, impact: null },
    global: { stubs: { MyDialog: { props: ['visible', 'header'], template: '<div v-if="visible" :data-header="header"><slot /><slot name="footer" /></div>' }, MyIcon: { props: ['name'], template: '<span :data-icon="name" />' } } },
  })
  wrappers.push(wrapper)
  return wrapper
}

it('shows both reference sources and confirms when impact is available', async () => {
  const wrapper = await open()
  expect(wrapper.text()).toContain('尚未删除，请核对受影响的引用：')
  await wrapper.setProps({ impact: { targets: [{ path: 'docs/a', kind: 'file' }], sources: [{ story_id: 1, title: '档案甲', references: [{ target: 'docs/a', line: 4, context: 'directory', effect: 'missing' }] }], cloud_draft_references: true }, draft: [{ target: 'docs', line: 7, context: 'directory', effect: 'contents' }] })
  expect(wrapper.get('[data-header]').attributes('data-header')).toBe('空城计？')
  // Attachment deletes check one story only, so its title is omitted.
  expect(wrapper.get('section[aria-label="正文引用"]').text()).toContain('第 4 行')
  expect(wrapper.text()).not.toContain('档案甲')
  expect(wrapper.text()).not.toContain('docs/a')
  const draft = wrapper.get('section[aria-label="草稿引用"]')
  expect(draft.text()).toContain('有引用')
  expect(draft.text()).toContain('当前未保存的修改')
  expect(draft.text()).toContain('第 7 行')
  expect(wrapper.findAll('section')).toHaveLength(2)
  const buttons = wrapper.findAll('button')
  expect(buttons.map(button => button.attributes('aria-label'))).toEqual(['仍然删除', '取消'])
  const [remove, cancel] = buttons
  expect(remove!.classes()).toEqual(expect.arrayContaining(['p-button-text', 'p-button-danger']))
  expect(remove!.find('[data-icon]').exists()).toBe(false)
  expect(cancel!.classes()).not.toContain('p-button-text')
  expect(cancel!.attributes('autofocus')).toBeDefined()
  expect(cancel!.find('[data-icon="lucide:check"]').exists()).toBe(true)
  await cancel!.trigger('click')
  expect(wrapper.emitted('update:visible')).toEqual([[false]])
  expect(wrapper.emitted('confirm')).toBeUndefined()
  await remove!.trigger('click')
  expect(wrapper.emitted('confirm')).toHaveLength(1)
})

it('lists each referencing story with its lines when deleting a story', async () => {
  const wrapper = await open()
  await wrapper.setProps({ impact: { targets: [{ path: '甲', kind: 'story' }], sources: [
    { story_id: 2, title: '档案乙', references: [{ target: '甲', line: 30, context: 'link', effect: 'missing' }, { target: '甲', line: 12, context: 'link', effect: 'missing' }] },
    { story_id: 3, title: '档案丙', references: [{ target: '甲', line: 5, context: 'link', effect: 'missing' }, { target: '甲', line: 5, context: 'link', effect: 'missing' }] },
  ] } })
  const items = wrapper.findAll('li')
  expect(items.map(item => item.get('a').text())).toEqual(['档案乙', '档案丙'])
  expect(items[0]!.get('span.text-xs').text()).toBe('第 12 行等')
  expect(items[1]!.get('span.text-xs').text()).toBe('第 5 行')
  const link = items[0]!.get('a.link')
  expect(link.attributes('href')).toBe('/story/2')
  expect(link.attributes('target')).toBe('_blank')
  expect(link.findAll('[data-icon]').map(icon => icon.attributes('data-icon'))).toEqual(['lucide:book-open'])
})

it('requires impact before enabling deletion', async () => {
  const wrapper = await open()
  expect(wrapper.find('[role="status"]').exists()).toBe(false)
  expect(wrapper.get('button[aria-label="仍然删除"]').attributes('disabled')).toBeDefined()
  await wrapper.get('button[aria-label="仍然删除"]').trigger('click')
  expect(wrapper.emitted('confirm')).toBeUndefined()
})

it('shows an inline warning for an empty result and lists any local draft reference', async () => {
  const wrapper = await open()
  const impact = { targets: [], sources: [] }
  await wrapper.setProps({ impact })
  expect(wrapper.find('section').exists()).toBe(false)
  expect(wrapper.get('p.text-sm').text()).toBe('未发现相关引用，但也请三思而后行！')
  expect(wrapper.find('[data-icon="lucide:circle-check"]').exists()).toBe(false)
  await wrapper.setProps({ draft: [{ target: 'a', line: 1, context: 'directory', effect: 'missing' }] })
  expect(wrapper.get('p.text-sm').text()).toBe('尚未删除，请核对受影响的引用：')
  expect(wrapper.get('section[aria-label="草稿引用"]').text()).toContain('第 1 行')
  expect(wrapper.find('section[aria-label="正文引用"]').exists()).toBe(false)
})

it('labels a finished check as a snapshot taken when the dialog opened', async () => {
  const wrapper = await open()
  const notice = () => wrapper.find('[data-icon="lucide:clock-3"] + span')
  expect(notice().exists()).toBe(false)
  await wrapper.setProps({ impact: { targets: [], sources: [] } })
  expect(notice().text()).toContain('打开此框时')
})

it('distinguishes indexed and unsaved covers from body lines, keeping the actual YAML line', async () => {
  const wrapper = await open()
  const targets = [{ path: 'photo.png', kind: 'file' as const }]
  const source = '---\ntitle: 档案\ncover: att-id://7\n---\n<image-card src="att-id://7" />'
  const draft = find_draft_attachment_delete_references(source, targets, [{ id: 7, path: 'photo.png', kind: 'file' }], 'story')
  expect(draft[0]).toMatchObject({ line: 3, context: 'cover' })
  await wrapper.setProps({ impact: { targets, sources: [{ story_id: 2, title: '档案', references: draft.slice(0, 1) }] }, draft })
  const body = wrapper.get('section[aria-label="正文引用"]').text()
  expect(body).toContain('封面')
  expect(body).not.toContain('第 3 行')
  expect(wrapper.get('section[aria-label="草稿引用"]').text()).toContain('第 5 行、封面')
})
