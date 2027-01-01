import { mountSuspended } from '@nuxt/test-utils/runtime'
import { expect, it, vi } from 'vitest'
import { useEditorConfig } from '~/features/content/editor/editor-config'
import { editor_status } from '~/features/content/editor/editor-messages'
import EditorWorkspace from './EditorWorkspace.vue'

it.each(['story', 'legal'] as const)('coordinates %s draft actions, publication and reference repair', async (kind) => {
  const exit_fullscreen = vi.fn()
  const state = { dirty: true, writable: true, busy: false, draft: true, published: false }
  const commands = { status: editor_status(state), publish: vi.fn(), refresh: vi.fn(), discard: vi.fn() }
  const wrapper = await mountSuspended(EditorWorkspace, {
    attachTo: document.body,
    props: { kind, entryId: '9007199254740993', commands, header: { title: '标题' }, uploadPicks: vi.fn(), modelValue: '正文' },
    global: { stubs: {
      MyIcon: true, MyDialog: true, MyDivider: true,
      MyContentEntryHeader: { template: '<header><slot name="actions" :text="false" /></header>' },
      MyHeightSection: { template: '<section><slot /></section>' },
      MyContentStmlEditor: {
        props: ['entryId'],
        // A conflicting fallback makes a missing workspace provider observable.
        setup: () => ({ config: useEditorConfig(kind === 'story' ? 'legal' : 'story'), exit_fullscreen }),
        template: '<section :data-kind="config.kind" :data-entry="entryId"><slot name="toolbar-start" /><div class="cm-content" /><input /></section>',
      },
      MyAppUpdateButton: { template: '<button @click="$emit(\'refresh\')">更新</button>' },
    } },
  })
  try {
    const button = (label: string) => wrapper.findAll('button').find(b => b.text() === label)!
    expect(wrapper.get('[data-kind]').attributes('data-kind')).toBe(kind)
    expect(wrapper.get('[data-kind]').attributes('data-entry')).toBe('9007199254740993')
    expect(button('保存草稿')).toBeUndefined()
    expect(commands.publish).not.toHaveBeenCalled()
    await button('首次发布').trigger('click')
    await button('舍弃草稿').trigger('click')
    await button('更新').trigger('click')
    expect(commands.publish).toHaveBeenCalledOnce()
    expect(commands.discard).toHaveBeenCalledOnce()
    expect(commands.refresh).toHaveBeenCalledOnce()
    expect(button('首次发布').attributes('aria-keyshortcuts')).toBe('Control+Alt+P Meta+Alt+P')
    const shortcut = (options: KeyboardEventInit = {}, target: EventTarget = window, altGraph = false) => {
      const event = new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, altKey: true, bubbles: true, cancelable: true, ... options })
      // Happy DOM otherwise reports AltGraph whenever Alt is down.
      vi.spyOn(event, 'getModifierState').mockReturnValue(altGraph)
      target.dispatchEvent(event)
      return event.defaultPrevented
    }
    commands.publish.mockClear()
    exit_fullscreen.mockClear()
    expect(shortcut({ shiftKey: true })).toBe(false)
    expect(shortcut({ isComposing: true })).toBe(false)
    expect(shortcut({ key: 's', altKey: false })).toBe(false)
    expect(shortcut({ key: 'Enter', altKey: false })).toBe(false)
    expect(shortcut({ key: 'Enter', altKey: false, shiftKey: true })).toBe(false)
    expect(shortcut({ altKey: false })).toBe(false)
    expect(shortcut({ ctrlKey: false })).toBe(false)
    expect(shortcut({}, window, true)).toBe(false)
    shortcut({ repeat: true })
    shortcut({}, wrapper.get('input').element)
    expect(commands.publish).not.toHaveBeenCalled()
    expect(shortcut({}, wrapper.get('.cm-content').element)).toBe(true)
    expect(shortcut({ key: 'π', code: 'KeyP', ctrlKey: false, metaKey: true })).toBe(true)
    expect(commands.publish).toHaveBeenCalledTimes(2)
    expect(exit_fullscreen).not.toHaveBeenCalled()
    await wrapper.setProps({ commands: { ... commands, publishing: true } })
    shortcut()
    expect(commands.publish).toHaveBeenCalledTimes(2)
    commands.publish.mockClear()
    await wrapper.setProps({ commands: { ... commands, status: editor_status({ ... state, dirty: false, publishBlocked: true }) } })
    const status = wrapper.get('[role="status"]')
    expect(status.text()).toBe('草稿已保存，尚未发布')
    expect(status.find('button').exists()).toBe(false)
    expect(status.attributes('title')).toBeUndefined()
    expect(wrapper.get('[data-kind]').attributes('data-entry')).toBe('9007199254740993')
    expect(button('保存草稿')).toBeUndefined()
    await button('首次发布').trigger('click')
    shortcut()
    expect(commands.publish).not.toHaveBeenCalled()
    await wrapper.setProps({ commands: { ... commands, status: editor_status({ ... state, writable: false }) } })
    expect(button('舍弃草稿')).toBeUndefined()
    expect(wrapper.get('[role="status"]').text()).toBe('其他页面正在编辑')
  }
  finally {
    wrapper.unmount()
  }
})
