import type { RestoreIntent } from '~/features/content/kinds/legal/draft'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { DraftUpgradeError } from '@shared/content-draft'
import { settings } from '@shared/settings'
import { DOMWrapper, flushPromises } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import Catalog from '~/components/MyPolicy/Catalog.vue'
import Reader from '~/components/MyPolicy/Reader.vue'
import Versions from '~/components/MyPolicy/Versions.vue'
import PolicyEditor from '../MyContent/Legal/Editor.client.vue'
import PoliciesView from './PoliciesView.vue'

vi.mock('~/features/content/attachments/panel', () => ({
  useAttachmentPanel: ({ kind, scope }: { kind: string, scope: number }) => ({ kind, scope, catalog: { data: ref(null) } }),
}))

const api = vi.hoisted(() => ({
  list: { query: vi.fn() },
  getVersion: { query: vi.fn() },
  cancelSchedule: { mutate: vi.fn() },
  versions: { query: vi.fn() },
  overview: { query: vi.fn() },
  item: { query: vi.fn().mockResolvedValue({ kind: 'notice', title: '告知', entry_id: '1', channel: 'content_draft:legal/v1.opaque' }) },
  preview: { mutate: vi.fn().mockResolvedValue({ metadata: { title: '新版' }, publication_hash: 'hash' }) },
  stats: { query: vi.fn(({ version }) => Promise.resolve({ confirmed: version === 1 ? 9 : 3, total: 10, declined: 0, withdrawn: 0, at: '2026-12-01T00:00:00Z' })) },
  publish: { mutate: vi.fn() },
  saveDraft: { mutate: vi.fn() },
  discardDraft: { mutate: vi.fn() },
  authoredSource: { query: vi.fn() },
  editLease: { mutate: vi.fn().mockResolvedValue({ owned: true, epoch: 1 }) },
}))
const sync = vi.hoisted(() => ({ subscribe: vi.fn((_resource: string, _listener: () => Promise<void>) => vi.fn()) }))
mockNuxtImport('useDataSync', () => () => sync)
const viewer = ref({ id: 7, is_admin: true, permissions: [] })
const get_public = vi.hoisted(() => vi.fn().mockResolvedValue({
  key: 'privacy', kind: 'notice', title: '旧版告知', version: 2, current: 2, nodes: [{ text: '旧版展示正文' }],
}))
mockNuxtImport('useApi', () => () => ({ manage_policies: api, content: { reference_targets: vi.fn() }, policies: { getPublic: { query: get_public } } }))
mockNuxtImport('useAuth', () => () => ({ user: viewer }))
const toast_ok = vi.hoisted(() => vi.fn())
const toast_error = vi.hoisted(() => vi.fn())
mockNuxtImport('useMyToast', () => () => ({ error: toast_error, ok: toast_ok }))
const confirm_require = vi.hoisted(() => vi.fn<(_event: Event, _message: string, accept: () => Promise<void>) => void>())
mockNuxtImport('useMyConfirm', () => () => ({ confirm_require }))

const { saveThrottleMs, keepaliveIntervalMs } = settings.app.content.draft
const format_for_save = vi.fn()
const ctrlS = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true }))
const wrappers: { unmount: () => void }[] = []
afterEach(async () => {
  wrappers.splice(0).forEach(wrapper => wrapper.unmount())
  // Let the retiring editor finish its queued lease release before resetting mocks.
  await flushPromises()
  // A prevented retry leaves its one-shot response unused.
  api.saveDraft.mutate.mockReset()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

function overview(versions: unknown[], kind = 'notice', currentStats: object | null = { confirmed: 3, total: 10, at: '2026-12-01T00:00:00Z' }) {
  return { item: { kind, title: '告知', entry_id: '1', channel: 'content_draft:legal/v1.opaque' }, versions, currentStats }
}

async function open(surface: 'edit' | 'detail' | 'list', base_id: string | null = '2', editor_ready = true) {
  const rows = [
    ... base_id
      ? [
          { id: '2', version: 2, live: true, source: '新生效正文' },
          { id: '1', version: 1, live: true, source: '曾生效正文' },
        ]
      : [],
    { id: '3', version: null, revision: 3, source: '本地正文', base_id },
  ]
  api.versions.query.mockResolvedValue(rows)
  api.overview.query.mockResolvedValue(overview(rows))
  const wrapper = await mountSuspended(PoliciesView, {
    props: { surface, policy_key: 'privacy' },
    global: { stubs: {
      MyDialog: {
        props: { visible: Boolean, header: String, fullscreen: Boolean },
        template: `<div v-if="visible" role="dialog" :aria-label="header" :data-fullscreen="fullscreen">
          <slot name="header" /><button @click="$emit('update:visible', false); $emit('after-hide')">关闭弹窗</button><slot /><slot name="footer" />
        </div>`,
      },
      MyIcon: true,
      MyContentAttachmentPolicyBody: { props: ['view'], template: '<div>{{ view.nodes?.[0]?.text }}</div>' },
      MyHeightSection: { template: '<section><slot /></section>' },
      MyContentAttachmentWorkspace: true,
      MyContentStmlEditor: {
        name: 'MyContentStmlEditor',
        props: ['modelValue', 'readonly', 'extraIssue'],
        methods: { format_for_save },
        emits: ['references', 'update:modelValue'],
        mounted(this: { $emit: (event: string, data: unknown) => void, modelValue: string }) {
          if (editor_ready)
            this.$emit('references', { source: this.modelValue, text: this.modelValue, problem: null, targets: [] })
        },
        template: `<div><slot name="toolbar-start" /><input data-editor :data-message="extraIssue?.message" :data-from="extraIssue?.from" :value="modelValue" :readonly="readonly" @input="$emit('update:modelValue', $event.target.value)" /></div>`,
      },
      MyAccountPolicyScope: { template: '<dl><slot /></dl>' },
      MyAdminTimeField: { template: '<button type="button" @click="$emit(\'update:modelValue\', new Date(0))">过去时间</button>' },
    } },
  })
  wrappers.push(wrapper)
  await flushPromises()
  return wrapper
}

it('labels a restored draft with its source version number, not its row id', async () => {
  const rows = [
    { id: '2', version: 2, live: true, revision: 2, source: 'A' },
    { id: '42', version: 1, live: true, revision: 1, source: 'B' },
    { id: '3', version: null, revision: 3, source: 'B', base_id: '2', restored_id: '42' },
  ]
  api.versions.query.mockResolvedValueOnce(rows).mockResolvedValueOnce(rows)
  const wrapper = await open('edit')
  expect(wrapper.text()).toContain('恢复 第 1 版')
})

it('only offers recovery after the restored draft fails to obtain edit access', async () => {
  const intent = useState<RestoreIntent | null>('policy-restore-intent')
  intent.value = { actor: 7, key: 'privacy', id: '1', draft_id: '3', revision: 3, base_id: '2' }
  const pending = Promise.withResolvers<{ owned: boolean, epoch: number }>()
  api.editLease.mutate.mockReturnValueOnce(pending.promise)
  api.authoredSource.query.mockResolvedValueOnce('恢复正文')
  try {
    const wrapper = await open('edit')
    expect(wrapper.get<HTMLInputElement>('input[data-editor]').element.value).toBe('恢复正文')
    expect(wrapper.text()).not.toContain('复制未保存内容')
    pending.resolve({ owned: false, epoch: 1 })
    await flushPromises()
    const dialog = wrapper.get('[role="dialog"][aria-label="恢复区"]')
    expect(dialog.get('[role="alert"]').text()).toBe('你的编辑权飞走了，请完成你的最后一舞：')
    expect(dialog.find('textarea').exists()).toBe(false)
    expect(dialog.get('[aria-label="复制未保存内容"]').classes()).toEqual(expect.arrayContaining(['p-button-fluid', 'p-button-lg']))
    await dialog.get('button').trigger('click')
    expect(wrapper.text()).not.toContain('复制未保存内容')
    expect(wrapper.get<HTMLInputElement>('input[data-editor]').element.value).toBe('恢复正文')
    await wrapper.get('[aria-label="打开恢复区"]').trigger('click')
    expect(wrapper.get('[role="dialog"][aria-label="恢复区"]').text()).toContain('复制未保存内容')
  }
  finally {
    intent.value = null
  }
})

it('clears only the policy title when metadata breaks and restores it independently of the body', async () => {
  const modelValue = '---\ntitle: 协议\n---\n<p>正文</p>'
  const wrapper = await mountSuspended(PolicyEditor, {
    props: { entryId: '17', entryKey: 'privacy', kind: 'document', modelValue },
    global: { stubs: {
      MyContentEntryToolbar: true, MyDialog: true, MyDivider: true,
      MyContentStmlEditor: true, MyContentAttachmentWorkspace: true,
      MyHeightSection: { template: '<section><slot /></section>' },
    } },
  })
  wrappers.push(wrapper)
  const header = () => wrapper.get('.story-header-band h1').text()
  expect(header()).toContain('协议')
  await wrapper.setProps({ modelValue: modelValue.replace('协议', '') })
  expect(header()).toBe('—')
  await wrapper.setProps({ modelValue: modelValue.replace('协议', '新版').replace('<p>', '<bad>') })
  expect(header()).toContain('新版')
  await wrapper.setProps({ kind: 'notice' })
  expect(header()).toBe('—')
})

it('uses the same legal entry for the shared editor and attachment workspace', async () => {
  const wrapper = await mountSuspended(PolicyEditor, {
    props: { entryId: '17', entryKey: 'privacy', kind: 'notice', modelValue: '正文', readonly: true },
    global: { stubs: {
      MyContentEntryToolbar: true, MyContentEntryHeader: true, MyDialog: true, MyDivider: true,
      MyHeightSection: { template: '<section><slot /></section>' },
      MyContentStmlEditor: { props: ['modelValue', 'entryId', 'readonly'], template: '<textarea :readonly="readonly" :data-entry="entryId" :value="modelValue" />' },
      MyContentAttachmentWorkspace: { props: ['controller'], template: '<div :data-scope="controller.kind + controller.scope" />' },
    } },
  })
  wrappers.push(wrapper)
  const input = wrapper.get('textarea')
  expect(input.element.value).toBe('正文')
  expect(input.element.readOnly).toBe(true)
  expect(input.attributes('data-entry')).toBe('17')
  expect(wrapper.find('[data-scope="legal17"]').exists()).toBe(true)
})

it('loads the unfiltered directory and opens each item through its card', async () => {
  api.list.query.mockResolvedValueOnce({ items: [{ key: 'privacy', kind: 'notice', title: 'Privacy', version: 2, editing: true }], pagination: { page: 1, page_size: 20, total: 1 } })
  const wrapper = await open('list')
  expect(wrapper.findComponent(Catalog).exists()).toBe(true)
  expect(api.list.query).toHaveBeenCalledWith({ page: 1 })
  expect(wrapper.find('nav[aria-label="协议分页"]').exists()).toBe(false)
  expect(wrapper.find('form').exists()).toBe(false)
  expect(wrapper.get('a.story-card').attributes('href')).toBe('/legal/privacy')
  expect(wrapper.get('a.story-card').findAll('.badge').map(b => b.text())).toEqual(['告知 / privacy', '正文 第 2 版', '有草稿'])
})

it('recovers the directory on a policy event without a retry action', async () => {
  api.list.query.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ items: [], pagination: { page: 1, page_size: 20, total: 0 } })
  const wrapper = await open('list')
  expect(wrapper.get('[role="alert"]').text()).toContain('协议加载失败')
  expect(wrapper.text()).not.toContain('重试')
  expect(sync.subscribe).toHaveBeenCalledExactlyOnceWith('policies:all', expect.any(Function))
  await sync.subscribe.mock.calls[0]![1]()
  await flushPromises()
  expect(wrapper.text()).toContain('暂无协议事项')
  expect(wrapper.find('[role="alert"]').exists()).toBe(false)
})

