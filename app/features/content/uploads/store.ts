import type { ContentAttachmentWorkspace, ContentStoryAttachment } from '@shared/types/content'
import type { ContentUploadReservation, ContentUploadSession } from '@shared/types/content-upload'
import type { LoginUser } from '~/composables/useAuth'
import { has_permission } from '@shared/permissions'
import { settings } from '@shared/settings'
import { defineStore } from 'pinia'
import { register_update_uploads } from '../../app-update/work'
import { accept_attachment_snapshot } from '../attachments/model'
import { createContentUploadAdmission } from './admission'
import { createContentUploadResource } from './resource'
import { create_upload_runtime } from './runtime'

/** Durable state comes from the API; File and SDK drivers remain client-only closures. */
export function useContentUploadsStore(scope: number) {
  return defineStore(`content-uploads:${scope}`, () => {
    const { content } = useApi()
    const user = useCookie<LoginUser | null>(settings.app.auth.cookie.userName)
    const identity_key = computed(() => `${user.value?.id ?? 'anonymous'}:${has_permission(user.value, 'content_access', 'full')}:${has_permission(user.value, 'content_access', 'private_read')}`)
    const resource = createContentUploadResource(scope)
    const workspace = useState<ContentAttachmentWorkspace | null>(`content_attachment_workspace:${scope}`, () => null)
    const sessions = computed(() => resource.state.value.sessions)
    const enabled = computed(() => resource.state.value.enabled)
    // Whether the upload session list has been read; not an awaitable `ready`.
    const loaded = computed(() => resource.state.value.loaded)
    const reservations = computed(() => {
      const own = new Map(sessions.value.map(session => [session.id, session]))
      const all = new Map(resource.state.value.reservations.filter(item => ! resource.removed.has(item.id) && ! own.has(item.id)).map(item => [item.id, item]))
      for (const session of sessions.value) {
        if (! ['completed', 'cancelled', 'expired', 'failed'].includes(session.status))
          all.set(session.id, { id: session.id, path: session.path, parent_id: session.parent_id, source_id: session.source_id, replacement_id: session.replacement_id })
      }
      return [... all.values()]
    })
    const landed = new Map<string, (attachment: ContentStoryAttachment) => void>()
    const runtime = create_upload_runtime(scope, () => user.value?.id ?? null, content, resource, (id, attachment) => {
      const callback = landed.get(id)
      landed.delete(id)
      if (attachment)
        callback?.(attachment)
    }, (incoming) => {
      workspace.value = accept_attachment_snapshot(workspace.value, incoming)
    }, () => nextTick())
    const { progress, errors, active, queued, finalizing, resume, pause, cancel, has_file } = runtime
    let generation = 0
    const snapshot_epoch = () => generation
    const admission = createContentUploadAdmission(scope, {
      snapshot_epoch,
      begin_upload_batch: content.begin_upload_batch,
      async attach(session, entry) {
        resource.update(session)
        queued.add(session.id)
        if (entry.on_landed)
          landed.set(session.id, entry.on_landed)
        await runtime.attach(session.id, entry.file, entry.handle)
      },
      is_paused: id => runtime.paused.has(id),
      resume,
    })
    const { preparations, can_cancel_preparation, cancel_preparation, resolution, privacy_confirmation, admission_error, admitting, submit, dismiss_resolution, confirm_privacy, dismiss_privacy, start } = admission
    const busy = computed(() => admitting.value || active.size > 0)
    function apply_list(value: { enabled: boolean, sessions: ContentUploadSession[], reservations?: ContentUploadReservation[] }, epoch = generation) {
      if (epoch !== generation)
        return
      for (const session of resource.merge(value))
        void runtime.reconcile(session.id)
      for (const session of resource.state.value.sessions)
        runtime.observe_finalization(session)
    }
    function reset() {
      generation ++
      admission.reset()
      runtime.reset()
      resource.reset()
      landed.clear()
    }
    // Pinia's own effect scope survives the component that first created it.
    watch(identity_key, reset, { flush: 'sync' })
    register_update_uploads({
      blocked() {
        if (admitting.value || finalizing.size)
          return '附件正在受理或收尾。请稍后重试刷新'
        if (admission_error.value && preparations.value.length)
          return '上传结果尚未确认。请先在附件列表处理，再刷新'
      },
      pause() {
        for (const id of new Set([... active, ... queued]))
          pause(id)
      },
    })
    return { identity_key, snapshot_epoch, enabled, loaded, sessions, reservations, progress, errors, active, queued, finalizing, preparations, can_cancel_preparation, cancel_preparation, busy, resolution, privacy_confirmation, admission_error, admitting, submit, dismiss_resolution, confirm_privacy, dismiss_privacy, has_file, apply_list, start, resume, pause, cancel, reset }
  })()
}
