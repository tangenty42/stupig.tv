import type { ErrorPolicy, PrivacyConfirmation, WorkspaceIssue } from '@shared/content-workspace'
import type { UploadBatch } from '@shared/content/attachments/upload'
import type { ContentAttachment } from '@shared/types/content'
import type { ContentUploadSession } from '@shared/types/content-upload'
import type { AttachmentUploadPick } from './picks'
import type { useApi } from '~/composables/useApi'
import { apply_resolution_choices, error_policy_schema } from '@shared/content-workspace'
import { normalized_attachment_extension, processable_image_mime } from '@shared/content/attachment-path'
import { image_upload_error } from '@shared/content/attachments/image-upload'
import { upload_content_mime } from '@shared/content/attachments/upload'
import { settings } from '@shared/settings'
import { is_client_error } from '~/composables/useApi'
import { random_uuid } from '~/utils/random'
import { image_upload_size } from './image-upload'
import { upload_file_read_error } from './picks'

export interface UploadEntry extends AttachmentUploadPick {
  destination_id?: number
  image_mode?: UploadBatch['entries'][number]['image_mode']
  image_input_basis?: 'display' | 'original'
  save_as_redaction?: true
  purpose?: 'create' | 'replace'
  access?: 'public' | 'private'
  source?: { id: number, version: string }
  on_landed?: (attachment: ContentAttachment) => void
}

export interface UploadPreparation {
  id: string
  path: string
  size: number
  loaded: number
  phase: 'waiting' | 'admitting' | 'failed'
  error?: string
  session_id?: string
  purpose?: UploadEntry['purpose']
  image_overwrite?: true
  image_save_as?: true
  source_id?: number
}

interface AdmissionOptions {
  begin_upload_batch: ReturnType<typeof useApi>['content']['begin_upload_batch']
  snapshot_epoch: () => number
  attach: (session: ContentUploadSession, entry: UploadEntry) => Promise<void>
  is_paused: (id: string) => boolean
  resume: (id: string) => Promise<boolean>
}