it('refreshes the draft badge on a private directory notice and unsubscribes on permission loss', async () => {
  const channel = 'content_drafts:legal/v1.directory'
  const page = { pagination: { page: 1, page_size: 20, total: 1 }, channel }
  const item = { key: 'privacy', kind: 'notice', title: '告知', version: 2 }
  api.list.query.mockResolvedValueOnce({ ... page, items: [{ ... item, editing: false }] })
    .mockResolvedValueOnce({ ... page, items: [{ ... item, editing: true }] })
  const wrapper = await open('list')
  expect(wrapper.text()).not.toContain('有草稿')
  const index = sync.subscribe.mock.calls.findIndex(([resource]) => resource === channel)
  expect(index).toBeGreaterThanOrEqual(0)
  await sync.subscribe.mock.calls[index]![1]()
  await flushPromises()
  expect(wrapper.text()).toContain('有草稿')
  try {
    viewer.value = { ... viewer.value, is_admin: false }
    await flushPromises()
    expect(sync.subscribe.mock.results[index]!.value).toHaveBeenCalledOnce()
    expect(wrapper.text()).not.toContain('有草稿')
  }
  finally {
    wrapper.unmount()
    viewer.value = { ... viewer.value, is_admin: true }
  }
})

it('picks up a new draft from a private notice received while the version list is being refreshed', async () => {
  const wrapper = await open('detail')
  const pending = Promise.withResolvers<ReturnType<typeof overview>>()
  api.overview.query.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(overview([
    { id: '8', title: '外部新建的草稿', version: null, revision: 1, source: '外部正文', base_id: null },
  ]))
  const refresh = sync.subscribe.mock.calls.find(([resource]) => resource === 'content_draft:legal/v1.opaque')![1]
  const first = refresh()
  const next = refresh()
  pending.resolve(overview([]))
  await Promise.all([first, next])
  await flushPromises()
  expect(api.overview.query).toHaveBeenCalledTimes(3)
  expect(wrapper.get('a[href="/legal/privacy/edit"]').text()).toContain('外部新建的草稿')
})

it('follows remote edits on a private draft notification without overwriting unconfirmed typing', async () => {
  const wrapper = await open('edit')
  const index = sync.subscribe.mock.calls.findIndex(([resource]) => resource === 'content_draft:legal/v1.opaque')
  const refresh = sync.subscribe.mock.calls[index]![1]
  const remote = (revision: number, source: string) => [
    { id: '2', version: 2, live: true, source: '新生效正文' },
    { id: '3', version: null, revision, base_id: '2', source },
  ]
  api.versions.query.mockResolvedValueOnce(remote(4, '其他页面已保存'))
  await refresh()
  await flushPromises()
  const input = wrapper.get<HTMLInputElement>('input[data-editor]')
  expect(input.element.value).toBe('其他页面已保存')
  await input.setValue('本地尚未保存')
  api.versions.query.mockResolvedValueOnce(remote(5, '其他页面又改了'))
  await refresh()
  await flushPromises()
  expect(input.element.value).toBe('本地尚未保存')
  expect(wrapper.text()).toContain('其他页面又改了')
  expect(api.saveDraft.mutate).not.toHaveBeenCalled()
  wrapper.unmount()
  expect(sync.subscribe.mock.results[index]!.value).toHaveBeenCalledOnce()
})

it('refreshes again when a policy event arrives during the initial request', async () => {
  const pending = Promise.withResolvers<unknown>()
  api.list.query.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({
    items: [{ key: 'privacy', kind: 'notice', title: '最新协议', version: 2, editing: true }], pagination: { page: 1, page_size: 20, total: 1 },
  })
  const wrapper = await open('list')
  const refresh = sync.subscribe.mock.calls[0]![1]()
  pending.resolve({ items: [], pagination: { page: 1, page_size: 20, total: 0 } })
  await refresh
  await flushPromises()
  expect(api.list.query).toHaveBeenCalledTimes(2)
  expect(wrapper.get('.story-card-title').text()).toBe('最新协议')
  expect(wrapper.text()).toContain('有草稿')
})

it('shows a spinner while loading and never substitutes a draft title for the effective title', async () => {
  const pending = Promise.withResolvers<unknown>()
  api.list.query.mockReturnValueOnce(pending.promise)
  const wrapper = await open('list')
  const region = wrapper.get('.my-height-transition-inner')
  expect(region.find('.loading-placeholder').exists()).toBe(true)
  pending.resolve({ items: [{ key: 'privacy', kind: 'notice', title: 'Draft', version: null, editing: true }], pagination: { page: 1, page_size: 20, total: 21 } })
  await flushPromises()
  expect(region.get('.story-card-title').text()).toBe('—')
  expect(region.get('nav').attributes('aria-label')).toBe('协议分页')
  expect(region.findAll('.p-paginator-page').map(button => button.text())).toEqual(['1', '2'])
  expect(wrapper.find('.story-card-desc').exists()).toBe(false)
})

it('jumps to a numbered directory page and keeps the confirmed page on failure', async () => {
  const directory = (page: number) => ({
    items: [{ key: 'privacy', kind: 'notice', title: `条目 ${page}`, version: 1, editing: false }],
    pagination: { page, page_size: 20, total: 41 },
  })
  const pending = Promise.withResolvers<unknown>()
  api.list.query.mockResolvedValueOnce(directory(1)).mockReturnValueOnce(pending.promise)
  const wrapper = await open('list')
  const buttons = () => wrapper.findAll('.p-paginator-page')
  const current = () => wrapper.get('.p-paginator-page[aria-current="page"]').text()
  expect(buttons().map(button => button.text())).toEqual(['1', '2', '3'])
  await buttons()[2]!.trigger('click')
  await flushPromises()
  expect(api.list.query.mock.calls).toEqual([[{ page: 1 }], [{ page: 3 }]])
  expect(current()).toBe('1')
  pending.resolve(directory(3))
  await flushPromises()
  expect(current()).toBe('3')
  expect(wrapper.get('.p-paginator-current').text()).toContain('41 ~ 41 / 41')
  api.list.query.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(directory(3))
  await buttons()[1]!.trigger('click')
  await flushPromises()
  expect(current()).toBe('3')
  expect(wrapper.get('.story-card-title').text()).toBe('条目 3')
})

it('splits current and draft cards from the independent history waterfall', async () => {
  const wrapper = await open('detail')
  expect(wrapper.findComponent(Versions).exists()).toBe(true)
  expect(wrapper.find('h1').exists()).toBe(false)
  expect(wrapper.findAll('.story-card').map(card => card.findAll('.badge')[1]!.text())).toEqual(['正文 第 2 版', '草稿', '历史 第 1 版'])
  const active = wrapper.get('section[aria-label="正文和草稿"]')
  const history = wrapper.get('section[aria-label="历史版本"]')
  expect(active.get('h2').text()).toBe('正文和草稿')
  expect(history.get('h2').text()).toBe('历史版本')
  expect(active.findAll('a.story-card').map(link => link.attributes('href'))).toEqual(['/legal/privacy/2', '/legal/privacy/edit'])
  expect(history.findAll('a.story-card').map(link => link.attributes('href'))).toEqual(['/legal/privacy/1'])
  expect(active.findAll('.grid-cols-2')).toHaveLength(1)
  expect(history.findAll('.grid-cols-2')).toHaveLength(1)
  expect(wrapper.findAll('button').some(el => el.text().includes('发布'))).toBe(false)
  expect(wrapper.find('a.story-card button').exists()).toBe(false)
})

it('matches the editor description and badges to the draft card', async () => {
  const detail = await open('detail')
  const card = detail.get('a[href="/legal/privacy/edit"]')
  const editor = await open('edit')
  const header = editor.get('.story-header-band')
  expect(header.find('p').exists()).toBe(false)
  expect(card.find('.story-card-desc').exists()).toBe(false)
  expect(header.findAll('.badge').map(b => b.text())).toEqual(['告知 / privacy', '草稿'])
  expect(header.findAll('.badge').map(b => b.text())).toEqual(card.findAll('.badge').map(b => b.text()))
})

it('puts the management identity in badges on both placeholder cards', async () => {
  api.overview.query.mockResolvedValueOnce(overview([], 'notice', null))
  const wrapper = await open('detail')
  expect(wrapper.get('article').findAll('.badge').map(b => b.text())).toEqual(['告知 / privacy', '正文尚未生效'])
  expect(wrapper.get('a.story-card .story-card-title').text()).toBe('—')
  expect(wrapper.get('a.story-card').findAll('.badge').map(b => b.text())).toEqual(['告知 / privacy', '新建草稿'])
  expect(wrapper.get('section[aria-label="历史版本"] p').text()).toBe('暂无历史版本~')
})

it('links scheduled and cancelled versions for managers', async () => {
  api.overview.query.mockResolvedValueOnce(overview([
    { id: '3', version: 3, live: false, title: '新版告知', source: '排期正文', confirmation_epoch: 3,
      effective_at: new Date(Date.now() + 3600000).toISOString() },
    { id: '4', version: 4, live: false, cancelled: true, source: '已取消正文', effective_at: new Date(Date.now() + 3600000).toISOString() },
    { id: '2', version: 2, live: true, source: '生效正文' },
  ]))
  const wrapper = await open('detail')
  expect(wrapper.findAll('a.story-card').map(card => card.attributes('href')).sort()).toEqual([
    '/legal/privacy/2', '/legal/privacy/3', '/legal/privacy/4', '/legal/privacy/edit',
  ])
  expect(wrapper.get('section[aria-label="正文和草稿"] a.story-card').text()).toContain('正文 第 2 版')
  expect(wrapper.get('section[aria-label="历史版本"] a.story-card').text()).toContain('已取消 第 4 版')
  expect(wrapper.get('section[aria-label="历史版本"] .story-card-date').text()).toMatch(/^原定 .+后 生效$/u)
  const active = wrapper.get('section[aria-label="正文和草稿"]')
  expect(active.findAll('.story-card')).toHaveLength(3)
  const schedule = active.get('a.story-card[href="/legal/privacy/3"]')
  expect(schedule.get('.story-card-title').text()).toBe('新版告知')
  expect(schedule.get('.story-card-date').text()).toMatch(/后 生效$/u)
  expect(schedule.findAll('.badge').map(b => b.text())).toEqual(['告知 / privacy', '已排期 第 3 版'])
  expect(active.find('article button').exists()).toBe(false)
  expect(wrapper.text()).not.toContain('对比')
  expect(wrapper.find('pre').exists()).toBe(false)
})

it('confirms cancellation on the scheduled version and refreshes its status', async () => {
  const body = { id: '43', key: 'privacy', kind: 'notice', version: 3, title: '新版告知', effective_at: new Date(Date.now() + 3600000).toISOString() }
  api.getVersion.query.mockResolvedValueOnce({ ... body, state: 'scheduled' }).mockResolvedValueOnce({ ... body, state: 'cancelled' })
  const wrapper = await mountSuspended(Reader, {
    props: { entryKey: 'privacy', version: '3', full: true },
    route: '/legal/privacy/3',
    global: { stubs: { MyAccountPolicyScope: true, MyContentAttachmentPolicyBody: true, MyIcon: true } },
  })
  wrappers.push(wrapper)
  const toolbar = wrapper.get('[aria-label="协议操作"]')
  expect(toolbar.findAll('button').map(button => button.attributes('aria-label'))).toEqual(['恢复为新草稿', '取消排期'])
  const cancel = toolbar.get('button[aria-label="取消排期"]')
  expect(cancel.classes()).not.toContain('p-button-text')
  await cancel.trigger('click')
  expect(api.cancelSchedule.mutate).not.toHaveBeenCalled()
  await confirm_require.mock.calls[0]![2]()
  await flushPromises()
  expect(api.cancelSchedule.mutate).toHaveBeenCalledWith({ key: 'privacy', id: '43' })
  expect(wrapper.text()).toContain('已取消 第 3 版')
  expect(toolbar.text()).not.toContain('取消排期')
  expect(toolbar.find('button[aria-label="恢复为新草稿"]').exists()).toBe(true)
})

