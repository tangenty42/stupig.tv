import type { AdminAction } from '@config/actions'
import type { AuthUser } from '@server/types/auth'
import type { H3Event } from 'h3'
import { ApiError } from '@server/errors/ApiError'
import { clear_password_setup_proof, has_password_setup_proof } from '@server/lib/session'
import { audit_user_query } from '@server/services/action-admin.service'
import { execute_admin_action } from '@server/services/actions.service'
import { resolve_operate_target } from '@server/services/auth-guards.service'
import {
  change_profile_password,
  change_profile_password_by_otp,
  change_profile_phone,
  delete_profile_avatar,
  force_logout_session,
  get_profile,
  reset_profile_password,
  set_initial_profile_password,
  set_profile_phone,
  update_profile,
  upload_profile_avatar,
} from '@server/services/profile.service'
import { get_login_sessions } from '@server/services/session.service'
import { optional_auth_user, permission_procedure, protected_procedure, public_procedure, router } from '@server/trpc/init'
import { api_schema } from '@server/trpc/schemas'

const admin_edit_procedure = permission_procedure('admin_access', 'full')

// Only shared profile routes have a self-service path. The two privileged
// credential routes always bypass verification, even when targeting oneself.
async function edit_profile(
  event: H3Event,
  operate_for: number | null | undefined,
  action: AdminAction,
  edit: (actor: AuthUser, target_id: number) => Promise<void>,
) {
  const { auth_user, target_id } = await resolve_operate_target(event, operate_for)
  const run = () => edit(auth_user, target_id)
  return target_id === auth_user.id ? run() : execute_admin_action(action, auth_user.id, target_id, run)
}

export const profile_router = router({
  get: public_procedure
    .input(api_schema.profile.get)
    .query(async ({ ctx, input }) => get_profile(await optional_auth_user(ctx.event), input.id)),

  getMe: protected_procedure.query(({ ctx }) => get_profile(ctx.auth_user, ctx.auth_user.id)),

  updateBirthday: public_procedure
    .input(api_schema.profile.update_birthday)
    .mutation(({ ctx, input }) => edit_profile(ctx.event, input.operate_for, 'admin.update_birthday',
      (actor, target) => update_profile(actor, target, input))),

  getSessions: public_procedure
    .input(api_schema.profile.get_sessions)
    .query(async ({ ctx, input }) => {
      const { auth_user, target_id } = await resolve_operate_target(ctx.event, input?.operate_for, 'full')
      if (target_id === auth_user.id)
        return get_login_sessions(target_id, auth_user.session_id)

      const sessions = await get_login_sessions(target_id, null)
      await audit_user_query(auth_user.id, String(target_id), 'session_query')
      return sessions
    }),

  forceLogoutSession: public_procedure
    .input(api_schema.profile.force_logout_session)
    .mutation(({ ctx, input }) => edit_profile(ctx.event, input.operate_for, 'admin.force_logout_session',
      (actor, target) => force_logout_session(actor, target, input.id))),

  resetPasswordFor: admin_edit_procedure
    .input(api_schema.profile.reset_password_for)
    .mutation(({ ctx, input }) => execute_admin_action('admin.reset_password', ctx.auth_user.id, input.operate_for,
      () => reset_profile_password(ctx.auth_user, input.operate_for, input.new_password))),

  setInitialPassword: protected_procedure
    .input(api_schema.profile.set_initial_password)
    .mutation(async ({ ctx, input }) => {
      if (ctx.auth_user.id !== input.expected_user_id)
        throw new ApiError(409, '登录账号已变更，请在个人主页的安全设置中重试')
      if (! has_password_setup_proof(ctx.event, ctx.auth_user.phone)) {
        throw new ApiError(403, '请用手机号验证码重新登录后设置密码')
      }
      await set_initial_profile_password(ctx.auth_user, input.new_password)
      clear_password_setup_proof(ctx.event)
    }),

  changePassword: protected_procedure
    .input(api_schema.profile.change_password)
    .mutation(({ ctx, input }) => change_profile_password(ctx.auth_user, input)),

  changePasswordByOtp: protected_procedure
    .input(api_schema.profile.change_password_by_otp)
    .mutation(({ ctx, input }) => change_profile_password_by_otp(ctx.auth_user, input)),

  changePhoneFor: admin_edit_procedure
    .input(api_schema.profile.change_phone_for)
    .mutation(({ ctx, input }) => execute_admin_action('admin.change_phone', ctx.auth_user.id, input.operate_for,
      () => set_profile_phone(ctx.auth_user, input.operate_for, input.new_phone))),

  changePhone: protected_procedure
    .input(api_schema.profile.change_phone)
    .mutation(({ ctx, input }) => change_profile_phone(ctx.auth_user, input)),

  uploadAvatar: public_procedure
    .input(api_schema.profile.upload_avatar)
    .mutation(async ({ ctx, input }) => {
      const operate_for_raw = input.get('operate_for')
      const operate_for = typeof operate_for_raw === 'string' && operate_for_raw
        ? Number(operate_for_raw)
        : null
      return edit_profile(ctx.event, Number.isInteger(operate_for) && operate_for! > 0 ? operate_for : null,
        'admin.upload_avatar', (actor, target) => upload_profile_avatar(actor, target, input))
    }),

  deleteAvatar: public_procedure
    .input(api_schema.profile.delete_avatar)
    .mutation(({ ctx, input }) => edit_profile(ctx.event, input?.operate_for, 'admin.delete_avatar',
      delete_profile_avatar)),
})
