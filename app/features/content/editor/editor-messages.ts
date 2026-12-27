import type { ReferenceEditorSnapshot } from '@stupig/stml/reference-editor'
import { normalize_stml_line_endings } from '@shared/content/source'
import { editorPosition } from '@stupig/stml/reference-editor'

export function diagnostic_location(snapshot: ReferenceEditorSnapshot | undefined, source: string, offset: number | undefined, message: string) {
  if (offset === undefined || offset > source.length || snapshot?.source !== source || snapshot.problem)
    return
  // The saved source can retain CRLF, while CodeMirror and the reference map use LF.
  const from = editorPosition(snapshot, normalize_stml_line_endings(source.slice(0, offset)).length)
  return { from, line: snapshot.text.slice(0, from).split('\n').length, message }
}

export const editor_messages = {
  acquiring: '正在取得编辑权……',
  occupied: '其他页面正在编辑',
  disconnected: '连接中断',
  processing: '正在处理草稿……',
  pending: '修改待保存……',
  saved: '草稿已保存，尚未发布',
  published: '与已发布版本一致',
  insert_failed: '附件已上传，但自动插入正文失败，请手动插入~',
}

export interface DraftState {
  writable: boolean
  busy: boolean
  dirty: boolean
  draft: boolean
  published: boolean
  requireDraft?: boolean
  acquiring?: boolean
  disconnected?: boolean
  conflict?: boolean
  failed?: boolean
  recovery?: boolean
  inSync?: boolean
  publishBlocked?: boolean
  failure?: string
  progress?: string
}

function presentation(state: DraftState): [string, string] {
  const error = 'lucide:circle-alert'
  const spinner = 'lucide:loader-circle'
  if (state.recovery)
    return ['编辑权已变更，恢复区可用', error]
  if (state.conflict)
    return ['草稿已更新，等待合并', error]
  if (state.disconnected)
    return [state.dirty ? '连接中断，修改尚未保存' : editor_messages.disconnected, error]
  if (state.failure)
    return [state.failure, error]
  if (state.progress || state.acquiring || state.busy)
    return [state.progress ?? (state.acquiring ? editor_messages.acquiring : editor_messages.processing), spinner]
  if (state.inSync && ! state.dirty)
    return ['草稿与云端一致', state.writable ? 'lucide:cloud-check' : 'lucide:lock']
  if (! state.writable)
    return [editor_messages.occupied, 'lucide:lock']
  if (state.failed)
    return ['保存失败，修改尚未保存', error]
  if (state.dirty)
    return [editor_messages.pending, 'lucide:cloud-upload']
  if (! state.draft && ! state.published)
    return ['尚无草稿', 'lucide:file']
  return [state.draft ? editor_messages.saved : editor_messages.published, 'lucide:cloud-check']
}

export function editor_status(state: DraftState) {
  const [label, icon] = presentation(state)
  const active = state.writable && ! state.busy && ! state.acquiring && ! state.conflict && ! state.disconnected
  const ready = active && ! state.publishBlocked
  return {
    label, icon,
    error: icon === 'lucide:circle-alert',
    pending: icon === 'lucide:loader-circle',
    discardable: active && state.draft,
    publishable: ready && (state.draft || state.dirty || (! state.requireDraft && state.published)),
    publishLabel: state.published ? '发布' : '首次发布',
  }
}

export interface EditorCommands {
  status: ReturnType<typeof editor_status>
  discard: (event: Event) => void
  refresh: () => void
  publish?: () => void
  preview?: () => void
  publishing?: boolean
}
