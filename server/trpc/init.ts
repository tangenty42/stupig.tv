import type { TrpcContext } from '@server/trpc/context'
import type { PermissionField, PermissionLevel } from '@shared/permissions'
import type { H3Event } from 'h3'
import { ApiError } from '@server/errors/ApiError'
import { INTERNAL_ERROR_MESSAGE } from '@server/errors/public-message'
import { require_auth_user } from '@server/services/auth-guards.service'
import { draft_upgrade_message } from '@shared/content-draft'
import { parse_application_error } from '@shared/content/references/reference-error'
import { has_permission } from '@shared/permissions'
import { initTRPC, TRPCError } from '@trpc/server'
import { ZodError } from 'zod'

function get_validation_message(error: ZodError) {
  const first = error.issues[0]
  return first?.code === 'custom' && first.message
    ? first.message
    : '请求参数不合法！'
}

function throw_trpc_error(error: unknown): never {
  if (error instanceof ZodError) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: get_validation_message(error),
      cause: error,
    })
  }

  if (! (error instanceof ApiError)) {
    throw error
  }

  const options = { message: error.message, cause: error }

  switch (error.statusCode) {
    case 400:
      throw new TRPCError({ code: 'BAD_REQUEST', ... options })
    case 401:
      throw new TRPCError({ code: 'UNAUTHORIZED', ... options })
    case 403:
      throw new TRPCError({ code: 'FORBIDDEN', ... options })
    case 404:
      throw new TRPCError({ code: 'NOT_FOUND', ... options })
    case 409:
      throw new TRPCError({ code: 'CONFLICT', ... options })
    case 413:
      throw new TRPCError({ code: 'PAYLOAD_TOO_LARGE', ... options })
    case 415:
      throw new TRPCError({ code: 'UNSUPPORTED_MEDIA_TYPE', ... options })
    case 429:
      throw new TRPCError({ code: 'TOO_MANY_REQUESTS', ... options })
    case 502:
      throw new TRPCError({ code: 'BAD_GATEWAY', ... options })
    case 503:
      throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', ... options })
    default:
      throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', ... options })
  }
}

const t = initTRPC.context<TrpcContext>().create({
  // Use Nuxt's build mode for both the stack and the public message.
  isDev: import.meta.dev ?? false,
  errorFormatter({ error, shape, path }) {
    const cause = error.cause
    const applicationError = cause instanceof ApiError ? parse_application_error(cause.public_data) : undefined
    if (path?.includes('policies.') || path?.startsWith('admin.actions.')) {
      const stale_editor = path.startsWith('admin.policies.') && cause instanceof ZodError
        && get_validation_message(cause) === draft_upgrade_message
      const editor_diagnostic = (path === 'admin.policies.preview' || path === 'admin.policies.publish')
        && error.code === 'BAD_REQUEST' && applicationError?.code === 'STML_DIAGNOSTIC'
      return {
        ... shape,
        data: { ... shape.data, stack: undefined, applicationError: editor_diagnostic ? applicationError : undefined },
        message: cause instanceof ApiError ? cause.message : stale_editor ? draft_upgrade_message : cause instanceof ZodError ? '查询参数无效' : INTERNAL_ERROR_MESSAGE,
      }
    }
    return {
      ... shape,
      data: { ... shape.data, applicationError },
      message: cause instanceof ZodError
        ? get_validation_message(cause)
        // Internal errors keep their message in dev; production must not leak
        // SQL fragments or SDK internals through the tRPC error envelope.
        : ! (cause instanceof ApiError) && ! import.meta.dev
            ? INTERNAL_ERROR_MESSAGE
            : shape.message,
    }
  },
})

const normalize_errors = t.middleware(async ({ next }) => {
  try {
    const result = await next()
    if (! result.ok) {
      throw_trpc_error(result.error.cause ?? result.error)
    }
    return result
  }
  catch (error) {
    throw_trpc_error(error)
  }
})

export const router = t.router
export const public_procedure = t.procedure.use(normalize_errors)

export const protected_procedure = public_procedure.use(async ({ ctx, next }) => {
  const auth_user = await require_auth_user(ctx.event)
  return next({ ctx: { auth_user } })
})

/** The signed-in caller, or null when unauthenticated (401). Other failures propagate. */
export async function optional_auth_user(event: H3Event) {
  try {
    return await require_auth_user(event)
  }
  catch (error) {
    if (error instanceof ApiError && error.statusCode === 401)
      return null
    throw error
  }
}

export function permission_procedure(field: PermissionField, level: PermissionLevel) {
  return public_procedure.use(async ({ ctx, next }) => {
    const auth_user = await require_auth_user(ctx.event)
    if (! has_permission(auth_user, field, level)) {
      throw new ApiError(403, '权限不足')
    }
    return next({ ctx: { auth_user } })
  })
}