it.each([false, true])('restores a scheduled version into the draft (cancelled: %s)', async (cancelled) => {
  const intent = useState<RestoreIntent | null>('policy-restore-intent')
  intent.value = { actor: 7, key: 'privacy', id: '43', draft_id: null, revision: 0, base_id: '2' }
  const rows = [
    { id: '43', version: 3, live: false, cancelled, source: '排期版本' },
    { id: '2', version: 2, live: true, source: '当前正文' },
  ]
  api.versions.query.mockResolvedValueOnce(rows).mockResolvedValueOnce(rows)
  api.authoredSource.query.mockResolvedValueOnce('排期版本')
  api.saveDraft.mutate.mockResolvedValueOnce({ id: '44', revision: 4 })
  const wrapper = await open('edit')
  expect(api.authoredSource.query).toHaveBeenCalledWith({ key: 'privacy', id: '43' })
  expect(wrapper.get<HTMLInputElement>('input[data-editor]').element.value).toBe('排期版本')
  format_for_save.mockClear()
  ctrlS()
  await flushPromises()
  expect(format_for_save).toHaveBeenCalledOnce()
  expect(api.saveDraft.mutate.mock.calls[0]![0]).toMatchObject({ restored_from: '43', base_id: '2', source: '排期版本' })
  expect(api.cancelSchedule.mutate).not.toHaveBeenCalled()
})

it.each(['open', 'save', 'publish'])('stops retrying an outdated policy editor on %s and preserves its text', async (phase) => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
  try {
    const error = new DraftUpgradeError()
    if (phase === 'open')
      api.editLease.mutate.mockRejectedValueOnce(error)
    const wrapper = phase === 'publish' ? (await prepare_publication()).wrapper : await open('edit')
    const input = wrapper.get<HTMLInputElement>('input[data-editor]')
    const original = input.element.value
    if (phase === 'save') {
      api.saveDraft.mutate.mockRejectedValueOnce(error)
      await input.setValue('尚未确认的源码')
      ctrlS()
    }
    if (phase === 'publish') {
      api.publish.mutate.mockRejectedValueOnce(error)
      await wrapper.get('aside form').trigger('submit')
    }
    await flushPromises()
    expect(input.element.readOnly).toBe(true)
    expect(wrapper.get('[aria-label="草稿操作"]').text()).toContain(error.notice(phase === 'save'))
    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(3 * keepaliveIntervalMs)
    expect(api.editLease.mutate).toHaveBeenCalledOnce()
    expect(api.saveDraft.mutate).toHaveBeenCalledTimes(phase === 'save' ? 1 : 0)
    expect(api.publish.mutate).toHaveBeenCalledTimes(phase === 'publish' ? 1 : 0)
    expect(input.element.value).toBe(phase === 'save' ? '尚未确认的源码' : original)
    expect(toast_error).not.toHaveBeenCalled()
  }
  finally {
    vi.useRealTimers()
  }
})

it('shows only the status bar while another editor holds the lease', async () => {
  api.editLease.mutate.mockResolvedValueOnce({ owned: false, epoch: 1 })
  const wrapper = await open('edit')
  const status = wrapper.get('[aria-label="草稿操作"]')
  expect(status.get('[role="status"]').text()).toBeTruthy()
  expect(wrapper.findAll('[role="status"]')).toHaveLength(1)
  expect(status.find('button').exists()).toBe(false)
  expect(api.saveDraft.mutate).not.toHaveBeenCalled()
})

it('reads a release notification without competing with publication or cancelling the normal handoff', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    api.editLease.mutate.mockResolvedValueOnce({ owned: false, epoch: 1 }).mockResolvedValueOnce({ owned: true, epoch: 2 })
    const wrapper = await open('edit')
    const input = wrapper.get<HTMLInputElement>('input[data-editor]')
    const refresh = sync.subscribe.mock.calls.find(([resource]) => resource === 'content_draft:legal/v1.opaque')![1]
    api.versions.query.mockResolvedValue([{ id: '2', version: 2, live: true }, { id: '3', revision: 4, base_id: '2', source: '发布前保存' }])
    await refresh()
    await flushPromises()
    expect(input.element.value).toBe('发布前保存')
    expect(input.element.readOnly).toBe(true)
    expect(api.editLease.mutate).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1000)
    await flushPromises()
    expect(api.editLease.mutate).toHaveBeenCalledTimes(2)
    expect(input.element.readOnly).toBe(false)
  }
  finally {
    vi.useRealTimers()
  }
})

it('retries a close handoff once and reads the latest draft before enabling edits', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    api.editLease.mutate.mockResolvedValueOnce({ owned: false, epoch: 1 }).mockResolvedValueOnce({ owned: true, epoch: 2 })
    const wrapper = await open('edit')
    const input = wrapper.get<HTMLInputElement>('input[data-editor]')
    expect(input.element.readOnly).toBe(true)
    api.versions.query.mockResolvedValueOnce([{ id: '2', version: 2, live: true }, { id: '3', revision: 4, base_id: '2', source: '退出前保存' }])
    await vi.advanceTimersByTimeAsync(1000)
    await flushPromises()
    expect(input.element.value).toBe('退出前保存')
    expect(input.element.readOnly).toBe(false)
  }
  finally {
    vi.useRealTimers()
  }
})

it('releases an acquisition that finishes after the editor was unmounted', async () => {
  const pending = Promise.withResolvers<{ owned: boolean, epoch: number }>()
  api.editLease.mutate.mockReturnValueOnce(pending.promise)
  const wrapper = await open('edit')
  const request = api.editLease.mutate.mock.calls[0]![0]
  wrappers.pop()
  wrapper.unmount()
  pending.resolve({ owned: true, epoch: 1 })
  await flushPromises()
  expect(api.editLease.mutate).toHaveBeenLastCalledWith({ ... request, release: true })
})

it.each(['cancel', 'error'])('stops renewals during navigation and resumes after %s', async (outcome) => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const wrapper = await open('edit')
  const router = wrapper.vm.$router
  const stop = router.beforeResolve(async () => {
    expect(api.editLease.mutate.mock.calls.map(([request]) => request.release)).toEqual([false, true])
    await vi.advanceTimersByTimeAsync(keepaliveIntervalMs + 1000)
    window.dispatchEvent(new Event('online'))
    await flushPromises()
    expect(api.editLease.mutate).toHaveBeenCalledTimes(2)
    if (outcome === 'error')
      throw new Error('navigation failed')
    return false
  })
  try {
    const navigation = router.push('/contact')
    if (outcome === 'error')
      await expect(navigation).rejects.toThrow('navigation failed')
    else
      await navigation
    await flushPromises()
    expect(api.editLease.mutate.mock.calls.map(([request]) => request.release)).toEqual([false, true, false])
    expect(wrapper.get<HTMLInputElement>('input[data-editor]').element.readOnly).toBe(false)
  }
  finally {
    stop()
    vi.useRealTimers()
  }
})

it('compares a stale draft with the newly effective version', async () => {
  const wrapper = await open('edit', '1')
  expect(wrapper.findAll('pre').map(el => el.text())).toEqual(['新生效正文', '本地正文'])
})

it.each(['edit', 'detail'] as const)('recovers %s on a policy event after the initial request fails', async (surface) => {
  const read = surface === 'detail' ? api.overview.query : api.item.query
  read.mockRejectedValueOnce(new Error('offline'))
  const wrapper = await open(surface)
  expect(wrapper.get('[role="alert"]').text()).toBe('暂时无法加载协议')
  expect(wrapper.text()).not.toContain('重试')
  expect(api.editLease.mutate).not.toHaveBeenCalled()
  await sync.subscribe.mock.calls[0]![1]()
  await flushPromises()
  expect(read).toHaveBeenCalledTimes(2)
  expect(wrapper.text()).not.toContain('暂时无法加载协议')
  expect(wrapper.find(surface === 'edit' ? 'input[data-editor]' : 'a.story-card').exists()).toBe(true)
})

it('shows the loading indicator before a response and retries a failed read automatically', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  try {
    const pending = Promise.withResolvers<unknown>()
    api.item.query.mockReturnValueOnce(pending.promise)
    const wrapper = await open('edit')
    expect(wrapper.find('[aria-label="正在加载协议"]').exists()).toBe(true)
    expect(wrapper.get('[aria-label="返回协议详情"]').attributes('href')).toBe('/legal/privacy')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    pending.reject(new Error('offline'))
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toBe('暂时无法加载协议')
    await vi.advanceTimersByTimeAsync(5000)
    await flushPromises()
    expect(wrapper.find('input[data-editor]').exists()).toBe(true)
    expect(api.item.query).toHaveBeenCalledTimes(2)
  }
  finally {
    vi.useRealTimers()
  }
})

it.each([['notice', '已知悉', '待确认'], ['agreement', '已同意', '已拒绝'], ['sharing', '已开启共享', '已拒绝共享']] as const)('shows nonzero responses in bar order for %s', async (kind, label, other) => {
  api.overview.query.mockResolvedValueOnce(overview([{ id: '2', version: 2, live: true }], kind,
    { confirmed: 3, total: 5, declined: kind === 'notice' ? 0 : 2, renew: kind === 'notice' ? 2 : 0, withdrawn: 0, at: '2026-12-01T00:00:00Z' }))
  const wrapper = await open('detail')
  expect(api.overview.query).toHaveBeenCalledOnce()
  expect(api.versions.query).not.toHaveBeenCalled()
  expect(api.item.query).not.toHaveBeenCalled()
  expect(api.stats.query).not.toHaveBeenCalled()
  const bar = wrapper.get('dl[aria-label="第 2 版回答统计"]')
  expect(wrapper.get('a[href="/legal/privacy/2"]').element.previousElementSibling?.contains(bar.element)).toBe(true)
  expect(bar.findAll('dt').map(el => el.text())).toEqual([label, other])
  expect(bar.get('div').attributes('title')).toContain(label)
  expect(bar.findAll('dd').map(el => el.text())).toEqual(['3 人', '2 人'])
  expect(bar.findAll('div').map(el => el.element.style.flexGrow)).toEqual(['3', '2'])
  expect(wrapper.text()).not.toContain('恢复为新草稿')
})

it('distinguishes paused sharing from refusal, withdrawal and no answer', async () => {
  api.overview.query.mockResolvedValueOnce(overview([{ id: '2', version: 2, live: true }], 'sharing',
    { confirmed: 1, total: 5, declined: 1, renew: 1, unanswered: 1, withdrawn: 1, at: '2026-12-01T00:00:00Z' }))
  const wrapper = await open('detail')
  const bar = wrapper.get('dl[aria-label="第 2 版回答统计"]')
  expect(bar.findAll('dt').map(el => el.text())).toEqual(['已开启共享', '共享已暂停', '从未回答', '已拒绝共享', '已撤回共享'])
  expect(bar.findAll('div').at(- 1)?.attributes('title')).toBe('已撤回共享 1 人 · 20.0%')
})

it('retries the failed statistics version and clears the alert', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  try {
    api.overview.query.mockResolvedValueOnce(overview([{ id: '2', version: 2, live: true }], 'notice', null))
    const wrapper = await open('detail')
    expect(wrapper.get('[role="alert"]').text()).toContain('回答统计加载失败')
    expect(wrapper.text()).not.toContain('重试')
    expect(wrapper.find('a[href="/legal/privacy/2"]').exists()).toBe(true)
    await vi.advanceTimersByTimeAsync(5000)
    await flushPromises()
    expect(api.stats.query).toHaveBeenCalledWith({ key: 'privacy', version: 2 })
    expect(api.overview.query).toHaveBeenCalledOnce()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.find('dl[aria-label="第 2 版回答统计"]').exists()).toBe(true)
  }
  finally {
    vi.useRealTimers()
  }
})

