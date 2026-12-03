import { Compartment, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { definePreset, updatePreset } from '@primeuix/themes'
import Aura from '@primeuix/themes/aura'
import { basicSetup } from 'codemirror'
import Button from 'primevue/button'
import PrimeVue from 'primevue/config'
import Dialog from 'primevue/dialog'
import InputText from 'primevue/inputtext'
import { createApp, h, nextTick, ref } from 'vue'
import { editor_markdown_lang } from '../../../app/features/content/markdown/editor/language'
import { theme_extensions } from '../../../app/features/content/markdown/editor/themes'
import { primevue_preset } from '../../../config/primevue-preset'

export interface CssOfficialProbe {
  ready: boolean
  set_dark: (dark: boolean) => Promise<void>
  set_input_radius: (radius: string) => Promise<void>
  set_button_radius: (radius: string) => Promise<void>
  set_compact: (compact: boolean) => Promise<void>
  set_markdown: (source: string) => void
}

declare global {
  interface Window {
    __CSS_OFFICIAL_API_PROBE__: CssOfficialProbe
  }
}

const visible = ref(false)
const compact = ref(false)
const editor_theme = new Compartment()
const application_theme = document.body.dataset.theme === 'application'
const preset = application_theme
  ? primevue_preset
  : definePreset(Aura, {
      components: {
        inputtext: { root: { borderRadius: '12px' } },
        button: { root: { borderRadius: '12px' } },
      },
    })

const app = createApp({
  render: () => h('main', [
    h(InputText, { id: 'preset-input', modelValue: 'preset' }),
    h(InputText, { id: 'scoped-input', modelValue: 'scoped', dt: { root: { borderRadius: '24px' } } }),
    h(Button, { id: 'preset-button', label: 'preset' }),
    h(Button, {
      id: 'utility-button',
      label: 'utility',
      class: application_theme ? '!p-0 !rounded-none w-[32px]' : 'p-0 rounded-none w-[32px]',
      style: { width: '123px' },
      pt: { label: { class: 'tracking-[1.6px]', style: { fontWeight: '800' } } },
    }),
    h(Button, {
      id: 'variant-button',
      label: 'Variants',
      class: application_theme
        ? '!bg-[#f4f2e9] dark:!bg-[#19252b] hover:!bg-[#dde8ea] !p-0 min-[640px]:!p-[8px]'
        : 'bg-[#f4f2e9] dark:bg-[#19252b] hover:bg-[#dde8ea] p-0 min-[640px]:p-[8px]',
    }),
    h(Button, { id: 'open-dialog', label: 'Open', onClick: () => visible.value = true }),
    h(Dialog, {
      'id': 'probe-dialog',
      'header': 'CSS API probe',
      'visible': visible.value,
      'onUpdate:visible': (value: boolean) => visible.value = value,
      'appendTo': 'body',
      'class': application_theme ? 'w-[256px]' : 'rounded-none w-[256px]',
      'style': { width: '321px' },
      'pt': { content: { 'class': application_theme ? compact.value ? '!p-0' : '!p-[16px]' : compact.value ? 'p-0' : 'p-[16px]', 'data-testid': 'dialog-content' } },
    }, { default: () => 'Teleported content' }),
    h('div', { id: 'project-editor' }),
    h('div', { id: 'conflict-editor' }),
    h('div', { id: 'id-conflict', class: 'text-[#147e3d]' }, 'ID boundary'),
    h('div', { id: 'important-conflict', class: 'text-[#147e3d] importance-probe' }, 'important boundary'),
  ]),
})

app.use(PrimeVue, { theme: { preset, options: { cssLayer: false, darkModeSelector: '.dark' } } })
app.mount('#__nuxt')

const project_editor = new EditorView({
  parent: document.querySelector('#project-editor')!,
  state: EditorState.create({
    doc: '# Heading\n\nText',
    extensions: [basicSetup, editor_markdown_lang, editor_theme.of(theme_extensions('light'))],
  }),
})

const conflict_editor = new EditorView({
  parent: document.querySelector('#conflict-editor')!,
  state: EditorState.create({
    doc: 'Utility versus theme',
    extensions: [
      basicSetup,
      EditorView.theme({ '.cm-content': { color: 'rgb(25, 50, 75)' } }),
      EditorView.contentAttributes.of({ class: application_theme ? '!text-[#147e3d]' : 'text-[#147e3d]' }),
    ],
  }),
})

window.addEventListener('pagehide', () => {
  project_editor.destroy()
  conflict_editor.destroy()
  app.unmount()
}, { once: true })

window.__CSS_OFFICIAL_API_PROBE__ = {
  ready: false,
  set_markdown(source) {
    project_editor.dispatch({ changes: { from: 0, to: project_editor.state.doc.length, insert: source } })
  },
  async set_dark(dark) {
    document.documentElement.classList.toggle('dark', dark)
    project_editor.dispatch({ effects: editor_theme.reconfigure(theme_extensions(dark ? 'dark' : 'light')) })
    await nextTick()
  },
  async set_input_radius(radius) {
    updatePreset({ components: { inputtext: { root: { borderRadius: radius } } } })
    await nextTick()
  },
  async set_button_radius(radius) {
    updatePreset({ components: { button: { root: { borderRadius: radius } } } })
    await nextTick()
  },
  async set_compact(value) {
    compact.value = value
    await nextTick()
  },
}

nextTick(() => window.__CSS_OFFICIAL_API_PROBE__.ready = true)
