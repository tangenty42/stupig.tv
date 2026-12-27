import type { ImageAttachment } from '@shared/content/attachment-path'
import type { AttachmentStmlItem, FolderStmlMode } from './drag'
import { content_selection_stml } from './drag'

type AcceptStml = (stml: string, items: readonly string[]) => void

export function useAttachmentStml(attachments: () => readonly ImageAttachment[], { carousel, notify_empty_folders = true, nodes }: { carousel: boolean, notify_empty_folders?: boolean, nodes?: () => readonly { path: string, id: number }[] }) {
  const { info } = useMyToast()
  const request = shallowRef<{ selection: readonly AttachmentStmlItem[], accept: AcceptStml, files: readonly ImageAttachment[], ids?: Map<string, number> } | null>(null)
  const stml_pending = computed(() => request.value !== null)
  function finish(selection: readonly AttachmentStmlItem[], accept: AcceptStml, mode: FolderStmlMode, files: readonly ImageAttachment[], ids?: Map<string, number>) {
    const { stml, items, empty_folders } = content_selection_stml(selection, files, mode, carousel, ids)
    if (notify_empty_folders && empty_folders.length) {
      const paths = empty_folders.slice(0, 3).join('、') + (empty_folders.length > 3 ? `等 ${empty_folders.length} 个文件夹` : '')
      info(`没有直属${mode === 'images' ? '图片' : '文件'}：${paths}`)
    }
    if (stml)
      accept(stml, items)
  }
  function request_stml(selection: readonly AttachmentStmlItem[], accept: AcceptStml) {
    const files = attachments()
    const ids = nodes && new Map(nodes().map(node => [node.path, node.id]))
    if (selection.some(item => item.kind === 'folder'))
      request.value = { selection, accept, files, ids }
    else
      finish(selection, accept, 'folder', files, ids)
  }
  function cancel_stml() {
    request.value = null
  }
  function confirm_stml(mode: FolderStmlMode) {
    const current = request.value
    cancel_stml()
    if (current)
      finish(current.selection, current.accept, mode, current.files, current.ids)
  }
  return { stml_pending, request_stml, confirm_stml, cancel_stml }
}
