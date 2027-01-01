import { error_fields, log_error } from '@server/lib/log'
import { create_trpc_context } from '@server/trpc/context'
import { app_router } from '@server/trpc/router'
import { fetchRequestHandler } from '@trpc/server/adapters/fetch'
import { getRequestURL, toWebRequest } from 'h3'

const endpoint = '/api/trpc'

function sensitive_path(path: string) {
  try {
    path = decodeURIComponent(path)
  }
  catch {}
  return path.includes('policies.') || path.includes('admin.actions.') || /content\.(?:createDraft|listDrafts|getDraft|acquireDraft|commandDraft|draftSyncCredentials)/.test(path)
}

function private_projection_path(pathname: string) {
  if (! pathname.startsWith(`${endpoint}/`))
    return false
  try {
    const procedures = decodeURIComponent(pathname.slice(endpoint.length + 1).replace(/\/+$/, '')).split(',')
    return procedures.some(procedure => procedure.startsWith('policies.') || procedure.startsWith('admin.policies.') || procedure.startsWith('admin.actions.') || [
      'content.getStoryBody', 'content.getDeleteImpact', 'content.getStoryVisitors', 'content.recordStoryVisit',
      'profile.get', 'profile.getMe', 'profile.getSessions', 'admin.listUsers',
    ].includes(procedure))
  }
  catch {
    return false
  }
}

export default defineEventHandler((event) => {
  const sensitive_request = sensitive_path(event.path)
  // Covers authentication failures and mixed batches before any middleware runs.
  if (private_projection_path(getRequestURL(event).pathname))
    setResponseHeader(event, 'Cache-Control', 'private, no-store')
  else if (sensitive_request)
    setResponseHeader(event, 'Cache-Control', 'no-store')
  return fetchRequestHandler({
    endpoint,
    req: toWebRequest(event),
    router: app_router,
    createContext: () => {
      try {
        return create_trpc_context(event)
      }
      catch (error) {
        if (sensitive_request)
          throw new Error('请求暂时无法处理')
        throw error
      }
    },
    onError: ({ error, path }) => {
      log_error('trpc error', {
        request_id: event.context.request_id,
        path,
        ... (sensitive_request || sensitive_path(path ?? '') ? { error_code: error.code } : error_fields(error.cause ?? error)),
      })
    },
  })
})