it('waits for the editor before saving an intentional empty draft', async () => {
  const wrapper = await open('edit', '2', false)
  await wrapper.get('input[data-editor]').setValue('')
  ctrlS()
  await flushPromises()
  expect(api.saveDraft.mutate).not.toHaveBeenCalled()
  api.saveDraft.mutate.mockResolvedValueOnce({ id: '3', revision: 4 })
  wrapper.getComponent({ name: 'MyContentStmlEditor' }).vm.$emit('references', { source: '', text: '', problem: null, targets: [] })
  ctrlS()
  await flushPromises()
  expect(api.saveDraft.mutate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ source: '' }))
})

it.each(['automatic', 'manual'])('confirms an invalid reference on %s save and only blocks publication', async (mode) => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
  try {
    const wrapper = await open('edit')
    const source = '<content-card src="legal://privacy/" />'
    const editor = wrapper.getComponent({ name: 'MyContentStmlEditor' })
    editor.vm.$emit('references', { source, text: source, targets: [], problem: { from: 19, line: 1, message: '请选择版本' } })
    api.saveDraft.mutate.mockResolvedValueOnce({ id: '3', revision: 4 })
    await wrapper.get('input[data-editor]').setValue(source)
    if (mode === 'manual')
      ctrlS()
    else
      await vi.advanceTimersByTimeAsync(saveThrottleMs)
    await flushPromises()
    expect(api.saveDraft.mutate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ source, revision: 3 }))
    expect(wrapper.get('[role="status"]').text()).toBe('草稿已保存，尚未发布')
    expect(wrapper.findAll('button').find(el => el.text() === '发布')!.attributes('disabled')).toBeDefined()
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
    expect(toast_error).not.toHaveBeenCalled()
    expect(api.preview.mutate).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000)
    expect(api.saveDraft.mutate).toHaveBeenCalledOnce()
  }
  finally {
    vi.useRealTimers()
  }
})

it('shows autosave diagnostics in the editor without a duplicate toast', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
  try {
    const wrapper = await open('edit')
    const source = '<file-card src="att-id://42" />'
    const message = 'E46：附件已失效'
    const from = source.indexOf('att-id://')
    api.saveDraft.mutate.mockRejectedValueOnce(Object.assign(new Error(message), { status: 400, code: 'STML_DIAGNOSTIC', details: { from } }))
    const input = wrapper.get('input[data-editor]')
    await input.setValue(source)
    wrapper.getComponent({ name: 'MyContentStmlEditor' }).vm.$emit('references', { source, text: source, problem: null, targets: [] })
    await vi.advanceTimersByTimeAsync(saveThrottleMs)
    expect(api.saveDraft.mutate).toHaveBeenCalledOnce()
    expect(input.attributes('data-message')).toBe(message)
    expect(input.attributes('data-from')).toBe(String(from))
    expect(toast_error).not.toHaveBeenCalled()
  }
  finally {
    vi.useRealTimers()
  }
})

it('routes publication diagnostics to the editor, leaving the status read-only', async () => {
  const message = 'LE15：引用目录含有尚未就绪的附件'
  api.preview.mutate.mockRejectedValueOnce(Object.assign(new Error(message), { status: 400, code: 'STML_DIAGNOSTIC', details: { from: 0 } }))
  const wrapper = await open('edit')
  await wrapper.findAll('button').find(el => el.text() === '发布')!.trigger('click')
  await flushPromises()
  const status = wrapper.get('[role="status"]')
  expect(status.find('button').exists()).toBe(false)
  expect(status.text()).not.toContain(message)
  const editor = wrapper.get('[data-editor]')
  expect(editor.attributes('data-message')).toBe(message)
  expect(editor.attributes('data-from')).toBe('0')
  await editor.setValue('已修改')
  expect(editor.attributes('data-message')).not.toBe(message)
})

it('compares rendered versions in a fullscreen preview, without exposing STML or submitting changes', async () => {
  api.preview.mutate.mockResolvedValueOnce({
    metadata: { title: '新版告知', summary: '新说明' },
    nodes: [{ text: '新版展示正文' }], publication_hash: 'hash',
  })
  const wrapper = await open('edit')
  const button = (text: string) => wrapper.findAll('button').find(el => el.text() === text)!
  await button('发布').trigger('click')
  await flushPromises()
  const dialog = wrapper.get('[role="dialog"][aria-label="发布预览"]')
  expect(dialog.attributes('data-fullscreen')).toBe('true')
  expect(dialog.get('h2').text()).toBe('发布预览')
  const panes = dialog.get('[aria-label="切换预览栏"]')
  expect(panes.get('[aria-pressed="true"]').text()).toBe('新版')
  for (const label of ['设置', '旧版', '新版', '新版']) {
    await button(label).trigger('click')
    expect(panes.get('[aria-pressed="true"]').text()).toBe(label)
  }
  const sidebar = dialog.get('aside')
  expect(sidebar.findAll('h3').map(h => h.text())).toEqual(['发布选项', '场景模拟'])
  const reason = sidebar.get('textarea')
  await reason.setValue('更新告知')
  expect(dialog.get('section[aria-label="旧版"]').text()).toContain('旧版告知')
  expect(dialog.get('section[aria-label="旧版"]').text()).toContain('正文 第 2 版')
  expect(dialog.get('section[aria-label="旧版"]').text()).toContain('当时 已知悉')
  expect(dialog.get('section[aria-label="新版"]').text()).toContain('新版告知')
  expect(dialog.get('section[aria-label="新版"]').text()).toContain('预览 第 3 版')
  expect(get_public).toHaveBeenCalledWith({ key: 'privacy', version: 2 })
  expect(dialog.text()).not.toContain('公开页')
  expect(dialog.text()).not.toContain('待发布草稿')
  await button('查看完整协议').trigger('click')
  expect(sidebar.get('textarea').element).toBe(reason.element)
  expect(reason.element.value).toBe('更新告知')
  expect(toast_ok).toHaveBeenLastCalledWith('假装打开协议详情页~')
  expect(dialog.find('article a').exists()).toBe(false)
  for (const label of ['旧版', '新版']) {
    const pane = dialog.get(`section[aria-label="${label}"]`)
    expect(pane.get('article').text()).toContain('查看完整协议')
    expect(pane.get('section.card').text()).toBe(`${label}展示正文`)
  }
  expect(dialog.text()).not.toContain('展开正文')
  expect(wrapper.find('pre').exists()).toBe(false)
  expect(dialog.text()).not.toContain('本地正文')
  expect(dialog.text()).not.toContain('新生效正文')
  await button('关闭弹窗').trigger('click')
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  expect(wrapper.get<HTMLInputElement>('input[data-editor]').element.value).toBe('本地正文')
  expect(api.publish.mutate).not.toHaveBeenCalled()
})

it.each(['当前生效的标题', ''])('uses only the live title in the editor breadcrumb (%s)', async (title) => {
  api.item.query.mockResolvedValueOnce({ kind: 'document', entry_id: '1', title })
  await open('edit', title ? '2' : null)
  expect(useBreadcrumbLabel().value).toBe(title || '—')
})

it('shows the rendered document directly for a policy without questions', async () => {
  api.item.query.mockResolvedValueOnce({ kind: 'document', entry_id: '1' })
  api.preview.mutate.mockResolvedValueOnce({
    metadata: { title: '仅供展示' }, nodes: [{ text: '公开内容' }], publication_hash: 'hash',
  })
  const wrapper = await open('edit', null)
  await wrapper.get('button[aria-label="首次发布"]').trigger('click')
  await flushPromises()
  const dialog = wrapper.get('[role="dialog"]')
  expect(dialog.text()).toContain('公开内容')
  expect(dialog.get('section[aria-label="新版"]').text()).not.toContain('仅供展示')
  expect(dialog.find('section .card').exists()).toBe(false)
  expect(dialog.text()).not.toContain('场景模拟')
  expect(dialog.text()).toContain('发布选项')
  expect(dialog.get('#policy-mode').text()).toBe('纯展示')
  expect(get_public).not.toHaveBeenCalled()
})

it('compares only the two document bodies without cards', async () => {
  api.item.query.mockResolvedValueOnce({ kind: 'document', entry_id: '1' })
  get_public.mockResolvedValueOnce({
    key: 'privacy', kind: 'document', title: '旧标题', version: 2, current: 2, nodes: [{ text: '旧正文' }],
  })
  api.preview.mutate.mockResolvedValueOnce({
    metadata: { title: '新标题', summary: '新说明' }, nodes: [{ text: '新正文' }], publication_hash: 'hash',
  })
  const wrapper = await open('edit')
  await wrapper.get('button[aria-keyshortcuts]').trigger('click')
  await flushPromises()
  for (const label of ['旧', '新']) {
    const column = wrapper.get(`section[aria-label="${label}版"]`)
    expect(column.text()).toBe(`${label}版${label}正文`)
    expect(column.find('.card').exists()).toBe(false)
  }
})

it.each([
  [null, '首次发布不可用'],
  [{ version: 2 }, '适用范围已变更'],
] as const)('keeps reuse visible but disabled when renewal is required for %s', async (base, cause) => {
  api.preview.mutate.mockResolvedValueOnce({
    metadata: { title: '新版告知' }, has_base: !! base, required: true,
    publication_hash: 'hash',
  })
  const wrapper = await open('edit', base ? '2' : null)
  await wrapper.get('button[aria-keyshortcuts]').trigger('click')
  await flushPromises()
  const mode = wrapper.get('#policy-mode')
  expect(mode.text()).toBe('需要重新回答')
  expect(wrapper.text()).not.toContain('首版或范围变更，必须重新回答。')
  await mode.trigger('click')
  await flushPromises()
  const keep = new DOMWrapper(document.body).get('[role="option"][aria-label^="沿用原回答"]')
  expect(keep.attributes('aria-disabled')).toBe('true')
  expect(keep.text()).toContain(cause)
  await mode.trigger('keydown', { code: 'End', key: 'End' })
  await mode.trigger('keydown', { code: 'Enter', key: 'Enter' })
  expect(mode.text()).toBe('需要重新回答')
})

it('allows reusing the previous answer when the preview permits it', async () => {
  const wrapper = await open('edit')
  await wrapper.get('button[aria-label="发布"]').trigger('click')
  await flushPromises()
  const mode = wrapper.get('#policy-mode')
  await mode.trigger('click')
  await flushPromises()
  const keep = new DOMWrapper(document.body).get('[role="option"][aria-label="沿用原回答"]')
  await keep.trigger('mousedown')
  expect(mode.text()).toBe('沿用原回答')
  expect(wrapper.text()).toContain('本版沿用用户上次的回答')
  expect(wrapper.text()).not.toContain('本次登录已暂缓')
  await wrapper.get('input[aria-label="曾回答旧版"]').setValue(false)
  expect(wrapper.get('[aria-label="新版"] article').text()).toContain('首次询问')
})

