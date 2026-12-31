import type { AppRouter } from '@server/trpc/router'
import type { PermissionGrant } from '@shared/permissions'
import type { ContentAttachmentDownload, ContentStoryBody } from '@shared/types/content'
import type { DraftResult } from '@shared/types/content-draft'
import type { StorageAuditFindingsQuery } from '@shared/types/storage-audit'
import type { inferRouterInputs } from '@trpc/server'
import { draft_source_format, draft_upgrade_message, DraftUpgradeError } from '@shared/content-draft'
import { settings } from '@shared/settings'
import { http_error_status } from '~/utils/error'
import { TrpcApiError } from './useTrpcClient'

type RouterInputs = inferRouterInputs<AppRouter>
type AuthInputs = RouterInputs['auth']
type ProfileInputs = RouterInputs['profile']
type DraftInput<T> = Omit<T, 'source_format'>

function draft_payload<T extends object>(input: T) {
  return { ... input, source_format: draft_source_format } as const
}

export const get_error_status = http_error_status

/**
 * Whether the request itself was rejected — a 4xx the caller's input caused
 * (invalid STML, a name taken meanwhile, a folder that is not empty) rather
 * than a failure on our side. 401 is excluded: the session layer ends the
 * session for it, so a toast would only repeat that.
 */
export function is_client_error(error: unknown) {
  const status = get_error_status(error)
  return typeof status === 'number' && status >= 400 && status < 500 && status !== 401
}

