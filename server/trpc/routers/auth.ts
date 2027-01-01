import type { TrpcContext } from '@server/trpc/context'
import { ApiError } from '@server/errors/ApiError'
import { get_otp_cooldown, login_with_password, login_with_phone, logout_user, register_user, send_otp_for_request } from '@server/services/auth.service'
import { prepare_security, withdraw_device_observations } from '@server/services/device-observation.service'
import { require_registration_terms } from '@server/services/policy-decisions.service'
import { get_request_device_context } from '@server/services/session.service'
import { optional_auth_user, protected_procedure, public_procedure, router } from '@server/trpc/init'
import { api_schema } from '@server/trpc/schemas'

function get_device_id(ctx: TrpcContext) {
  const device_id = (ctx.event.context as { device_id?: string }).device_id
  if (! device_id) {
    throw new ApiError(500, '无法识别当前设备')
  }
  return device_id
}

export const auth_router = router({
  register: public_procedure
    .input(api_schema.auth.register)
    .mutation(async ({ ctx, input }) => {
      const { confirm_password: _confirm_password, ... register_input } = input
      return register_user(
        ctx.event,
        register_input,
        get_request_device_context(ctx.event),
        get_device_id(ctx),
      )
    }),

  loginWithPassword: public_procedure
    .input(api_schema.auth.login_with_password)
    .mutation(({ ctx, input }) => login_with_password(
      ctx.event,
      input,
      get_request_device_context(ctx.event),
      get_device_id(ctx),
    )),

  loginWithPhone: public_procedure
    .input(api_schema.auth.login_with_phone)
    .mutation(({ ctx, input }) => login_with_phone(
      ctx.event,
      input,
      get_request_device_context(ctx.event),
      get_device_id(ctx),
    )),

  logout: protected_procedure.mutation(({ ctx }) => logout_user(ctx.event, ctx.auth_user)),

  prepareSecurity: public_procedure
    .input(api_schema.auth.prepare_security)
    .mutation(async ({ ctx, input }) => {
      if (input.action === 'register' || input.action === 'sms_register')
        await require_registration_terms()
      return prepare_security(ctx.event, input)
    }),

  withdrawDeviceObservations: protected_procedure
    .mutation(({ ctx }) => withdraw_device_observations(ctx.event, ctx.auth_user.id)),

  sendOtp: public_procedure
    .input(api_schema.auth.send_otp)
    .mutation(async ({ ctx, input }) => {
      const actor = input.purpose === 'change_phone' ? await optional_auth_user(ctx.event) : null
      return send_otp_for_request(ctx.event, input, get_device_id(ctx), actor?.id)
    }),

  getOtpCooldown: public_procedure
    .input(api_schema.auth.otp_cooldown)
    .query(({ ctx, input }) => get_otp_cooldown({
      device_id: get_device_id(ctx),
      phone: input?.phone,
    })),
})
