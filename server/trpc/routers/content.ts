import type { ContentWorkspaceCommandResult } from '@shared/types/content'
import { ApiError } from '@server/errors/ApiError'
import { image_editor_source } from '@server/services/content/attachments/attachment-access.service'
import { get_attachment_workspace } from '@server/services/content/attachments/attachment-workspace.service'
import { adopt_upload_session, begin_upload_batch, list_upload_sessions, operate_upload_session, sign_upload_session_part } from '@server/services/content/attachments/uploads/upload-api.service'
import { sign_attachment_download } from '@server/services/content/attachments/uploads/upload.service'
import { execute_workspace_command } from '@server/services/content/attachments/workspace-command.service'
import { draft_sync_credentials } from '@server/services/content/drafts/draft-sync.service'
import { acquire_draft, command_draft, create_draft, get_draft, list_drafts } from '@server/services/content/kinds/story/draft.service'
import { get_story_visitors, record_story_visit } from '@server/services/content/kinds/story/story-visits.service'
import { get_story_body, list_story_cards } from '@server/services/content/kinds/story/story.service'
import { get_delete_impact } from '@server/services/content/references/delete-impact.service'
import { editor_reference_targets, reference_editor_input } from '@server/services/content/references/reference-editor.service'
import { optional_auth_user, permission_procedure, protected_procedure, public_procedure, router } from '@server/trpc/init'
import { api_schema, draft_schema } from '@server/trpc/schemas'
import { workspace_command_schema } from '@shared/content-workspace'
import { upload_batch_schema } from '@shared/content/attachments/upload'
import { has_permission } from '@shared/permissions'
import { getRequestURL } from 'h3'

const story_admin_procedure = permission_procedure('story_access', 'full')
const attachment_admin_procedure = protected_procedure.use(({ ctx, next }) => {
  if (! has_permission(ctx.auth_user, 'story_access', 'full') && ! has_permission(ctx.auth_user, 'policy_access', 'full'))
    throw new ApiError(403, '你没有执行此附件操作的权限')
  return next()
})

export const content_router = router({
  createDraft: story_admin_procedure.input(draft_schema.create).mutation(({ ctx, input }) => create_draft(ctx.auth_user, input.request_id)),
  listDrafts: story_admin_procedure.query(({ ctx }) => list_drafts(ctx.auth_user)),
  getDraft: story_admin_procedure.input(draft_schema.get).mutation(({ ctx, input }) => get_draft(ctx.auth_user, input)),
  acquireDraft: story_admin_procedure.input(draft_schema.acquire).mutation(({ ctx, input }) => acquire_draft(ctx.auth_user, input)),
  commandDraft: story_admin_procedure.input(draft_schema.command).mutation(({ ctx, input }) => command_draft(ctx.auth_user, input)),
  // Short-lived MQTT reader credentials; the service applies the draft permission check.
  draftSyncCredentials: protected_procedure.query(({ ctx }) => draft_sync_credentials(ctx.auth_user)),
  getDeleteImpact: attachment_admin_procedure.input(api_schema.content.delete_impact)
    .query(({ ctx, input }) => {
      if (input.kind === 'story' && ! has_permission(ctx.auth_user, 'story_access', 'full'))
        throw new ApiError(403, '你没有执行此档案操作的权限')
      return get_delete_impact(input, has_permission(ctx.auth_user, 'story_access', 'private_read'), has_permission(ctx.auth_user, 'policy_access', 'full'), has_permission(ctx.auth_user, 'story_access', 'full'))
    }),
  imageEditorSource: attachment_admin_procedure.input(api_schema.content.image_editor_source)
    .query(({ ctx, input }) => image_editor_source(input.id, input.version, ctx.auth_user)),
  executeWorkspaceCommand: attachment_admin_procedure.input(workspace_command_schema)
    .mutation(async ({ ctx, input }): Promise<ContentWorkspaceCommandResult> => {
      const report = await execute_workspace_command(ctx.auth_user.id, input)
      // Read after commit (including receipt replay), never cache a viewer's
      // projection in the command receipt or wait for outbox delivery here.
      const workspace = await get_attachment_workspace(input.scope_id, ctx.auth_user)
      return { ... report, workspace }
    }),
  beginUploadBatch: attachment_admin_procedure.input(upload_batch_schema)
    .mutation(({ ctx, input }) => begin_upload_batch(ctx.auth_user.id, input)),
  listUploadSessions: attachment_admin_procedure.input(api_schema.content.get_attachment_workspace)
    .query(({ ctx, input }) => list_upload_sessions(input.id, ctx.auth_user.id)),
  adoptUploadSession: attachment_admin_procedure.input(api_schema.content.upload_session)
    .mutation(({ ctx, input }) => adopt_upload_session(input.session_id, ctx.auth_user.id)),
  getUploadSession: attachment_admin_procedure.input(api_schema.content.upload_session)
    .query(({ ctx, input }) => operate_upload_session('get', input.session_id, ctx.auth_user.id)),
  initializeUploadSession: attachment_admin_procedure.input(api_schema.content.upload_session)
    .mutation(({ ctx, input }) => operate_upload_session('initialize', input.session_id, ctx.auth_user.id)),
  resumeUploadSession: attachment_admin_procedure.input(api_schema.content.upload_session)
    .mutation(({ ctx, input }) => operate_upload_session('resume', input.session_id, ctx.auth_user.id)),
  sealUploadSession: attachment_admin_procedure.input(api_schema.content.upload_session)
    .mutation(({ ctx, input }) => operate_upload_session('seal', input.session_id, ctx.auth_user.id)),
  cancelUploadSession: attachment_admin_procedure.input(api_schema.content.upload_session)
    .mutation(({ ctx, input }) => operate_upload_session('cancel', input.session_id, ctx.auth_user.id)),
  signUploadSessionPart: attachment_admin_procedure.input(api_schema.content.upload_session_part)
    .mutation(({ ctx, input }) => sign_upload_session_part(input.session_id, ctx.auth_user.id, input.part, input.md5)),
  listStories: public_procedure.query(() => list_story_cards()),
  // Read-only, but a full editor batch can exceed the URL limit. Send its input in a POST body.
  referenceTargets: attachment_admin_procedure.input(reference_editor_input).mutation(({ ctx, input }) => editor_reference_targets(ctx.auth_user, input)),
  getStoryVisitors: public_procedure
    .input(api_schema.content.get_story_visitors)
    .query(async ({ ctx, input }) => {
      const viewer = await optional_auth_user(ctx.event)
      return get_story_visitors(input.id, viewer?.id ?? null)
    }),
  recordStoryVisit: public_procedure
    .input(api_schema.content.record_story_visit)
    .mutation(async ({ ctx, input }) => {
      const viewer = await optional_auth_user(ctx.event)
      return record_story_visit(input.id, viewer?.id ?? null)
    }),
  getStoryBody: public_procedure
    .input(api_schema.content.get_story_body)
    .query(async ({ ctx, input }) => get_story_body(input.id, await optional_auth_user(ctx.event), input.base_representation_version, getRequestURL(ctx.event).origin)),
  getAttachmentWorkspace: public_procedure
    .input(api_schema.content.get_attachment_workspace)
    .query(async ({ ctx, input }) => get_attachment_workspace(input.id, await optional_auth_user(ctx.event))),

  // Ordinary downloads are public at the application layer; confidential rows
  // and every ancestor archive are authorized by the download service.
  signAttachmentDownload: public_procedure
    .input(api_schema.content.sign_attachment_download)
    .mutation(async ({ ctx, input }) => sign_attachment_download(input, await optional_auth_user(ctx.event))),

})
