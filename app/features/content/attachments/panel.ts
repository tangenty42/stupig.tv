import type { ErrorPolicy, PrivacyConfirmation, WorkspaceCommand, WorkspaceIssue } from '@shared/content-workspace'
import type { ImageSaveMode } from '@shared/content/attachments/upload'
import type { ContentKind } from '@shared/content/kinds'
import type { ContentAttachment } from '@shared/types/content'
import type { UploadEntry } from '../uploads/admission'
import type { WorkspaceAction, WorkspaceCommandFootprint, WorkspaceListRow } from './workspace-model'
import { apply_resolution_choices, error_policy_schema } from '@shared/content-workspace'
import { attachment_folder_of, attachment_has_private_suffix, attachment_path_is_private, attachment_path_join, attachment_redaction_path, normalized_attachment_extension, private_attachment_suffix, split_attachment_editable_name } from '@shared/content/attachment-path'
import { referenced_attachment_keys } from '@shared/content/references/attachment-usage'
import { has_permission } from '@shared/permissions'
import { parseArchive } from '@stupig/stml'
import { referenceOccurrences } from '@stupig/stml/reference-occurrences'
import { h, shallowRef } from 'vue'
import { is_client_error } from '~/composables/useApi'
import { attachment_is_media, attachment_is_restricted } from '~/features/content/attachments/rules'
import { random_uuid } from '~/utils/random'
import { editor_config } from '../editor/editor-config'
import { useContentUploadsStore } from '../uploads/store'
import { useContentUploadSync } from '../uploads/sync'
import { create_upload_completion_context } from './completion'
import { selected_attachment_rows } from './list-interaction'
import { private_attachment_open_denied_message } from './presentation'
import { createAttachmentWorkspace } from './workspace'
import { project_workspace_commands, project_workspace_rows, workspace_capabilities, workspace_command_footprint, workspace_deepest_folder_id, workspace_footprints_overlap, workspace_row_footprint } from './workspace-model'

export interface AttachmentPanelInteraction {
  open_url: (url: string) => void
  save_url: (url: string, name?: string) => void
}

interface AttachmentPanelOptions {
  scope: number
  source?: () => string
  unsaved?: () => boolean
  reference_source?: () => string | null
  projected_reference_paths?: () => readonly string[] | null
  interaction: AttachmentPanelInteraction
  readonly?: boolean
  kind: ContentKind
  on_landed?: (file: ContentAttachment) => void
}