it('simulates renewal, reuse, disabled sharing and first prompts without publishing', async () => {
  api.item.query.mockResolvedValueOnce({ kind: 'sharing', title: '共享', entry_id: '1' })
  api.preview.mutate.mockResolvedValueOnce({
    metadata: { title: '共享新版', description: '新版说明', summary: '询问摘要' },
    publication_hash: 'hash',
  })
  const wrapper = await open('edit')
  const button = (text: string) => wrapper.findAll('button').find(el => el.text() === text)!
  await button('发布').trigger('click')
  await flushPromises()
  const toggle = (name: string, value: boolean) => wrapper.get(`input[aria-label="${name}"]`).setValue(value)
  const next = wrapper.get('section[aria-label="新版"]')
  expect(next.get('article').text()).toContain('再次确认')
  expect(next.get('article').text()).not.toContain('共享已暂停')
  await button('不同意，不再共享').trigger('click')
  expect(toast_ok).toHaveBeenLastCalledWith('不同意，不再共享~')
  expect(next.get('article').text()).toContain('第 3 版')
  expect(next.get('article dl').text()).not.toContain('发布说明')
  await wrapper.get('aside textarea').setValue('仅向好友展示')
  expect(next.get('article').text()).toContain('发布说明')
  expect(next.get('article').text()).toContain('仅向好友展示')
  expect(wrapper.text()).not.toContain('更新后需要重新回答')
  await toggle('此前已关闭共享', true)
  expect(wrapper.text()).toContain('用户已关闭共享')
  expect(wrapper.text()).not.toContain('本次登录已暂缓')
  await toggle('曾回答旧版', false)
  expect(next.get('article').text()).toContain('首次询问')
  expect(next.get('article dl').text()).not.toContain('发布说明')
  expect(next.get('article').text()).not.toContain('仅向好友展示')
  expect(next.get('article').text()).not.toContain('共享已暂停')
  await button('同意，开启共享').trigger('click')
  expect(toast_ok).toHaveBeenLastCalledWith('同意，开启共享~')
  await button('不同意，不开启共享').trigger('click')
  expect(toast_ok).toHaveBeenLastCalledWith('不同意，不开启共享~')
  await button('重置模拟').trigger('click')
  expect(next.get('article').text()).toContain('再次确认')
  expect(api.publish.mutate).not.toHaveBeenCalled()
})

it('can preview a first notice and a hypothetical renewal before any version is live', async () => {
  const wrapper = await open('edit', null)
  const button = (text: string) => wrapper.findAll('button').find(el => el.text() === text)!
  await button('首次发布').trigger('click')
  await flushPromises()
  expect(wrapper.get('section[aria-label="旧版"]').text()).toContain('尚无生效版本')
  expect(wrapper.get('article').text()).toContain('第 1 版')
  expect(wrapper.get('article').text()).toContain('首次询问')
  await button('查看完整协议').trigger('click')
  expect(toast_ok).toHaveBeenLastCalledWith('假装打开协议详情页~')
  expect(wrapper.find('[role=dialog] [role=dialog]').exists()).toBe(false)
  await button('我已知悉').trigger('click')
  expect(toast_ok).toHaveBeenLastCalledWith('我已知悉~')
  await wrapper.get('input[aria-label="曾回答旧版"]').setValue(true)
  expect(wrapper.text()).toContain('这里假设用户已回答第 1 版，当前草稿作为第 2 版')
  expect(wrapper.get('article').text()).toContain('第 2 版')
  expect(wrapper.get('article').text()).not.toContain('上次回答')
  expect(wrapper.get('article').text()).toContain('再次确认')
  expect(wrapper.text()).not.toContain('模拟选择')
  expect(api.publish.mutate).not.toHaveBeenCalled()
})

it('validates the publication reason on blur before submission', async () => {
  const wrapper = await open('edit')
  await wrapper.get('button[aria-label="发布"]').trigger('click')
  await flushPromises()
  const reason = wrapper.get('textarea')
  await reason.trigger('blur')
  await flushPromises()
  expect(wrapper.text()).toContain('请填写发布说明')
  await reason.setValue('修订')
  await reason.trigger('blur')
  await flushPromises()
  expect(wrapper.text()).not.toContain('请填写发布说明')
  expect(api.publish.mutate).not.toHaveBeenCalled()
})

it.each(['button', 'shortcut'])('opens a preview without publishing while a version is scheduled via %s', async (trigger) => {
  const rows = [
    { id: '43', version: 3, live: false, effective_at: new Date(Date.now() + 3600000).toISOString() },
    { id: '2', version: 2, live: true, source: '当前正文' },
  ]
  api.versions.query.mockResolvedValueOnce(rows).mockResolvedValueOnce(rows)
  api.authoredSource.query.mockResolvedValueOnce('当前正文')
  api.preview.mutate.mockResolvedValueOnce({ metadata: { title: '新版告知' }, nodes: [] })
  const wrapper = await open('edit')
  const button = wrapper.get('button[aria-keyshortcuts]')
  expect(button.text()).toBe('发布预览')
  if (trigger === 'button') {
    await button.trigger('click')
  }
  else {
    const event = new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, altKey: true, cancelable: true })
    // Happy DOM reports AltGraph for ordinary Alt presses.
    vi.spyOn(event, 'getModifierState').mockReturnValue(false)
    window.dispatchEvent(event)
  }
  await flushPromises()
  expect(api.preview.mutate).toHaveBeenCalledOnce()
  expect(api.preview.mutate).toHaveBeenCalledWith(expect.objectContaining({ for_publication: false }))
  const dialog = wrapper.get('[role="dialog"][aria-label="发布预览"]')
  expect(dialog.get('h2').text()).toBe(button.text())
  expect(dialog.text()).toContain('当前已有排期，需等上一排期 OK 方可发布~')
  expect(dialog.find('form').exists()).toBe(false)
  expect(api.publish.mutate).not.toHaveBeenCalled()
})

it('opens the publication preview on Ctrl+Alt+P without confirming and rejects elapsed schedules', async () => {
  const wrapper = await open('edit')
  const button = (name: string) => wrapper.findAll('button').filter(el => el.text() === name).at(- 1)!
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'π', code: 'KeyP', metaKey: true, altKey: true, cancelable: true }))
  await flushPromises()
  expect(api.publish.mutate).not.toHaveBeenCalled()
  expect(wrapper.get('#policy-mode').text()).toBe('需要重新回答')
  expect(wrapper.get('[for="policy-schedule"]').text()).toBe('生效时间')
  expect(button('过去时间').attributes('placeholder')).toBe('立即生效')
  expect(wrapper.get('textarea').attributes('placeholder')).toBeUndefined()
  expect(button('确认发布').attributes('disabled')).toBeUndefined()
  expect(button('确认发布').attributes('type')).toBe('submit')
  expect(wrapper.text()).not.toContain('请填写发布说明')
  await wrapper.get('textarea').setValue('   ')
  await wrapper.get('aside form').trigger('submit')
  await flushPromises()
  expect(wrapper.text()).toContain('请填写发布说明')
  expect(api.publish.mutate).not.toHaveBeenCalled()
  expect(api.preview.mutate).toHaveBeenCalledWith(expect.objectContaining({ for_publication: true, draft_id: '3' }))
  expect(wrapper.text()).not.toContain('已确认账号')
  expect(api.stats.query).not.toHaveBeenCalled()
  await wrapper.get('textarea').setValue('修订')
  expect(button('确认发布').attributes('disabled')).toBeUndefined()
  await button('过去时间').trigger('click')
  await wrapper.get('aside form').trigger('submit')
  await flushPromises()
  expect(wrapper.text()).toContain('请选择未来时间')
  expect(wrapper.text()).not.toContain('请填写发布说明')
  expect(button('确认发布').attributes('disabled')).toBeUndefined()
  expect(api.publish.mutate).not.toHaveBeenCalled()
})

async function prepare_publication() {
  const wrapper = await open('edit')
  const button = (name: string) => wrapper.findAll('button').find(el => el.text() === name)!
  await button('发布').trigger('click')
  await flushPromises()
  await wrapper.get('textarea').setValue('修订')
  return { wrapper, button }
}

it.each(['offline', 'conflict', 'published'])('submits the held lease without a separate release and handles publication outcome %s', async (outcome) => {
  const { wrapper, button } = await prepare_publication()
  const replace = vi.spyOn(wrapper.vm.$router, 'replace').mockResolvedValue(undefined)
  if (outcome !== 'published')
    api.publish.mutate.mockRejectedValueOnce({ status: outcome === 'conflict' ? 409 : 500 })
  await wrapper.get('aside form').trigger('submit')
  await flushPromises()
  const { page_id, token } = api.editLease.mutate.mock.calls[0]![0]
  expect(api.publish.mutate).toHaveBeenCalledWith(expect.objectContaining({ mode: 'renew', lease: { page_id, token, epoch: 1 } }))
  expect(api.editLease.mutate.mock.calls.map(call => call[0].release)).toEqual(outcome === 'published' ? [false] : [false, false])
  expect(api.publish.mutate.mock.invocationCallOrder[0]).toBeGreaterThan(api.editLease.mutate.mock.invocationCallOrder[0]!)
  if (outcome === 'published') {
    expect(replace).toHaveBeenCalledWith('/legal/privacy')
    return
  }
  expect(api.publish.mutate.mock.invocationCallOrder[0]).toBeLessThan(api.editLease.mutate.mock.invocationCallOrder[1]!)
  expect(wrapper.get<HTMLInputElement>('input[data-editor]').element.readOnly).toBe(false)
  if (outcome === 'conflict') {
    expect(button('确认发布')).toBeUndefined()
    await button('发布').trigger('click')
    await flushPromises()
    expect(wrapper.get('textarea').element.value).toBe('修订')
    expect(wrapper.get('#policy-mode').text()).toBe('需要重新回答')
    expect(button('确认发布').attributes('disabled')).toBeUndefined()
  }
  else {
    expect(button('确认发布').attributes('disabled')).toBeUndefined()
  }
})

it.each(['cancel', 'error'])('reopens the published policy without replaying the submission after a navigation %s', async (outcome) => {
  const { wrapper, button } = await prepare_publication()
  const error = new Error('navigation failed')
  const stop = wrapper.vm.$router.beforeEach(() => {
    if (outcome === 'error')
      throw error
    return false
  })
  try {
    api.versions.query.mockResolvedValue([{ id: '3', version: 3, revision: 3, live: true }])
    api.authoredSource.query.mockResolvedValue('发布后的正文')
    await wrapper.get('aside form').trigger('submit')
    await vi.waitFor(() => expect(api.editLease.mutate).toHaveBeenCalledTimes(2))
    expect(api.publish.mutate).toHaveBeenCalledOnce()
    expect(toast_ok).toHaveBeenCalledExactlyOnceWith('已发布')
    if (outcome === 'error')
      expect(toast_error).toHaveBeenCalledExactlyOnceWith(error)
    expect(button('确认发布')).toBeUndefined()
    expect(api.editLease.mutate.mock.calls.map(([request]) => request.release)).toEqual([false, false])
    const input = wrapper.get<HTMLInputElement>('input[data-editor]')
    expect(input.element.value).toBe('发布后的正文')
    expect(input.element.readOnly).toBe(false)
    expect(api.saveDraft.mutate).not.toHaveBeenCalled()
  }
  finally {
    stop()
  }
})

it('ignores a late navigation failure after another account has opened the editor', async () => {
  const { wrapper } = await prepare_publication()
  const navigation = Promise.withResolvers<void>()
  const replace = vi.spyOn(wrapper.vm.$router, 'replace').mockReturnValueOnce(navigation.promise)
  try {
    await wrapper.get('aside form').trigger('submit')
    await flushPromises()
    expect(replace).toHaveBeenCalledWith('/legal/privacy')
    viewer.value = { ... viewer.value, id: 8 }
    await flushPromises()
    const input = wrapper.get<HTMLInputElement>('input[data-editor]')
    await input.setValue('新账号未保存的输入')
    navigation.reject(new Error('navigation failed'))
    await flushPromises()
    expect(toast_error).not.toHaveBeenCalled()
    expect(wrapper.get<HTMLInputElement>('input[data-editor]').element.value).toBe('新账号未保存的输入')
    expect(api.editLease.mutate.mock.calls.map(([request]) => request.release)).toEqual([false, false])
  }
  finally {
    viewer.value = { ... viewer.value, id: 7 }
    await flushPromises()
  }
})

