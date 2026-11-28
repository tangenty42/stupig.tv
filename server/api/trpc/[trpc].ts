import { error_fields, log_error } from '@server/lib/log'
import { create_trpc_context } from '@server/trpc/context'
import { app_router } from '@server/trpc/router'
import { fetchRequestHandler } from '@trpc/server/adapters/fetch'
import { getRequestURL, toWebRequest } from 'h3'

const endpoint = '/api/trpc'

function draft_path(path: string) {
  try {
    path = decodeURIComponent(path)
  }
  catch {}
  return /content\.(?:createDraft|listDrafts|getDraft|acquireDraft|commandDraft|draftSyncCredentials)/.test(path)
}

function published_projection_path(pathname: string) {
  if (! pathname.startsWith(`${endpoint}/`))
    return false
  try {
    const procedures = decodeURIComponent(pathname.slice(endpoint.length + 1).replace(/\/+$/, '')).split(',')
    return procedures.some(procedure => procedure === 'content.getStoryBody' || procedure === 'content.getDeleteImpact')
  }
  catch {
    return false
  }
}

export default defineEventHandler((event) => {
  const draft_request = draft_path(event.path)
  // Covers authentication failures and mixed batches before any middleware runs.
  if (published_projection_path(getRequestURL(event).pathname))
    setResponseHeader(event, 'Cache-Control', 'private, no-store')
  else if (draft_request)
    setResponseHeader(event, 'Cache-Control', 'no-store')
  return fetchRequestHandler({
    endpoint,
    req: toWebRequest(event),
    router: app_router,
    createContext: () => create_trpc_context(event),
    onError: ({ error, path }) => {
      log_error('trpc error', {
        request_id: event.context.request_id,
        path,
        ... (draft_request || draft_path(path ?? '') ? { error_code: error.code } : error_fields(error.cause ?? error)),
      })
    },
  })
})