/** One editing-context controller can feed both editor and page attachment panels. */
export function useAttachmentPanel(options: AttachmentPanelOptions) {
  const { scope, interaction, readonly = false, on_landed } = options
  const { content } = useApi()
  const { user } = useAuth()
  const toast = useMyToast()
  if (! Number.isSafeInteger(scope))
    throw new Error('附件空间编号超出支持范围')
  const uploads = useContentUploadsStore(scope)
  const catalog = createAttachmentWorkspace(scope)
  const sync_pending = ! readonly && scope > 0 ? useContentUploadSync(scope) : Promise.resolve()
  const selected = ref(new Set<string>())
  const expanded = ref(new Set<number>())
  const drag = shallowRef<import('./drag-transfer').WorkspaceDrag | null>(null)
  const preview_visible = ref(false)
  const preview_images = ref<string[]>([])
  interface Operation {
    command: WorkspaceCommand
    footprint: WorkspaceCommandFootprint
    pending: boolean
    error: string
    resolution: { items: WorkspaceIssue[], valid_count: number } | null
    privacy: PrivacyConfirmation | null
    selection: Set<string>
  }
  const operations = ref<Operation[]>([])
  const pending = computed(() => operations.value.some(operation => operation.pending))
  const resolution_operation = computed(() => operations.value.find(operation => operation.resolution))
  const resolution = computed(() => resolution_operation.value?.resolution ?? null)
  const resolution_pending = computed(() => resolution_operation.value?.pending ?? false)
  const privacy_operation = computed(() => operations.value.find(operation => operation.privacy))
  const privacy_confirmation = computed(() => privacy_operation.value?.privacy ?? null)
  const privacy_pending = computed(() => privacy_operation.value?.pending ?? false)
  // A dialog stays bound to one receipt while unrelated operations finish.
  const failure = shallowRef<Operation | 'upload'>()
  const failure_visible = ref(false)
  const request_error = computed(() => failure.value && failure.value !== 'upload' ? failure.value.error : '')
  const upload_error = computed(() => failure.value === 'upload' ? uploads.admission_error : '')
  const failure_pending = computed(() => failure.value === 'upload' ? uploads.admitting : !! failure.value?.pending)
  const failure_label = computed(() => {
    if (! failure.value || failure.value === 'upload')
      return ''
    const { command, footprint } = failure.value
    const label = command.operation === 'set_private'
      ? command.private ? '设为机密' : '取消机密'
      : { create_folder: '新建文件夹', rename: '重命名', move: '移动', delete: '删除' }[command.operation]
    const path = footprint.paths[0]?.path
    return label + (path ? `『${path}』` : '') + (footprint.ids.length > 1 ? `等 ${footprint.ids.length} 项` : '')
  })
  function show_failure(target: Operation | 'upload', selected = false) {
    if (! failure_visible.value || (selected && ! failure_pending.value))
      failure.value = target
    failure_visible.value = true
  }
  function next_failure() {
    failure.value = operations.value.find(operation => operation.error) ?? (uploads.admission_error ? 'upload' : undefined)
    if (! failure.value)
      failure_visible.value = false
  }
  watch([() => uploads.admission_error, () => uploads.admitting], ([error, admitting]) => {
    if (error)
      show_failure('upload')
    else if (! admitting && failure.value === 'upload')
      next_failure()
  }, { immediate: true, flush: 'sync' })
  const completion = create_upload_completion_context()
  let generation = 0
  const projected_nodes = computed(() => project_workspace_commands(catalog.data.value?.nodes ?? [], operations.value.filter(operation => operation.pending || operation.error).map(operation => operation.command)))
  const rows = computed(() => project_workspace_rows(projected_nodes.value, readonly ? [] : uploads.sessions, catalog.data.value?.root_id ?? 0, expanded.value, readonly ? [] : uploads.preparations))
  watch(() => uploads.preparations.map(item => ({ key: `preparing:${item.id}`, replacing: item.purpose === 'replace' && item.phase !== 'failed' ? item.source_id : undefined })), (next, previous) => {
    const removed = new Set(previous.filter(item => ! next.some(current => current.key === item.key)).map(item => item.key))
    const hidden = new Set(next.filter(item => item.replacing).map(item => `node:${item.replacing}`))
    for (const key of removed)
      hidden.add(key)
    if ([... selected.value].some(key => hidden.has(key)))
      selected.value = new Set([... selected.value].filter(key => ! hidden.has(key)))
  }, { flush: 'sync' })
  const upload_expansion_ids = computed(() => {
    if (readonly)
      return []
    const nodes = catalog.data.value?.nodes ?? []
    const folder = (id: number | undefined) => nodes.find(node => node.kind === 'folder' && node.id === id)
    const ids = new Set<number>()
    const expand_chain = (id: number | undefined) => {
      let current = folder(id)
      while (current) {
        ids.add(current.id)
        current = folder(current.parent_id)
      }
    }
    for (const preparation of uploads.preparations)
      expand_chain(workspace_deepest_folder_id(preparation.path, nodes))
    for (const session of uploads.sessions) {
      // Unsynced target folders are synthesized in the projection; expanding
      // the deepest existing ancestor keeps the pending rows reachable.
      expand_chain(folder(session.parent_id) ? session.parent_id : workspace_deepest_folder_id(session.path, nodes))
    }
    return [... ids]
  })
  watch(upload_expansion_ids, (ids) => {
    const next = new Set(expanded.value)
    for (const id of ids)
      next.add(id)
    if (next.size !== expanded.value.size)
      expanded.value = next
  }, { immediate: true, flush: 'sync' })
  watch(() => uploads.sessions.map(session => ({ key: `session:${session.id}`, replacing: session.purpose === 'replace' ? session.source_id : undefined })), (next, previous) => {
    const hidden = new Set(next.filter(item => item.replacing).map(item => `node:${item.replacing}`))
    for (const task of previous) {
      if (! next.some(item => item.key === task.key))
        hidden.add(task.key)
    }
    // File and task selections never inherit one another, including cancellation.
    if ([... selected.value].some(key => hidden.has(key)))
      selected.value = new Set([... selected.value].filter(key => ! hidden.has(key)))
  }, { flush: 'sync' })
  const systems = computed(() => catalog.data.value?.nodes?.filter(node => node.system_folder) ?? [])
  const current_id = computed(() => systems.value.find(node => node.system_folder === 'current')?.id)
  const root_id = computed(() => current_id.value ?? catalog.data.value?.root_id ?? 0)
  function expand_systems(previous: number[] = []) {
    const next = new Set(expanded.value)
    for (const node of systems.value) {
      if (! previous.includes(node.id))
        next.add(node.id)
    }
    expanded.value = next
  }
  watch(systems, (_, previous) => expand_systems(previous?.map(node => node.id)), { immediate: true })
  const config = editor_config(options.kind)
  const can_original = computed(() => has_permission(user.value, config.access, config.originalRead))
  const can_private = computed(() => config.privateContent && can_original.value)
  const unsaved = computed(() => options.unsaved?.() ?? true)
  const draft_source = computed(() => options.source?.() ?? '')
  const referenced_paths = computed(() => {
    if (options.projected_reference_paths) {
      const paths = options.projected_reference_paths()
      return paths === null ? null : new Set(paths)
    }
    const source = options.reference_source ? options.reference_source() : draft_source.value
    const workspace = catalog.data.value
    if (source === null || ! workspace)
      return null
    const folders = new Map(workspace.nodes?.filter(node => node.kind === 'folder').map(node => [String(node.id), node.path]))
    const parsed = parseArchive(source, { kind: config.kind, lintFormatting: false })
    return referenced_attachment_keys(referenceOccurrences(source, parsed), workspace.attachments, workspace.folders, undefined, folders)
  })
  const get_delete_impact = (targets: number[]) => content.get_delete_impact({ kind: 'attachment', id: scope, targets })
  const affected_operation = (row: WorkspaceListRow) => operations.value.find(operation => workspace_footprints_overlap(operation.footprint, workspace_row_footprint(row)))
  const failed_operation = (row: WorkspaceListRow) => operations.value.find(operation => operation.error && row.node && operation.footprint.ids.includes(row.node.id))
    ?? operations.value.find(operation => operation.error && workspace_footprints_overlap(operation.footprint, workspace_row_footprint(row)))
  const command_failed = (row: WorkspaceListRow) => !! failed_operation(row)
  function view_failure(row: WorkspaceListRow) {
    if (row.preparation) {
      if (uploads.admission_error && uploads.preparations.some(item => item.id === row.preparation!.id))
        show_failure('upload', true)
      return
    }
    const operation = failed_operation(row)
    if (operation)
      show_failure(operation, true)
  }
  const command_pending = (row: WorkspaceListRow) => operations.value.some(operation => operation.pending && workspace_footprints_overlap(operation.footprint, workspace_row_footprint(row)))
  const command_moving = (row: WorkspaceListRow) => operations.value.some(operation => operation.pending && operation.command.operation === 'move' && row.node && operation.footprint.ids.includes(row.node.id))
  const capabilities = (row: WorkspaceListRow) => {
    const operation = affected_operation(row)
    return workspace_capabilities(row, { readonly, can_private: can_private.value, can_original: can_original.value, pending: !! operation, pending_reason: operation?.pending ? '正在提交操作' : '此项操作结果待处理', nodes: catalog.data.value?.nodes, reservations: uploads.reservations })
  }
  function toggle_folder(row: WorkspaceListRow) {
    if (row.node?.kind !== 'folder')
      return
    const next = new Set(expanded.value)
    if (next.has(row.node.id))
      next.delete(row.node.id)
    else
      next.add(row.node.id)
    expanded.value = next
  }
  const selected_rows = computed(() => selected_attachment_rows(rows.value, selected.value))
  const target = (row: WorkspaceListRow) => ({ id: row.node!.id, version: row.node!.version })
  async function submit_operation(operation: Operation, policy?: ErrorPolicy) {
    if (operation.pending)
      return
    if (policy && operation.resolution)
      operation.command = { ... operation.command, request_id: random_uuid(), on_error: apply_resolution_choices(operation.command.on_error, operation.resolution.items, policy) }
    operation.pending = true
    const epoch = generation
    operation.error = ''
    try {
      const result = await content.execute_workspace_command(operation.command)
      if (epoch !== generation)
        return
      catalog.accept(result.workspace)
      const inherited = result.still_inherited_private?.length ?? 0
      if (inherited)
        toast.info(`已移除自身机密标记，${inherited} 项仍因上级文件夹保持机密`)
      operations.value = operations.value.filter(item => item !== operation)
      selected.value = new Set([... selected.value].filter(key => ! operation.selection.has(key)))
    }
    catch (error) {
      if (epoch !== generation)
        return
      const value = error as { code?: string, details?: unknown }
      if (value.code === 'BATCH_REJECTED' && value.details && typeof value.details === 'object' && 'valid_count' in value.details) {
        operation.resolution = value.details as { items: WorkspaceIssue[], valid_count: number }
        operation.privacy = null
      }
      else if (config.privateContent && value.code === 'PRIVACY_CONFIRMATION' && value.details) {
        operation.privacy = value.details as PrivacyConfirmation
        operation.resolution = null
      }
      else {
        operation.resolution = null
        operation.privacy = null
        if (is_client_error(error)) {
          if (current_id.value !== undefined)
            void catalog.refresh()
          operations.value = operations.value.filter(item => item !== operation)
          toast.error(error instanceof Error ? error.message : '附件操作失败')
        }
        else {
          // An old rejection cannot authorize a new command after this submission
          // may have committed. Only retry its existing receipt until reconciled.
          operation.error = '附件操作结果待确认'
          show_failure(operation)
        }
      }
    }
    finally {
      if (epoch === generation) {
        operation.pending = false
        if (failure.value === operation && ! operation.error)
          next_failure()
      }
    }
  }
  function submit(policy?: ErrorPolicy) {
    const operation = policy ? resolution_operation.value : failure.value
    if (operation && operation !== 'upload')
      return submit_operation(operation, policy)
  }
  const can_execute = (input: WorkspaceAction) => ! operations.value.some(operation => workspace_footprints_overlap(operation.footprint, workspace_command_footprint(input, catalog.data.value?.nodes ?? [])))
  function execute(input: WorkspaceAction) {
    const command = { ... input, current_id: current_id.value, request_id: random_uuid(), scope_id: scope, on_error: error_policy_schema.parse({ by_item: {} }) } as WorkspaceCommand
    const footprint = workspace_command_footprint(command, catalog.data.value?.nodes ?? [])
    const blocked = operations.value.find(operation => workspace_footprints_overlap(operation.footprint, footprint))
    if (blocked) {
      if (blocked.error)
        show_failure(blocked)
      else
        toast.error('此目标仍有操作待完成，请先处理其结果')
      return
    }
    operations.value.push({ command, footprint, pending: false, error: '', resolution: null, privacy: null, selection: new Set([... selected.value].filter(key => footprint.ids.some(id => key === `node:${id}`))) })
    return submit_operation(operations.value[operations.value.length - 1]!)
  }
  function dismiss_resolution() {
    const operation = resolution_operation.value
    if (operation && ! operation.pending)
      operations.value = operations.value.filter(item => item !== operation)
  }
  /** 「继续」 approves exactly the listed effects; different effects ask again. */
  function confirm_privacy() {
    const operation = privacy_operation.value
    if (! operation || operation.pending)
      return
    operation.command = { ... operation.command, request_id: random_uuid(), privacy_digest: operation.privacy!.digest }
    operation.privacy = null
    return submit_operation(operation)
  }
  function dismiss_privacy() {
    const operation = privacy_operation.value
    if (operation && ! operation.pending)
      operations.value = operations.value.filter(item => item !== operation)
  }
  async function start(entries: UploadEntry[], destination_id?: number) {
    if (destination_id !== undefined && destination_id < 0 && destination_id !== current_id.value) {
      toast.error('附件目录已变化，请重新选择文件')
      return
    }
    if (current_id.value !== undefined && destination_id === undefined) {
      entries = entries.map(entry => ({ ... entry, file_name: `current/${entry.file_name}`,
        selection_root: entry.selection_root ? `current/${entry.selection_root}` : undefined }))
    }
    if (! config.privateContent && entries.some(entry => entry.access === 'private' || attachment_path_is_private(entry.file_name))) {
      toast.error('协议附件不支持机密标记，请移除 .good 后缀')
      return
    }
    if (config.attachments === 'versioned' && current_id.value === undefined) {
      toast.error('附件目录尚未加载，请稍后重试')
      return
    }
    const footprint = { ids: entries.flatMap(entry => entry.source ? [entry.source.id] : []), paths: entries.map(entry => ({ path: normalized_attachment_extension(entry.file_name) + (entry.access === 'private' ? '.good' : ''), subtree: false })) }
    const blocked = operations.value.find(operation => workspace_footprints_overlap(operation.footprint, footprint))
    if (blocked) {
      if (blocked.error)
        show_failure(blocked)
      else
        toast.error('上传目标仍有操作待完成，请先处理其结果')
      return
    }
    const epoch = generation
    try {
      const prepared = entries.map(entry => ({ ... entry, destination_id: destination_id === current_id.value ? undefined : destination_id, on_landed: completion.bind((file) => {
        entry.on_landed?.(file)
        if (! entry.source)
          on_landed?.(file)
      }) }))
      if (current_id.value === undefined)
        await uploads.start(prepared)
      else
        await uploads.start(prepared, current_id.value)
    }
    catch (error) {
      if (epoch === generation) {
        if (current_id.value !== undefined)
          void catalog.refresh()
        if (uploads.admission_error)
          show_failure('upload')
        else
          toast.error(error instanceof Error ? error.message : '无法开始上传')
      }
    }
  }
  async function download(row: WorkspaceListRow, role: 'display' | 'original' = 'display') {
    const file = row.node?.attachment
    if (! row.node || ! file?.url || ! capabilities(row).download || (role === 'original' && (! can_original.value || ! file.image?.has_original)))
      return
    const version = new URLSearchParams(file.url.split('?')[1]).get('version')
    if (! version)
      return toast.error('附件不存在或已变化，请刷新后重试')
    const epoch = generation
    try {
      const result = await content.sign_attachment_download({ story_id: scope, file_name: row.path, id: row.node.id, version, role })
      if (epoch === generation)
        interaction.save_url(result.url)
    }
    catch (error) {
      if (epoch === generation)
        toast.error(error instanceof Error ? error.message : '无法下载')
    }
  }
  function preview(row: WorkspaceListRow, variant: 'display' | 'redaction' = 'display') {
    const file = row.node?.attachment
    const cap = capabilities(row)
    const redacted = variant === 'redaction'
    if (! file || (redacted ? ! cap.preview_redacted : ! cap.preview))
      return
    const url = redacted ? file.redacted_url! : file.url!
    preview_images.value = [url]
    preview_visible.value = true
  }
  function open(row: WorkspaceListRow) {
    if (row.node?.kind === 'folder')
      return toggle_folder(row)
    const file = row.node?.attachment
    if (! file)
      return
    if (attachment_is_restricted(file) && ! can_private.value) {
      toast.info(file.has_redacted && file.redacted_url
        ? () => h('div', { class: 'break-words' }, ['你', h('strong', '无权打开此机密附件'), '，但可查看其删减版~'])
        : private_attachment_open_denied_message)
      return
    }
    const cap = capabilities(row)
    if (file.is_image ? ! cap.preview && ! cap.preview_redacted : ! cap.open) {
      toast.info(cap.reasons.open[0] ?? '附件暂不可读取')
      return
    }
    if (file.is_image) {
      preview(row, cap.preview ? 'display' : 'redaction')
    }
    else if (attachment_is_media(file)) {
      interaction.open_url(file.url!)
    }
    else {
      void download(row)
    }
  }
  function replace(row: WorkspaceListRow, file: File, keep_name: boolean) {
    const folder = attachment_folder_of(row.path)
    const marker = attachment_has_private_suffix(row.path) && ! attachment_has_private_suffix(file.name) ? private_attachment_suffix : ''
    const name = keep_name
      ? split_attachment_editable_name(row.path).editable + split_attachment_editable_name(file.name).locked + marker
      : file.name
    const path = normalized_attachment_extension(attachment_path_join(folder, name))
    return start([{ file, file_name: path, purpose: 'replace', source: target(row) }], row.node!.parent_id)
  }
  function edit_image(row: WorkspaceListRow, file: File, mode: ImageSaveMode, name: string, basis: 'display' | 'original') {
    // A 删减版 is a public copy named after its private source (`X.good` → `X`).
    const copy = mode !== 'overwrite'
    const path = mode === 'copy' ? attachment_path_join(attachment_folder_of(row.path), name) : mode === 'redacted' ? attachment_redaction_path(row.path) ?? row.path : row.path
    return start([{ file, file_name: path, purpose: copy ? 'create' : 'replace', source: target(row), image_mode: copy ? 'copy' : 'overwrite',
      image_input_basis: basis, save_as_redaction: mode === 'redacted' ? true : undefined }], row.node!.parent_id)
  }
  watch([() => uploads.identity_key, current_id], () => {
    if (uploads.resolution)
      uploads.dismiss_resolution()
    if (uploads.privacy_confirmation)
      uploads.dismiss_privacy()
    drag.value = null
    generation ++
    completion.reset()
    selected.value = new Set()
    operations.value = []
    failure.value = undefined
    failure_visible.value = false
    preview_visible.value = false
  }, { flush: 'sync' })
  onUnmounted(() => {
    completion.dispose()
    generation ++
    operations.value = []
    failure.value = undefined
  })
  const ready = Promise.all([catalog.ready, sync_pending]).then(() => undefined)
  return { kind: config.kind, ready, catalog, uploads, selected, selected_rows, expanded, drag, preview_visible, preview_images, rows, root_id, expand_systems, current_id, readonly, unsaved, can_original, can_private, draft_source, referenced_paths, get_delete_impact, pending, resolution, request_error, upload_error, failure_label, failure_visible, failure_pending, view_failure,
    resolution_pending, privacy_confirmation, privacy_pending, confirm_privacy, dismiss_privacy, command_failed, command_pending, command_moving, can_execute, target, capabilities, toggle_folder, submit, execute, dismiss_resolution, start, open, preview, download, replace, edit_image }
}