it('keeps the editor available when the publication UUID cannot be generated', async () => {
  const { wrapper, button } = await prepare_publication()
  const failure = new Error('UUID unavailable')
  vi.spyOn(crypto, 'randomUUID').mockImplementationOnce(() => {
    throw failure
  })
  await wrapper.get('aside form').trigger('submit')
  await flushPromises()
  expect(toast_error).toHaveBeenCalledExactlyOnceWith(failure)
  expect(api.publish.mutate).not.toHaveBeenCalled()
  expect(api.editLease.mutate).toHaveBeenCalledOnce()
  expect(button('确认发布').attributes('disabled')).toBeUndefined()
})

it('retries a failed lease identity and publishes without native randomUUID', async () => {
  const unavailable = new Error('random values unavailable')
  const getRandomValues = vi.fn(crypto.getRandomValues.bind(crypto)).mockImplementationOnce(() => {
    throw unavailable
  })
  vi.stubGlobal('crypto', { getRandomValues })
  try {
    const wrapper = await open('edit')
    expect(toast_error).toHaveBeenCalledExactlyOnceWith(unavailable)
    expect(api.editLease.mutate).not.toHaveBeenCalled()
    window.dispatchEvent(new Event('online'))
    await flushPromises()
    const uuid = expect.stringMatching(/^[a-f0-9-]{36}$/u)
    expect(api.editLease.mutate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      release: false, page_id: expect.stringMatching(/^[a-f0-9]{32}$/u), token: expect.stringMatching(/^[a-f0-9]{64}$/u),
    }))
    const button = wrapper.findAll('button').find(el => el.text() === '发布')!
    await button.trigger('click')
    await flushPromises()
    await wrapper.get('textarea').setValue('修订')
    vi.spyOn(wrapper.vm.$router, 'replace').mockResolvedValue(undefined)
    await wrapper.get('aside form').trigger('submit')
    await flushPromises()
    expect(api.publish.mutate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ submission_id: uuid }))
  }
  finally {
    vi.unstubAllGlobals()
  }
})

it.each(['本地正文', 'C'])('protects %s during an in-flight save and drains on hide', async (text) => {
  const wrapper = await open('edit')
  let finish!: (result: unknown) => void
  api.saveDraft.mutate.mockImplementationOnce(() => new Promise((resolve) => {
    finish = resolve
  })).mockResolvedValueOnce({ id: '3', revision: 5 })
  const input = wrapper.get('input[data-editor]')
  await input.setValue('B')
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true, cancelable: true }))
  expect(api.saveDraft.mutate).toHaveBeenCalledWith(expect.objectContaining({ source: 'B', revision: 3 }))
  await input.setValue(text)
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(true)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  document.dispatchEvent(new Event('visibilitychange'))
  await flushPromises()
  expect(api.editLease.mutate).toHaveBeenCalledTimes(1)
  finish({ id: '3', revision: 4 })
  await flushPromises()
  expect(api.saveDraft.mutate).toHaveBeenLastCalledWith(expect.objectContaining({ source: text, revision: 4 }))
  expect(api.editLease.mutate).toHaveBeenLastCalledWith(expect.objectContaining({ release: true }))
  expect(api.publish.mutate).not.toHaveBeenCalled()
})

it.each([true, false])('rechecks the draft on foreground when owned is %s', async (owned) => {
  const wrapper = await open('edit')
  api.editLease.mutate.mockResolvedValueOnce({ owned, epoch: 2 })
  api.versions.query.mockResolvedValueOnce([{ id: '2', version: 2, live: true }, { id: '3', revision: 4, source: '云端更新', base_id: '2' }])
  document.dispatchEvent(new Event('visibilitychange'))
  await flushPromises()
  const input = wrapper.get<HTMLInputElement>('input[data-editor]')
  expect(input.element.value).toBe('云端更新')
  expect(input.element.readOnly).toBe(! owned)
  expect(api.saveDraft.mutate).not.toHaveBeenCalled()
})

it('reconciles a lost response before resaving the author’s return to A', async () => {
  const wrapper = await open('edit')
  const input = wrapper.get<HTMLInputElement>('input[data-editor]')
  let reject!: (reason: unknown) => void
  api.saveDraft.mutate.mockImplementationOnce(() => new Promise((_resolve, fail) => {
    reject = fail
  }))
  await input.setValue('B')
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true }))
  await input.setValue('本地正文')
  reject(new Error('timeout'))
  await flushPromises()
  expect(input.element.readOnly).toBe(true)
  api.versions.query.mockResolvedValueOnce([{ id: '2', version: 2, live: true }, { id: '3', revision: 4, source: 'B', base_id: '2' }])
  window.dispatchEvent(new Event('online'))
  await flushPromises()
  expect(input.element.value).toBe('本地正文')
  api.saveDraft.mutate.mockResolvedValueOnce({ id: '3', revision: 5 })
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true }))
  await flushPromises()
  expect(api.saveDraft.mutate).toHaveBeenLastCalledWith(expect.objectContaining({ source: '本地正文', revision: 4 }))
})

it.each([true, false])('only requires explicit merge when revision changed is %s', async (changed) => {
  const wrapper = await open('edit')
  const input = wrapper.get<HTMLInputElement>('input[data-editor]')
  await input.setValue('本地未保存')
  api.saveDraft.mutate.mockRejectedValueOnce({ status: 409 })
  if (changed)
    api.versions.query.mockResolvedValueOnce([{ id: '2', version: 2, live: true }, { id: '3', revision: 4, source: '其他页面', base_id: '2' }])
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true }))
  await flushPromises()
  expect(input.element.value).toBe('本地未保存')
  expect(api.editLease.mutate).toHaveBeenCalledTimes(2)
  expect(wrapper.find('[aria-label="采用最新修订号并保留本地文本"]').exists()).toBe(changed)
  expect(api.saveDraft.mutate).toHaveBeenCalledTimes(1)
})

it('keeps unfinished references intact when merging a newer cloud revision', async () => {
  const wrapper = await open('edit')
  const source = '<file-card src="att://目录/" />'
  wrapper.getComponent({ name: 'MyContentStmlEditor' }).vm.$emit('references', {
    source, text: source, targets: [], problem: { from: 16, line: 1, message: '正在核对引用', pending: true },
  })
  await wrapper.get('input[data-editor]').setValue(source)
  api.saveDraft.mutate.mockRejectedValueOnce({ status: 409 })
  api.versions.query.mockResolvedValueOnce([{ id: '2', version: 2, live: true }, { id: '3', revision: 4, source: '其他页面', base_id: '2' }])
  ctrlS()
  await flushPromises()
  expect(wrapper.findAll('pre').map(el => el.text())).toEqual(expect.arrayContaining(['其他页面', source]))
  await wrapper.get('[aria-label="采用最新修订号并保留本地文本"]').trigger('click')
  api.saveDraft.mutate.mockResolvedValueOnce({ id: '3', revision: 5 })
  ctrlS()
  await flushPromises()
  expect(api.saveDraft.mutate).toHaveBeenLastCalledWith(expect.objectContaining({ source, revision: 4 }))
  expect(wrapper.get('[role="status"]').text()).toBe('草稿已保存，尚未发布')
})

it('replaces the scheduled card with a public link at its deadline without a notification', async () => {
  const version = { id: '3', version: 3, live: false, effective_at: new Date(Date.now() - 1).toISOString(), source: '排期正文' }
  api.overview.query.mockResolvedValueOnce(overview([version], 'notice', null)).mockResolvedValueOnce(overview([{ ... version, live: true }]))
  const wrapper = await open('detail')
  expect(wrapper.get('a.story-card[href="/legal/privacy/3"]').text()).toContain('已排期 第 3 版')
  await vi.waitFor(() => expect(wrapper.get('a.story-card[href="/legal/privacy/3"]').text()).toContain('正文 第 3 版'), { timeout: 3000 })
})

it('receives a policy change while editing without overwriting unconfirmed input', async () => {
  const wrapper = await open('edit')
  const input = wrapper.get<HTMLInputElement>('input[data-editor]')
  await input.setValue('本地保留')
  expect(sync.subscribe.mock.calls[0]![0]).toBe('policies:all')
  api.versions.query.mockResolvedValueOnce([{ id: '4', version: 3, live: true, source: '最新正文' }])
  await sync.subscribe.mock.calls[0]![1]()
  await flushPromises()
  expect(input.element.value).toBe('本地保留')
  expect(wrapper.findAll('pre').map(el => el.text())).toContain('最新正文')
  expect(api.saveDraft.mutate).not.toHaveBeenCalled()
})

it('acquires the lease only after the authored body recovers on reconnect', async () => {
  const rows = [{ id: '2', version: 2, live: true }]
  // Opening, reconnecting and checking the newly acquired lease see the same live version.
  api.versions.query.mockResolvedValueOnce(rows).mockResolvedValueOnce(rows).mockResolvedValueOnce(rows)
  api.authoredSource.query.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce('恢复的正文')
  const wrapper = await open('edit')
  expect(wrapper.get('[role="alert"]').text()).toBe('协议正文加载失败')
  expect(wrapper.text()).not.toContain('重试')
  expect(api.editLease.mutate).not.toHaveBeenCalled()
  window.dispatchEvent(new Event('online'))
  await flushPromises()
  expect(api.authoredSource.query).toHaveBeenCalledTimes(2)
  expect(wrapper.get<HTMLInputElement>('input[data-editor]').element.value).toBe('恢复的正文')
  expect(api.editLease.mutate).toHaveBeenCalledOnce()
})

it('ignores stale discard confirmations and locks input only for an accepted discard', async () => {
  const wrapper = await open('edit')
  const push = vi.spyOn(wrapper.vm.$router, 'push').mockResolvedValue(undefined)
  const input = wrapper.get<HTMLInputElement>('input[data-editor]')
  const discard = wrapper.get('[aria-label="舍弃草稿"]')
  await discard.trigger('click')
  await input.setValue('本地新输入')
  await confirm_require.mock.calls[0]![2]()
  expect(api.discardDraft.mutate).not.toHaveBeenCalled()
  expect(input.element.readOnly).toBe(false)
  await discard.trigger('click')
  const pending = Promise.withResolvers<unknown>()
  api.discardDraft.mutate.mockReturnValueOnce(pending.promise)
  const accepted = confirm_require.mock.calls[1]![2]()
  await flushPromises()
  expect(input.element.readOnly).toBe(true)
  expect(api.saveDraft.mutate).not.toHaveBeenCalled()
  expect(api.discardDraft.mutate).toHaveBeenCalledWith(expect.objectContaining({ draft_id: '3', revision: 3 }))
  pending.reject(new Error('offline'))
  await accepted
  await flushPromises()
  expect(input.element.value).toBe('本地新输入')
  expect(input.element.readOnly).toBe(false)
  expect(push).not.toHaveBeenCalled()
})

it('adopts the authored current text when a clean draft disappears', async () => {
  const wrapper = await open('edit')
  api.versions.query.mockResolvedValueOnce([{ id: '2', version: 2, live: true, source: '展示正文' }])
  api.authoredSource.query.mockResolvedValueOnce('未替换的源码')
  document.dispatchEvent(new Event('visibilitychange'))
  await flushPromises()
  expect(wrapper.get<HTMLInputElement>('input[data-editor]').element.value).toBe('未替换的源码')
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true }))
  await flushPromises()
  expect(api.saveDraft.mutate).not.toHaveBeenCalled()
})

it.each(['list', 'detail'] as const)('never requests a lease on %s', async (surface) => {
  if (surface === 'list')
    api.list.query.mockResolvedValue({ items: [], pagination: { page: 1, page_size: 20, total: 0 } })
  await open(surface)
  window.dispatchEvent(new Event('online'))
  document.dispatchEvent(new Event('visibilitychange'))
  await flushPromises()
  expect(api.editLease.mutate).not.toHaveBeenCalled()
})