/** One selection's preparation and admission; identity epochs belong to the owning store. */
export function createContentUploadAdmission(scope: number, options: AdmissionOptions) {
  const preparations = ref<UploadPreparation[]>([])
  const can_cancel_preparation = computed(() => preparations.value.length > 0 && ! preparations.value.some(item => item.phase === 'admitting'))
  const resolution = ref<{ items: WorkspaceIssue[], valid_count: number } | null>(null)
  const privacy_confirmation = ref<PrivacyConfirmation | null>(null)
  const admission_error = ref('')
  const admitting = ref(false)
  let pending: { input: UploadBatch, entries: UploadEntry[] } | null = null
  let accepting = false
  let preparation_generation = 0
  async function submit(policy?: ErrorPolicy) {
    if (! pending || admitting.value)
      return
    if (policy && resolution.value) {
      pending.input = { ... pending.input, request_id: random_uuid(), on_error: apply_resolution_choices(pending.input.on_error, resolution.value.items, policy) }
    }
    admitting.value = true
    preparations.value = preparations.value.map(item => ({ ... item, phase: 'admitting' }))
    admission_error.value = ''
    const epoch = options.snapshot_epoch()
    let admitted = false
    try {
      const batch = pending
      const result = await options.begin_upload_batch(batch.input)
      if (epoch !== options.snapshot_epoch())
        return
      admitted = true
      for (const accepted of result.accepted) {
        const preparation = preparations.value[accepted.index]
        if (preparation)
          preparation.session_id = accepted.session_id
      }
      for (const accepted of result.accepted) {
        const entry = batch.entries[accepted.index]!
        const session = result.sessions.find(session => session.id === accepted.session_id)!
        await options.attach(session, entry)
        if (epoch !== options.snapshot_epoch())
          return
      }
      resolution.value = null
      privacy_confirmation.value = null
      pending = null
      preparations.value = []
      // Admission of the complete selection precedes every byte transfer.
      const queue = [... result.accepted]
      const worker = async () => {
        while (queue.length) {
          if (epoch !== options.snapshot_epoch())
            break
          const next = queue.shift()!
          if (! options.is_paused(next.session_id))
            await options.resume(next.session_id)
        }
      }
      void Promise.all(Array.from({ length: Math.min(queue.length, settings.app.content.attachment.workspace.parallelUploads) }, worker))
    }
    catch (error) {
      if (epoch !== options.snapshot_epoch())
        return
      const value = error as { code?: string, details?: unknown }
      if (value.code === 'BATCH_REJECTED' && value.details && typeof value.details === 'object' && 'valid_count' in value.details) {
        resolution.value = value.details as { items: WorkspaceIssue[], valid_count: number }
        privacy_confirmation.value = null
      }
      else if (value.code === 'PRIVACY_CONFIRMATION' && value.details) {
        privacy_confirmation.value = value.details as PrivacyConfirmation
        resolution.value = null
      }
      else {
        // A lost reply may already have committed. Retry its receipt, not the previous conflict.
        resolution.value = null
        privacy_confirmation.value = null
        if (! admitted && is_client_error(error)) {
          // Keep the original request available for an explicit retry, but a
          // definitive rejection no longer blocks cancellation or a new batch.
          preparations.value = preparations.value.map(item => ({ ... item, phase: 'failed' }))
          admission_error.value = error instanceof Error && error.message ? error.message : '上传受理失败'
        }
        else {
          admission_error.value = '上传受理结果待确认'
        }
      }
    }
    finally {
      if (epoch === options.snapshot_epoch())
        admitting.value = false
    }
  }
  function dismiss_resolution() {
    if (resolution.value && ! admitting.value) {
      pending = null
      resolution.value = null
      preparations.value = []
    }
  }
  /** 「继续」 approves exactly the listed effects; different effects ask again. */
  function confirm_privacy() {
    if (! pending || ! privacy_confirmation.value || admitting.value)
      return
    pending.input = { ... pending.input, request_id: random_uuid(), privacy_digest: privacy_confirmation.value.digest }
    privacy_confirmation.value = null
    return submit()
  }
  function dismiss_privacy() {
    if (privacy_confirmation.value && ! admitting.value) {
      pending = null
      privacy_confirmation.value = null
      preparations.value = []
    }
  }
  async function start(entries: UploadEntry[], current_id?: number) {
    if (accepting)
      throw new Error('正在处理所选文件，请稍后再试')
    if (pending && ! can_cancel_preparation.value)
      throw new Error('请先处理上一批上传的受理结果')
    if (entries.length > settings.app.content.attachment.workspace.batchLimit)
      throw new Error(`一次最多选择 ${settings.app.content.attachment.workspace.batchLimit} 个文件，请分批上传`)
    if (pending)
      cancel_preparation()
    const run = ++ preparation_generation
    const epoch = options.snapshot_epoch()
    const current = () => epoch === options.snapshot_epoch() && run === preparation_generation
    accepting = true
    try {
      const request_id = random_uuid()
      preparations.value = entries.map((entry, index): UploadPreparation => ({
        id: `${request_id}:${index}`, path: entry.file_name, size: entry.file.size, loaded: 0, phase: 'waiting',
        purpose: entry.purpose, image_overwrite: entry.image_mode === 'overwrite' ? true : undefined,
        image_save_as: entry.image_mode === 'copy' ? true : undefined,
        source_id: entry.source?.id,
      }))
      for (const preparation of preparations.value) {
        if (preparation.size > settings.app.content.attachment.upload.maxSizeMb * 1024 ** 2) {
          preparation.phase = 'failed'
          preparation.error = `文件超过 ${settings.app.content.attachment.upload.maxSizeMb} MiB 上传上限`
          throw new Error(preparation.error)
        }
      }
      let invalid = false
      for (const [index, entry] of entries.entries()) {
        if (! current())
          return
        if (! entry.image_mode && ! processable_image_mime(upload_content_mime({ path: entry.file_name, original_name: entry.file.name, content_type: entry.file.type })))
          continue
        const preparation = preparations.value[index]!
        let message = image_upload_error(entry.file.size)
        if (! message) {
          try {
            const size = await image_upload_size(entry.file)
            if (! current())
              return
            message = image_upload_error(entry.file.size, size)
          }
          catch (error) {
            if (! current())
              return
            message = upload_file_read_error(error)?.message ?? (error instanceof Error ? error.message : '无法检查图片尺寸，请重新选择文件')
          }
        }
        if (message) {
          preparation.phase = 'failed'
          preparation.error = message
          invalid = true
        }
      }
      if (invalid) {
        preparations.value = preparations.value.filter(item => item.phase === 'failed')
        return
      }
      if (current() && entries.length) {
        const prepared: UploadBatch['entries'] = entries.map(entry => ({ path: normalized_attachment_extension(entry.file_name), size: entry.file.size,
          purpose: entry.purpose ?? 'create', access: entry.access ?? 'public', source: entry.source,
          destination_id: entry.destination_id, selection_root: entry.selection_root, image_mode: entry.image_mode, image_input_basis: entry.image_input_basis,
          save_as_redaction: entry.save_as_redaction,
          original_name: entry.file.name, content_type: entry.file.type }))
        pending = { input: { scope_id: scope, current_id, request_id, on_error: error_policy_schema.parse({ by_item: {} }), entries: prepared }, entries }
        await submit()
      }
    }
    finally {
      if (current())
        accepting = false
    }
  }
  function cancel_preparation() {
    if (! can_cancel_preparation.value)
      return
    preparation_generation ++
    accepting = false
    pending = null
    admission_error.value = ''
    preparations.value = []
  }
  // The owner advances its epoch before resetting all three upload owners.
  function reset() {
    preparation_generation ++
    preparations.value = []
    accepting = false
    pending = null
    resolution.value = null
    privacy_confirmation.value = null
    admission_error.value = ''
    admitting.value = false
  }
  return { preparations, can_cancel_preparation, cancel_preparation, resolution, privacy_confirmation, admission_error, admitting, submit, dismiss_resolution, confirm_privacy, dismiss_privacy, start, reset }
}