export function useApi() {
  const { call: trpc_call, client: trpc, upload: trpc_upload } = useTrpcClient()

  function with_session<Args extends unknown[], Result>(request: (... args: Args) => Promise<Result>) {
    return (... args: Args) => trpc_call(request(... args))
  }

  async function get_story_body(id: number): Promise<ContentStoryBody>
  async function get_story_body(id: number, base_representation_version: string): Promise<ContentStoryBody | null>
  async function get_story_body(id: number, base_representation_version?: string): Promise<ContentStoryBody | null> {
    return trpc_call(trpc.content.getStoryBody.query({ id, base_representation_version }))
  }

  const auth = {
    prepare_security: (input: AuthInputs['prepareSecurity']) => trpc_call(trpc.auth.prepareSecurity.mutate(input)),

    withdraw_device_observations: () => trpc_call(trpc.auth.withdrawDeviceObservations.mutate()),

    async send_otp(payload: AuthInputs['sendOtp']) {
      await trpc_call(trpc.auth.sendOtp.mutate(payload))
    },

    async get_otp_cooldown(payload?: AuthInputs['getOtpCooldown']) {
      return trpc_call(trpc.auth.getOtpCooldown.query(payload))
    },

    async login_with_password(payload: AuthInputs['loginWithPassword']) {
      return trpc_call(trpc.auth.loginWithPassword.mutate(payload))
    },

    async login_with_phone(payload: AuthInputs['loginWithPhone']) {
      return trpc_call(trpc.auth.loginWithPhone.mutate(payload))
    },

    async register(payload: AuthInputs['register']) {
      return trpc_call(trpc.auth.register.mutate(payload))
    },
  }

  const profile = {
    async get_me() {
      return trpc_call(trpc.profile.getMe.query())
    },

    async get_profile(id: number) {
      return trpc_call(trpc.profile.get.query({ id }))
    },

    async get_my_sessions() {
      return trpc_call(trpc.profile.getSessions.query())
    },

    async force_logout_session(id: number) {
      await trpc_call(trpc.profile.forceLogoutSession.mutate({ id }))
    },

    async get_user_sessions(user_id: number) {
      return trpc_call(trpc.profile.getSessions.query({ operate_for: user_id }))
    },

    async force_logout_user_session(user_id: number, session_id: number) {
      await trpc_call(trpc.profile.forceLogoutSession.mutate({
        id: session_id,
        operate_for: user_id,
      }))
    },

    async reset_password_for(user_id: number, payload: { new_password: string, confirm_new_password: string }) {
      await trpc_call(trpc.profile.resetPasswordFor.mutate({ ... payload, operate_for: user_id }))
    },

    async change_phone_for(user_id: number, new_phone: string) {
      await trpc_call(trpc.profile.changePhoneFor.mutate({ new_phone, operate_for: user_id }))
    },

    async update_birthday(birthday: string | null, operate_for?: number | null) {
      await trpc_call(trpc.profile.updateBirthday.mutate({ birthday, operate_for: operate_for ?? null }))
    },

    async change_password(payload: ProfileInputs['changePassword']) {
      await trpc_call(trpc.profile.changePassword.mutate(payload))
    },

    async change_password_by_otp(payload: ProfileInputs['changePasswordByOtp']) {
      await trpc_call(trpc.profile.changePasswordByOtp.mutate(payload))
    },

    async set_initial_password(payload: ProfileInputs['setInitialPassword']) {
      await trpc_call(trpc.profile.setInitialPassword.mutate(payload))
    },

    async change_phone(payload: ProfileInputs['changePhone']) {
      await trpc_call(trpc.profile.changePhone.mutate(payload))
    },

    async upload_avatar(file: File, operate_for?: number | null) {
      const form = new FormData()
      form.append('avatar', file)

      if (operate_for) {
        form.append('operate_for', String(operate_for))
      }

      await trpc_upload('profile.uploadAvatar', form)
    },

    async delete_avatar(operate_for?: number | null) {
      await trpc_call(trpc.profile.deleteAvatar.mutate(operate_for ? { operate_for } : undefined))
    },
  }

  const admin = {
    list_actions: (input: RouterInputs['admin']['actions']['list']) => trpc_call(trpc.admin.actions.list.mutate(input)),
    search_actions: (input: RouterInputs['admin']['actions']['search']) => trpc_call(trpc.admin.actions.search.mutate(input)),
    action_detail: (id: string) => trpc_call(trpc.admin.actions.detail.mutate({ id })),
    audit_detail: (id: string) => trpc_call(trpc.admin.actions.auditDetail.mutate({ id })),
    action_resource: (id: string) => trpc_call(trpc.admin.actions.resource.mutate({ id })),
    inspect_action: (id: string) => trpc_call(trpc.admin.actions.inspect.mutate({ id })),
    async get_background_status() {
      return trpc_call(trpc.admin.getBackgroundStatus.query())
    },
    async get_storage_audit_findings(options: StorageAuditFindingsQuery) {
      return trpc_call(trpc.admin.getStorageAuditFindings.query(options))
    },
    async list_users(options: {
      page: number
      page_size: number
      filter?: string
    }) {
      return trpc_call(trpc.admin.listUsers.query(options))
    },
    filter_users_by_phone: (options: { page: number, page_size: number, filter: string }) => trpc_call(trpc.admin.filterUsersByPhone.mutate(options)),
    view_phone: (id: number) => trpc_call(trpc.admin.viewPhone.mutate({ id })),

    async set_banned(id: number, banned: boolean) {
      await trpc_call(trpc.admin.setBanned.mutate({ id, banned }))
    },

    async force_logout(id: number) {
      await trpc_call(trpc.admin.forceLogout.mutate({ id }))
    },

    async set_verification(id: number, is_verified: boolean, note?: string | null) {
      await trpc_call(trpc.admin.setVerification.mutate({ id, is_verified, verified_note: note }))
    },

    async set_admin_role(id: number, is_admin: boolean) {
      await trpc_call(trpc.admin.setRole.mutate({ id, is_admin }))
    },

    async set_permissions(id: number, permissions: PermissionGrant[]) {
      await trpc_call(trpc.admin.setPermissions.mutate({ id, permissions }))
    },
  }

  async function editor_call<T>(request: Promise<T>) {
    try {
      return await trpc_call(request)
    }
    catch (error) {
      if (error instanceof TrpcApiError && error.status === 400 && error.message === draft_upgrade_message)
        throw new DraftUpgradeError()
      throw error
    }
  }

  async function draft_call<T>(request: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        editor_call(request(controller.signal)),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            reject(new Error('连接超时，已暂停编辑'))
            controller.abort()
          }, settings.app.content.draft.requestTimeoutMs)
        }),
      ])
    }
    catch (error) {
      if (error instanceof TrpcApiError && error.status === undefined)
        throw new Error('连接中断，已暂停编辑', { cause: error })
      throw error
    }
    finally { clearTimeout(timer) }
  }

  async function story_draft(request: (signal: AbortSignal) => Promise<DraftResult>) {
    const result = await draft_call(request)
    // A stale server can still answer a read during deployment. Never hydrate an absent source as empty text.
    if (result.snapshot !== null && typeof result.snapshot?.source !== 'string')
      throw new DraftUpgradeError()
    return result
  }

  const content = {
    reference_targets: (input: RouterInputs['content']['referenceTargets']) => trpc_call(trpc.content.referenceTargets.mutate(input)),
    create_draft: (request_id: string) => story_draft(signal => trpc.content.createDraft.mutate(draft_payload({ request_id }), { signal })),
    get_draft: (input: DraftInput<RouterInputs['content']['getDraft']>) => story_draft(signal => trpc.content.getDraft.mutate(draft_payload(input), { signal })),
    list_drafts: () => draft_call(signal => trpc.content.listDrafts.query(undefined, { signal })),
    acquire_draft: (input: DraftInput<RouterInputs['content']['acquireDraft']>) => story_draft(signal => trpc.content.acquireDraft.mutate(draft_payload(input), { signal })),
    command_draft: (input: DraftInput<RouterInputs['content']['commandDraft']>) => story_draft(signal => trpc.content.commandDraft.mutate(draft_payload(input), { signal })),
    async draft_sync_credentials() {
      return trpc_call(trpc.content.draftSyncCredentials.query())
    },
    async execute_workspace_command(payload: Parameters<typeof trpc.content.executeWorkspaceCommand.mutate>[0]) {
      return trpc_call(trpc.content.executeWorkspaceCommand.mutate(payload))
    },
    async begin_upload_batch(payload: Parameters<typeof trpc.content.beginUploadBatch.mutate>[0]) {
      return trpc_call(trpc.content.beginUploadBatch.mutate(payload))
    },
    async list_stories() {
      return trpc_call(trpc.content.listStories.query())
    },

    get_story_body,
    get_story_visitors: (id: number) => trpc_call(trpc.content.getStoryVisitors.query({ id })),
    record_story_visit: (id: number, signal: AbortSignal) => trpc_call(trpc.content.recordStoryVisit.mutate({ id }, { signal })),

    async get_attachment_workspace(id: number) {
      return trpc_call(trpc.content.getAttachmentWorkspace.query({ id }))
    },
    async list_upload_sessions(id: number) {
      return trpc_call(trpc.content.listUploadSessions.query({ id }))
    },
    async adopt_upload_session(session_id: string) {
      return trpc_call(trpc.content.adoptUploadSession.mutate({ session_id }))
    },
    async initialize_upload_session(session_id: string) {
      return trpc_call(trpc.content.initializeUploadSession.mutate({ session_id }))
    },
    async get_upload_session(session_id: string) {
      return trpc_call(trpc.content.getUploadSession.query({ session_id }))
    },
    async resume_upload_session(session_id: string) {
      return trpc_call(trpc.content.resumeUploadSession.mutate({ session_id }))
    },
    async seal_upload_session(session_id: string) {
      return trpc_call(trpc.content.sealUploadSession.mutate({ session_id }))
    },
    async cancel_upload_session(session_id: string) {
      return trpc_call(trpc.content.cancelUploadSession.mutate({ session_id }))
    },
    async sign_upload_session_part(session_id: string, part: number, md5: string) {
      return trpc_call(trpc.content.signUploadSessionPart.mutate({ session_id, part, md5 }))
    },

    async get_delete_impact(input: { kind: 'story', id: number } | { kind: 'attachment', id: number, targets: number[] }) {
      return trpc_call(trpc.content.getDeleteImpact.query(input))
    },

    /** Signs a short-lived object GET that saves the attachment under its row name. */
    async sign_attachment_download(input: ContentAttachmentDownload) {
      return trpc_call(trpc.content.signAttachmentDownload.mutate(input))
    },
    async image_editor_source(id: number, version: string) {
      return trpc_call(trpc.content.imageEditorSource.query({ id, version }))
    },

  }

  return {
    get policies() {
      const api = trpc.policies
      return {
        listPublic: { query: with_session(api.listPublic.query) },
        getPublic: { query: with_session(api.getPublic.query) },
        versions: { query: with_session(api.versions.query) },
        mine: { query: with_session(api.mine.query) },
        versionDecisions: { query: with_session(api.versionDecisions.query) },
        receipt: { mutate: with_session(api.receipt.mutate) },
        decide: { mutate: with_session(api.decide.mutate) },
        withdraw: { mutate: with_session(api.withdraw.mutate) },
      }
    },
    get manage_policies() {
      const api = trpc.admin.policies
      type EditorInput<K extends keyof RouterInputs['admin']['policies']> = DraftInput<RouterInputs['admin']['policies'][K]>
      return {
        getVersion: { query: with_session(api.getVersion.query) },
        list: { query: with_session(api.list.query) },
        item: { query: with_session(api.item.query) },
        overview: { query: with_session(api.overview.query) },
        versions: { query: (input: Parameters<typeof api.versions.query>[0]) => draft_call(signal => api.versions.query(input, { signal })) },
        stats: { query: with_session(api.stats.query) },
        editLease: { mutate: (input: EditorInput<'editLease'>) => draft_call(signal => api.editLease.mutate(draft_payload(input), { signal })) },
        saveDraft: { mutate: (input: EditorInput<'saveDraft'>) => draft_call(signal => api.saveDraft.mutate(draft_payload(input), { signal })) },
        authoredSource: { query: (input: Parameters<typeof api.authoredSource.query>[0]) => draft_call(signal => api.authoredSource.query(input, { signal })) },
        discardDraft: { mutate: (input: EditorInput<'discardDraft'>) => draft_call(signal => api.discardDraft.mutate(draft_payload(input), { signal })) },
        preview: { mutate: (input: EditorInput<'preview'>) => editor_call(api.preview.mutate(draft_payload(input))) },
        publish: { mutate: (input: EditorInput<'publish'>) => editor_call(api.publish.mutate(draft_payload(input))) },
        cancelSchedule: { mutate: with_session(api.cancelSchedule.mutate) },
      }
    },
    auth,
    profile,
    admin,
    content,
  }
}