it.each(['unchanged', 'diverged', 'skipped'] as const)('checks an unknown save before retrying when the revision is %s', async (state) => {
  const wrapper = await open('edit')
  const input = wrapper.get<HTMLInputElement>('input[data-editor]')
  const save = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true }))
  api.saveDraft.mutate.mockRejectedValueOnce(new Error('timeout'))
  await input.setValue('B')
  save()
  await flushPromises()
  save()
  expect(api.saveDraft.mutate).toHaveBeenCalledOnce()
  if (state !== 'unchanged') {
    api.versions.query.mockResolvedValueOnce([{ id: '2', version: 2, live: true },
      { id: '3', revision: 5, base_id: '2', source: state === 'skipped' ? 'B' : '第三方' }])
  }
  window.dispatchEvent(new Event('online'))
  await flushPromises()
  expect(input.element.value).toBe('B')
  if (state !== 'unchanged') {
    save()
    expect(api.saveDraft.mutate).toHaveBeenCalledOnce()
    await wrapper.get('[aria-label="采用最新修订号并保留本地文本"]').trigger('click')
  }
  api.saveDraft.mutate.mockResolvedValueOnce({ id: '3', revision: 6 })
  save()
  await flushPromises()
  expect(api.saveDraft.mutate).toHaveBeenCalledTimes(2)
  expect(api.saveDraft.mutate).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'B', revision: state === 'unchanged' ? 3 : 5 }))
})

it('sends the pagehide release before a pending renewal completes and ignores its late receipt', async () => {
  const wrapper = await open('edit')
  const input = wrapper.get<HTMLInputElement>('input[data-editor]')
  const renewal = Promise.withResolvers<unknown>()
  api.editLease.mutate.mockReturnValueOnce(renewal.promise).mockResolvedValueOnce({ owned: false, epoch: 1 })
  const refresh = sync.subscribe.mock.calls.find(([resource]) => resource === 'content_draft:legal/v1.opaque')![1]
  const pending = refresh()
  await flushPromises()
  expect(api.editLease.mutate).toHaveBeenCalledTimes(2)
  window.dispatchEvent(new Event('pagehide'))
  await flushPromises()
  expect(api.editLease.mutate.mock.calls.map(([request]) => request.release)).toEqual([false, false, true])
  expect(api.editLease.mutate.mock.calls[1]![0]).toMatchObject({ renew_epoch: 1 })
  expect(api.editLease.mutate.mock.calls[2]![0]).toEqual({ ... api.editLease.mutate.mock.calls[0]![0], release: true })
  // Another tab acquired the lease while this page was hidden.
  api.editLease.mutate.mockResolvedValueOnce({ owned: false, epoch: 2 })
  document.dispatchEvent(new Event('visibilitychange'))
  await flushPromises()
  expect(api.editLease.mutate).toHaveBeenCalledTimes(4)
  expect(api.editLease.mutate.mock.calls[3]![0]).not.toHaveProperty('renew_epoch')
  renewal.resolve({ owned: true, epoch: 1 })
  await pending
  await flushPromises()
  expect(input.element.readOnly).toBe(true)
})

it('serializes a late release with a fast return and ignores duplicate pagehide', async () => {
  const wrapper = await open('edit')
  const pending = Promise.withResolvers<unknown>()
  api.editLease.mutate.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ owned: false, epoch: 2 })
  window.dispatchEvent(new Event('pagehide'))
  window.dispatchEvent(new Event('pagehide'))
  await flushPromises()
  document.dispatchEvent(new Event('visibilitychange'))
  await flushPromises()
  expect(api.editLease.mutate).toHaveBeenCalledTimes(2)
  expect(wrapper.get<HTMLInputElement>('input[data-editor]').element.readOnly).toBe(true)
  pending.resolve({ owned: false, epoch: 1 })
  await flushPromises()
  expect(api.editLease.mutate.mock.calls.map(([request]) => request.release)).toEqual([false, true, false])
  expect(wrapper.get<HTMLInputElement>('input[data-editor]').element.readOnly).toBe(true)
})

it('invalidates the publication preview if text changes during an in-flight renewal', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  try {
    const { wrapper } = await prepare_publication()
    const pending = Promise.withResolvers<unknown>()
    api.editLease.mutate.mockReturnValueOnce(pending.promise)
    await vi.advanceTimersByTimeAsync(keepaliveIntervalMs)
    await wrapper.get('aside form').trigger('submit')
    await flushPromises()
    expect(api.editLease.mutate).toHaveBeenLastCalledWith(expect.objectContaining({ release: false }))
    await wrapper.get('input[data-editor]').setValue('新输入')
    pending.resolve({ owned: true, epoch: 1 })
    await flushPromises()
    expect(api.publish.mutate).not.toHaveBeenCalled()
  }
  finally {
    vi.useRealTimers()
  }
})

it('saves the latest source during continuous typing and renews on the shared keepalive interval', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
  try {
    const wrapper = await open('edit')
    const input = wrapper.get('input[data-editor]')
    api.saveDraft.mutate.mockImplementation(async ({ revision }) => ({ id: '3', revision: revision + 1 }))
    await input.setValue('第一稿')
    await vi.advanceTimersByTimeAsync(0)
    for (let i = 1; i <= 4; i ++) {
      await input.setValue(String(i))
      await vi.advanceTimersByTimeAsync(saveThrottleMs / 4)
    }
    expect(api.saveDraft.mutate.mock.calls.map(([request]) => request.source)).toEqual(['第一稿', '4'])
    await vi.advanceTimersByTimeAsync(keepaliveIntervalMs - saveThrottleMs - 1)
    expect(api.editLease.mutate).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    expect(api.editLease.mutate).toHaveBeenCalledTimes(2)
    expect(api.saveDraft.mutate).toHaveBeenCalledTimes(2)
  }
  finally {
    vi.useRealTimers()
  }
})

it('suppresses rejected input and resumes after repair', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
  try {
    const wrapper = await open('edit')
    const input = wrapper.get('input[data-editor]')
    api.saveDraft.mutate.mockRejectedValueOnce({ status: 422 })
    await input.setValue('被拒绝的输入')
    await vi.advanceTimersByTimeAsync(0)
    expect(api.saveDraft.mutate).toHaveBeenCalledOnce()
    expect(toast_error).toHaveBeenCalledWith({ status: 422 })
    window.dispatchEvent(new Event('online'))
    await flushPromises()
    await vi.advanceTimersByTimeAsync(saveThrottleMs * 2)
    expect(api.saveDraft.mutate).toHaveBeenCalledOnce()
    api.saveDraft.mutate.mockResolvedValueOnce({ id: '3', revision: 4 })
    await input.setValue('修复')
    await vi.advanceTimersByTimeAsync(saveThrottleMs)
    expect(api.saveDraft.mutate).toHaveBeenCalledTimes(2)
  }
  finally {
    vi.useRealTimers()
  }
})

it('ignores an old receipt when the same target is reopened by another account', async () => {
  const wrapper = await open('edit')
  const pending = Promise.withResolvers<unknown>()
  api.saveDraft.mutate.mockReturnValueOnce(pending.promise)
  await wrapper.get('input[data-editor]').setValue('旧账号')
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true }))
  try {
    const first = api.editLease.mutate.mock.calls[0]![0]
    viewer.value = { ... viewer.value, id: 8 }
    await flushPromises()
    const second = api.editLease.mutate.mock.lastCall![0]
    expect(second.page_id).not.toBe(first.page_id)
    expect(second.token).not.toBe(first.token)
    pending.resolve({ id: '3', revision: 55 })
    await flushPromises()
    expect(wrapper.get<HTMLInputElement>('input[data-editor]').element.value).toBe('本地正文')
    api.saveDraft.mutate.mockResolvedValueOnce({ id: '3', revision: 4 })
    await wrapper.get('input[data-editor]').setValue('新账号')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true }))
    await flushPromises()
    expect(api.saveDraft.mutate).toHaveBeenLastCalledWith(expect.objectContaining({ source: '新账号', revision: 3 }))
  }
  finally {
    viewer.value = { ... viewer.value, id: 7 }
    await flushPromises()
  }
})

it('returns to the same detail page as the back button after discarding local and saved edits', async () => {
  const wrapper = await open('edit')
  const back = wrapper.get('[aria-label="返回协议详情"]').attributes('href')
  expect(back).toBe('/legal/privacy')
  const push = vi.spyOn(wrapper.vm.$router, 'push').mockResolvedValue(undefined)
  await wrapper.get('input[data-editor]').setValue('舍弃本地修改')
  api.discardDraft.mutate.mockResolvedValueOnce(undefined)
  await wrapper.get('[aria-label="舍弃草稿"]').trigger('click')
  await confirm_require.mock.calls[0]![2]()
  expect(push).toHaveBeenCalledExactlyOnceWith(back)
  expect(api.saveDraft.mutate).not.toHaveBeenCalled()
})

it('reloads the editor after discard if navigation is blocked', async () => {
  const wrapper = await open('edit')
  vi.spyOn(wrapper.vm.$router, 'push').mockRejectedValueOnce(new Error('navigation blocked'))
  const held = api.editLease.mutate.mock.calls[0]![0]
  let released = false
  api.editLease.mutate.mockImplementation(async ({ page_id, token, release }) => {
    const same = page_id === held.page_id && token === held.token
    if (same && release)
      released = true
    return { owned: ! release && (same || released), epoch: released ? 2 : 1 }
  })
  try {
    api.versions.query.mockResolvedValue([{ id: '2', version: 2, revision: 2, live: true }])
    api.authoredSource.query.mockResolvedValue('current')
    api.discardDraft.mutate.mockResolvedValueOnce(undefined)
    await wrapper.get('[aria-label="舍弃草稿"]').trigger('click')
    await confirm_require.mock.calls[0]![2]()
    await flushPromises()
    expect(api.discardDraft.mutate).toHaveBeenCalledTimes(1)
    expect(wrapper.get<HTMLInputElement>('input[data-editor]').element.value).toBe('current')
    expect(wrapper.get<HTMLInputElement>('input[data-editor]').element.readOnly).toBe(false)
  }
  finally {
    api.editLease.mutate.mockResolvedValue({ owned: true, epoch: 1 })
  }
})

it('does not accept a skipped revision as the receipt for the very first save', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
  try {
    const live = { id: '2', version: 2, revision: 2, live: true }
    api.versions.query.mockResolvedValueOnce([live]).mockResolvedValueOnce([live])
    api.authoredSource.query.mockResolvedValue('A')
    const wrapper = await open('edit')
    const input = wrapper.get<HTMLInputElement>('input[data-editor]')
    expect(input.element.value).toBe('A')
    const pending = Promise.withResolvers<unknown>()
    api.saveDraft.mutate.mockReturnValueOnce(pending.promise)
    await input.setValue('B')
    ctrlS()
    expect(api.saveDraft.mutate).toHaveBeenLastCalledWith(expect.objectContaining({ draft_id: null, revision: 0, source: 'B' }))
    await input.setValue('C')
    pending.reject(new Error('timeout'))
    await flushPromises()
    api.versions.query.mockResolvedValueOnce([live, { id: '4', revision: 5, base_id: '2', source: 'B' }])
    api.editLease.mutate.mockResolvedValueOnce({ owned: true, epoch: 3 })
    window.dispatchEvent(new Event('online'))
    await flushPromises()
    expect(input.element.value).toBe('C')
    api.saveDraft.mutate.mockResolvedValueOnce({ id: '4', revision: 6 })
    await vi.advanceTimersByTimeAsync(saveThrottleMs)
    expect(api.saveDraft.mutate.mock.calls.map(([v]) => [v.source, v.draft_id, v.revision])).toEqual([['B', null, 0]])
    expect(wrapper.find('[aria-label="采用最新修订号并保留本地文本"]').exists()).toBe(true)
  }
  finally {
    vi.useRealTimers()
  }
})

