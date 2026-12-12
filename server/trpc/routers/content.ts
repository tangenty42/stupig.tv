import type { ContentWorkspaceCommandResult } from '@shared/types/content'
import { visit_source } from '@server/lib/visit-source'
import {
  get_story_body,
  list_story_cards,
  sign_attachment_download,
} from '@server/services/content.service'
import { image_editor_source } from '@server/services/content/attachment-access.service'
import { get_attachment_workspace } from '@server/services/content/attachment-workspace.service'
import { get_delete_impact } from '@server/services/content/delete-impact.service'
import { draft_sync_credentials } from '@server/services/content/draft-sync.service'
import { acquire_draft, command_draft, create_draft, get_draft, list_drafts } from '@server/services/content/draft.service'
import { get_title_reference_version, rewrite_draft_references } from '@server/services/content/reference-history.service'
import { get_story_visitors, record_story_visit } from '@server/services/content/story-visits.service'
import { adopt_upload_session, begin_upload_batch, list_upload_sessions, operate_upload_session, sign_upload_session_part } from '@server/services/content/upload-api.service'
import { execute_workspace_command } from '@server/services/content/workspace-command.service'
import { optional_auth_user, permission_procedure, protected_procedure, public_procedure, router } from '@server/trpc/init'
import { api_schema, draft_schema } from '@server/trpc/schemas'
import { upload_batch_schema } from '@shared/content-upload'
import { workspace_command_schema } from '@shared/content-workspace'
import { has_permission } from '@shared/permissions'
import { getRequestURL, setResponseHeader } from 'h3'

const content_admin_procedure = permission_procedure('content_access', 'full')

export const content_router = router({
  createDraft: content_admin_procedure.input(draft_schema.create).mutation(({ ctx, input }) => create_draft(ctx.auth_user, input.request_id)),
  listDrafts: content_admin_procedure.query(({ ctx }) => list_drafts(ctx.auth_user)),
  getDraft: content_admin_procedure.input(draft_schema.get).mutation(({ ctx, input }) => get_draft(ctx.auth_user, input)),
  acquireDraft: content_admin_procedure.input(draft_schema.acquire).mutation(({ ctx, input }) => acquire_draft(ctx.auth_user, input)),
  commandDraft: content_admin_procedure.input(draft_schema.command).mutation(({ ctx, input }) => command_draft(ctx.auth_user, input)),
  // Short-lived MQTT reader credentials; the service applies the draft permission check.
  draftSyncCredentials: protected_procedure.query(({ ctx }) => draft_sync_credentials(ctx.auth_user)),
  getDeleteImpact: content_admin_procedure.input(api_schema.content.delete_impact)
    .query(({ ctx, input }) => get_delete_impact(input, has_permission(ctx.auth_user, 'content_access', 'private_read'))),
  imageEditorSource: content_admin_procedure.input(api_schema.content.image_editor_source)
    .query(({ ctx, input }) => image_editor_source(input.id, input.version, ctx.auth_user, input.redacted)),
  executeWorkspaceCommand: content_admin_procedure.input(workspace_command_schema)
    .mutation(async ({ ctx, input }): Promise<ContentWorkspaceCommandResult> => {
      const report = await execute_workspace_command(ctx.auth_user.id, input)
      // Read after commit (including receipt replay), never cache a viewer's
      // projection in the command receipt or wait for outbox delivery here.
      const workspace = await get_attachment_workspace(input.scope_id, ctx.auth_user)
      return { ... report, workspace }
    }),
  beginUploadBatch: content_admin_procedure.input(upload_batch_schema)
    .mutation(({ ctx, input }) => begin_upload_batch(ctx.auth_user.id, input)),
  listUploadSessions: content_admin_procedure.input(api_schema.content.get_attachment_workspace)
    .query(({ ctx, input }) => list_upload_sessions(input.id, ctx.auth_user.id)),
  adoptUploadSession: content_admin_procedure.input(api_schema.content.upload_session)
    .mutation(({ ctx, input }) => adopt_upload_session(input.session_id, ctx.auth_user.id)),
  getUploadSession: content_admin_procedure.input(api_schema.content.upload_session)
    .query(({ ctx, input }) => operate_upload_session('get', input.session_id, ctx.auth_user.id)),
  initializeUploadSession: content_admin_procedure.input(api_schema.content.upload_session)
    .mutation(({ ctx, input }) => operate_upload_session('initialize', input.session_id, ctx.auth_user.id)),
  resumeUploadSession: content_admin_procedure.input(api_schema.content.upload_session)
    .mutation(({ ctx, input }) => operate_upload_session('resume', input.session_id, ctx.auth_user.id)),
  sealUploadSession: content_admin_procedure.input(api_schema.content.upload_session)
    .mutation(({ ctx, input }) => operate_upload_session('seal', input.session_id, ctx.auth_user.id)),
  cancelUploadSession: content_admin_procedure.input(api_schema.content.upload_session)
    .mutation(({ ctx, input }) => operate_upload_session('cancel', input.session_id, ctx.auth_user.id)),
  signUploadSessionPart: content_admin_procedure.input(api_schema.content.upload_session_part)
    .mutation(({ ctx, input }) => sign_upload_session_part(input.session_id, ctx.auth_user.id, input.part, input.md5)),
  listStories: public_procedure.query(() => list_story_cards()),
  getTitleReferenceVersion: public_procedure.query(() => get_title_reference_version()),
  getStoryVisitors: public_procedure
    .input(api_schema.content.get_story_visitors)
    .query(({ ctx, input }) => {
      setResponseHeader(ctx.event, 'Cache-Control', 'no-store')
      return get_story_visitors(input.id, input.exclude_user_id ?? null)
    }),
  recordStoryVisit: public_procedure
    .input(api_schema.content.record_story_visit)
    .mutation(async ({ ctx, input }) => {
      const viewer = await optional_auth_user(ctx.event)
      return record_story_visit(input.id, viewer, ctx.event.context.identity_token, viewer ? null : visit_source(ctx.event.node.req))
    }),
  getStoryBody: public_procedure
    .input(api_schema.content.get_story_body)
    .query(async ({ ctx, input }) => get_story_body(input.id, await optional_auth_user(ctx.event), input.base_representation_version, getRequestURL(ctx.event).origin)),
  getAttachmentWorkspace: public_procedure
    .input(api_schema.content.get_attachment_workspace)
    .query(async ({ ctx, input }) => get_attachment_workspace(input.id, await optional_auth_user(ctx.event))),

  rewriteDraftReferences: content_admin_procedure
    .input(api_schema.content.rewrite_draft_references)
    .mutation(({ ctx, input }) => rewrite_draft_references(input.id, input.markdown, input, has_permission(ctx.auth_user, 'content_access', 'private_read'))),

  // Ordinary downloads are public at the application layer; confidential rows
  // and every ancestor archive are authorized by the download service.
  signAttachmentDownload: public_procedure
    .input(api_schema.content.sign_attachment_download)
    .mutation(async ({ ctx, input }) => sign_attachment_download(input.story_id, input.file_name, await optional_auth_user(ctx.event), input.role)),

})
