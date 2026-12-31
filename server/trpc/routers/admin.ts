import { ApiError } from '@server/errors/ApiError'
import { action_detail, action_resource, audit_detail, exact, filters, inspect_action, list_actions, target } from '@server/services/action-admin.service'
import { execute_admin_action } from '@server/services/actions.service'
import { admin_filter_fields } from '@server/services/admin-filter'
import {
  ban_user,
  force_logout_user,
  list_users,
  set_profile_verification,
  set_user_admin_role,
  set_user_permissions,
  unban_user,
  view_user_phone,
} from '@server/services/admin.service'
import { get_background_status } from '@server/services/background/status.service'
import { get_storage_audit_findings } from '@server/services/storage-audit/service'
import { permission_procedure, router } from '@server/trpc/init'
import { api_schema } from '@server/trpc/schemas'
import { ADMIN_COMMANDS, ADMIN_FILTER_KEYWORDS } from '@shared/admin-command'
import { has_permission } from '@shared/permissions'

import { manage_policy_router } from './policies'

const admin_read_procedure = permission_procedure('admin_access', 'readonly')
const admin_full_procedure = permission_procedure('admin_access', 'full')

const inspect = admin_read_procedure.use(({ ctx, next }) => {
  if (! has_permission(ctx.auth_user, 'action_subjects', 'inspect'))
    throw new ApiError(403, '权限不足')
  return next()
})

export const admin_router = router({
  policies: manage_policy_router,
  actions: router({
    list: admin_read_procedure.input(filters).mutation(({ ctx, input }) => list_actions(input, ctx.auth_user)),
    detail: admin_read_procedure.input(target).mutation(({ ctx, input }) => action_detail(input.id, ctx.auth_user)),
    auditDetail: admin_full_procedure.input(target).mutation(({ ctx, input }) => audit_detail(input.id, ctx.auth_user)),
    resource: admin_read_procedure.input(target).mutation(({ ctx, input }) => action_resource(input.id, ctx.auth_user)),
    inspect: inspect.input(target).mutation(({ ctx, input }) => inspect_action(input.id, ctx.auth_user.id)),
    search: inspect.input(exact).mutation(({ ctx, input }) => list_actions(input, ctx.auth_user)),
  }),
  getBackgroundStatus: admin_read_procedure.query(() => get_background_status()),
  getStorageAuditFindings: admin_read_procedure.input(api_schema.admin.storage_audit_findings).query(({ input }) => get_storage_audit_findings(input)),
  getKeywords: admin_read_procedure.query(({ ctx }) => ({
    fields: admin_filter_fields(ctx.auth_user),
    keywords: ADMIN_FILTER_KEYWORDS,
    commands: ADMIN_COMMANDS,
  })),

  listUsers: admin_read_procedure
    .input(api_schema.admin.list_users)
    .query(({ ctx, input }) => list_users(ctx.auth_user, input)),

  filterUsersByPhone: admin_full_procedure
    .input(api_schema.admin.list_users)
    .mutation(({ ctx, input }) => list_users(ctx.auth_user, input, 'phone_filter')),

  viewPhone: admin_full_procedure
    .input(api_schema.profile.get)
    .mutation(({ ctx, input }) => view_user_phone(ctx.auth_user, input.id)),

  setBanned: admin_full_procedure
    .input(api_schema.admin.set_banned)
    .mutation(({ ctx, input }) => execute_admin_action(input.banned ? 'admin.ban' : 'admin.unban', ctx.auth_user.id, input.id,
      () => input.banned ? ban_user(ctx.auth_user, input.id) : unban_user(ctx.auth_user, input.id))),

  forceLogout: admin_full_procedure
    .input(api_schema.admin.force_logout)
    .mutation(({ ctx, input }) => execute_admin_action('admin.force_logout', ctx.auth_user.id, input.id,
      () => force_logout_user(ctx.auth_user, input.id))),

  setVerification: admin_full_procedure
    .input(api_schema.admin.set_verification)
    .mutation(({ ctx, input }) => execute_admin_action(input.is_verified ? 'admin.set_verification' : 'admin.remove_verification', ctx.auth_user.id, input.id,
      () => set_profile_verification(ctx.auth_user, input.id, input.is_verified, input.verified_note))),

  setRole: admin_full_procedure
    .input(api_schema.admin.set_role)
    .mutation(({ ctx, input }) => execute_admin_action(input.is_admin ? 'admin.grant_admin' : 'admin.revoke_admin', ctx.auth_user.id, input.id,
      () => set_user_admin_role(ctx.auth_user, input.id, input.is_admin))),

  setPermissions: admin_full_procedure
    .input(api_schema.admin.set_permissions)
    .mutation(({ ctx, input }) => execute_admin_action('admin.set_permissions', ctx.auth_user.id, input.id,
      () => set_user_permissions(ctx.auth_user, input.id, input.permissions))),
})