it('accepts the exact first revision after a cancelled version and catches up to C', async () => {
  const history = [{ id: '5', version: 3, revision: 7, cancelled: true }, { id: '2', version: 2, revision: 2, live: true }]
  api.versions.query.mockResolvedValueOnce(history).mockResolvedValueOnce(history)
  api.authoredSource.query.mockResolvedValueOnce('A')
  const wrapper = await open('edit')
  const input = wrapper.get('input[data-editor]')
  const pending = Promise.withResolvers<unknown>()
  api.saveDraft.mutate.mockReturnValueOnce(pending.promise)
  await input.setValue('B')
  ctrlS()
  await input.setValue('C')
  pending.reject(new Error('timeout'))
  await flushPromises()
  api.versions.query.mockResolvedValueOnce([... history, { id: '6', revision: 8, base_id: '2', source: 'B' }])
  window.dispatchEvent(new Event('online'))
  await flushPromises()
  api.saveDraft.mutate.mockResolvedValueOnce({ id: '6', revision: 9 })
  ctrlS()
  await flushPromises()
  expect(api.saveDraft.mutate).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'C', draft_id: '6', revision: 8 }))
})

it('does not let a heartbeat started before a save failure bypass version reconciliation', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
  try {
    const wrapper = await open('edit')
    const input = wrapper.get<HTMLInputElement>('input[data-editor]')
    const renewal = Promise.withResolvers<unknown>()
    api.editLease.mutate.mockReturnValueOnce(renewal.promise)
    await vi.advanceTimersByTimeAsync(keepaliveIntervalMs)
    expect(api.editLease.mutate).toHaveBeenCalledTimes(2)
    api.versions.query.mockClear()
    api.saveDraft.mutate.mockRejectedValueOnce(new Error('timeout'))
    await input.setValue('B')
    ctrlS()
    await flushPromises()
    expect(input.element.readOnly).toBe(true)
    api.versions.query.mockResolvedValue([{ id: '2', version: 2, live: true }, { id: '3', revision: 4, base_id: '2', source: 'B' }])
    api.saveDraft.mutate.mockRejectedValueOnce({ status: 409 })
    renewal.resolve({ owned: true, epoch: 1 })
    await flushPromises()
    await vi.advanceTimersByTimeAsync(saveThrottleMs)
    const retry = api.saveDraft.mutate.mock.invocationCallOrder[1]
    if (retry !== undefined)
      expect(api.versions.query.mock.invocationCallOrder[0] ?? Infinity).toBeLessThan(retry)
    expect(api.saveDraft.mutate).toHaveBeenCalledOnce()
    ctrlS()
    expect(api.saveDraft.mutate).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(keepaliveIntervalMs)
    expect(api.versions.query).toHaveBeenCalledOnce()
    expect(input.element.readOnly).toBe(false)
    expect(api.saveDraft.mutate).toHaveBeenCalledOnce()
  }
  finally {
    vi.useRealTimers()
  }
})

it.each([
  { previous: null, observed: '1', conflict: true },
  { previous: '2', observed: '1', conflict: true },
  { previous: null, observed: null, conflict: false },
  { previous: '1', observed: '1', conflict: false },
])('checks existing draft attribution after a lost ordinary save ($previous -> $observed)', async ({ previous, observed, conflict }) => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
  try {
    const history = [
      { id: '2', version: 2, live: true, revision: 2, source: 'A' },
      { id: '1', version: 1, live: true, revision: 1, source: 'B' },
    ]
    const draft = { id: '3', version: null, revision: 3, source: 'A', base_id: '2', restored_id: previous }
    const initial = [... history, draft]
    api.versions.query.mockResolvedValueOnce(initial).mockResolvedValueOnce(initial)
    const wrapper = await open('edit')
    const input = wrapper.get<HTMLInputElement>('input[data-editor]')
    expect(input.element.value).toBe('A')
    const lost = Promise.withResolvers<unknown>()
    api.saveDraft.mutate.mockReturnValueOnce(lost.promise)
    await input.setValue('B')
    ctrlS()
    expect(api.saveDraft.mutate.mock.calls[0]![0]).toMatchObject({ draft_id: '3', revision: 3, source: 'B' })
    expect(api.saveDraft.mutate.mock.calls[0]![0].restored_from).toBeUndefined()
    await input.setValue('C')
    lost.reject(new Error('timeout'))
    await flushPromises()
    api.versions.query.mockResolvedValueOnce([... history, { ... draft, revision: 4, source: 'B', restored_id: observed }])
    api.editLease.mutate.mockResolvedValueOnce({ owned: true, epoch: 3 })
    window.dispatchEvent(new Event('online'))
    await flushPromises()
    expect(input.element.value).toBe('C')
    api.saveDraft.mutate.mockResolvedValueOnce({ id: '3', revision: 5 })
    await vi.advanceTimersByTimeAsync(saveThrottleMs)
    expect({
      writes: api.saveDraft.mutate.mock.calls.map(([v]) => [v.source, v.revision]),
      merge: wrapper.find('[aria-label="采用最新修订号并保留本地文本"]').exists(),
    }).toEqual({
      writes: conflict ? [['B', 3]] : [['B', 3], ['C', 4]],
      merge: conflict,
    })
  }
  finally {
    vi.useRealTimers()
  }
})

it.each([
  { observed: '1', conflict: false },
  { observed: null, conflict: true },
])('uses the confirmed restore before any list refresh (read back $observed)', async ({ observed, conflict }) => {
  const intent = useState<RestoreIntent | null>('policy-restore-intent')
  intent.value = { actor: 7, key: 'privacy', id: '1', draft_id: '3', revision: 3, base_id: '2' }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  try {
    api.authoredSource.query.mockResolvedValueOnce('恢复正文')
    api.saveDraft.mutate.mockResolvedValueOnce({ id: '3', revision: 4 })
    const wrapper = await open('edit')
    const input = wrapper.get<HTMLInputElement>('input[data-editor]')
    expect(input.element.value).toBe('恢复正文')
    const reads = api.versions.query.mock.calls.length
    await vi.advanceTimersByTimeAsync(0)
    expect(api.saveDraft.mutate).toHaveBeenCalledOnce()
    expect(api.saveDraft.mutate.mock.calls[0]![0]).toMatchObject({ restored_from: '1', revision: 3 })
    const lost = Promise.withResolvers<unknown>()
    api.saveDraft.mutate.mockReturnValueOnce(lost.promise)
    await input.setValue('B')
    ctrlS()
    expect(api.versions.query).toHaveBeenCalledTimes(reads)
    expect(api.saveDraft.mutate.mock.calls[1]![0]).toMatchObject({ source: 'B', revision: 4 })
    expect(api.saveDraft.mutate.mock.calls[1]![0].restored_from).toBeUndefined()
    await input.setValue('C')
    lost.reject(new Error('timeout'))
    await flushPromises()
    api.versions.query.mockResolvedValueOnce([
      { id: '2', version: 2, live: true },
      { id: '3', revision: 5, source: 'B', base_id: '2', restored_id: observed },
    ])
    window.dispatchEvent(new Event('online'))
    await flushPromises()
    expect(input.element.value).toBe('C')
    const merge = wrapper.find('[aria-label="采用最新修订号并保留本地文本"]')
    expect(merge.exists()).toBe(conflict)
    api.saveDraft.mutate.mockResolvedValueOnce({ id: '3', revision: 6 })
    if (conflict) {
      ctrlS()
      expect(api.saveDraft.mutate).toHaveBeenCalledTimes(2)
      await merge.trigger('click')
    }
    ctrlS()
    await flushPromises()
    expect(api.saveDraft.mutate.mock.calls[2]![0]).toMatchObject({ source: 'C', revision: 5 })
    expect(api.saveDraft.mutate.mock.calls[2]![0].restored_from).toBeUndefined()
  }
  finally {
    vi.useRealTimers()
    intent.value = null
  }
})

for (const scenario of ['clean', 'merge', 'lost restore', 'deleted draft']) {
  it.each([true, false])(`uses the correct baseline after ${scenario} (same origin %s)`, async (same) => {
    const intent = useState<RestoreIntent | null>('policy-restore-intent')
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
    try {
      const history = [
        { id: '2', version: 2, live: true, revision: 2, source: 'A' },
        { id: '1', version: 1, live: true, revision: 1, source: 'D' },
      ]
      const draft = { id: '3', version: null, revision: 3, source: 'A', base_id: '2', restored_id: '2' }
      const initial = [... history, draft]
      api.versions.query.mockResolvedValueOnce(initial).mockResolvedValueOnce(initial)
      if (scenario === 'lost restore') {
        intent.value = { actor: 7, key: 'privacy', id: '1', draft_id: '3', revision: 3, base_id: '2' }
        api.authoredSource.query.mockResolvedValueOnce('D')
      }
      const wrapper = await open('edit')
      const input = wrapper.get<HTMLInputElement>('input[data-editor]')
      const merge = () => wrapper.find('[aria-label="采用最新修订号并保留本地文本"]')
      const refresh = async (rows: unknown[]) => {
        api.versions.query.mockResolvedValueOnce(rows)
        window.dispatchEvent(new Event('online'))
        await flushPromises()
      }
      if (scenario === 'lost restore') {
        expect(input.element.value).toBe('D')
        api.saveDraft.mutate.mockRejectedValueOnce(new Error('timeout'))
        ctrlS()
        await flushPromises()
        expect(api.saveDraft.mutate.mock.calls[0]![0].restored_from).toBe('1')
      }
      if (scenario === 'merge')
        await input.setValue('unsaved')
      const removed = scenario === 'deleted draft'
      if (removed)
        api.authoredSource.query.mockResolvedValueOnce('A')
      await refresh(removed ? history : [... history, { ... draft, revision: 4, source: 'D', restored_id: '1' }])
      if (scenario === 'merge') {
        expect(input.element.value).toBe('unsaved')
        await merge().trigger('click')
      }
      else {
        expect(input.element.value).toBe(removed ? 'A' : 'D')
      }
      expect(merge().exists()).toBe(false)
      api.saveDraft.mutate.mockClear()
      const lost = Promise.withResolvers<unknown>()
      api.saveDraft.mutate.mockReturnValueOnce(lost.promise)
      await input.setValue('B')
      ctrlS()
      expect(api.saveDraft.mutate.mock.calls[0]![0]).toMatchObject({ draft_id: removed ? null : '3', revision: removed ? 0 : 4, source: 'B' })
      expect(api.saveDraft.mutate.mock.calls[0]![0].restored_from).toBeUndefined()
      await input.setValue('C')
      lost.reject(new Error('timeout'))
      await flushPromises()
      const id = removed ? '4' : '3'
      const revision = removed ? 3 : 5
      const expected = removed ? null : '1'
      await refresh([... history, { ... draft, id, revision, source: 'B', restored_id: same ? expected : '2' }])
      expect(input.element.value).toBe('C')
      api.saveDraft.mutate.mockResolvedValueOnce({ id, revision: revision + 1 })
      await vi.advanceTimersByTimeAsync(saveThrottleMs)
      expect(merge().exists()).toBe(! same)
      expect(api.saveDraft.mutate).toHaveBeenCalledTimes(same ? 2 : 1)
      if (same) {
        expect(api.saveDraft.mutate.mock.calls[1]![0]).toMatchObject({ source: 'C', draft_id: id, revision })
        expect(api.saveDraft.mutate.mock.calls[1]![0].restored_from).toBeUndefined()
      }
    }
    finally {
      intent.value = null
      vi.useRealTimers()
    }
  })
}
