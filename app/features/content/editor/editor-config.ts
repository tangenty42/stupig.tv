import type { ContentKind } from '@shared/content/kinds'
import type { InjectionKey, Ref } from 'vue'
import type { useAttachmentPanel } from '../attachments/panel'
import { content_kinds } from '@shared/content/kinds'
import { computed, inject, provide } from 'vue'

export function editor_config(kind: ContentKind) {
  const { name, privateContent } = content_kinds[kind]
  return {
    kind,
    restoreView: true,
    ... content_kinds[kind],
    editorLabel: `${name} STML 编辑器`,
    diagnosticsLabel: `${name}诊断`,
    previewFailed: `${name}预览失败，请修正编辑器中的错误`,
    previewEmpty: '暂无可预览内容',
    attachmentHint: `发布${name}后即可上传附件`,
    modes: [
      { label: '编辑', value: 'edit', icon: 'lucide:pencil' },
      ... (privateContent
        ? [
            { label: '天子上朝', value: 'private', icon: 'lucide:eye' },
            { label: '微服私访', value: 'public', icon: 'lucide:eye-off' },
          ]
        : [{ label: '预览', value: 'public', icon: 'lucide:eye' }]),
    ],
  }
}

const configKey: InjectionKey<Readonly<Ref<ReturnType<typeof editor_config>>>> = Symbol('editor-config')

export function provideEditorConfig(kind: () => ContentKind) {
  const config = computed(() => editor_config(kind()))
  provide(configKey, config)
  return config
}

export function useEditorConfig(fallback: ContentKind) {
  return inject(configKey, () => computed(() => editor_config(fallback)), true)
}

export function attachment_completion_failure(catalog?: ReturnType<typeof useAttachmentPanel>['catalog']) {
  if (catalog?.active && catalog.error.value && ! catalog.loading.value)
    return catalog.data.value === null ? 'load' : 'refresh'
}
