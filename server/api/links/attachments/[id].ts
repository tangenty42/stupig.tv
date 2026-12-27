import { ApiError } from '@server/errors/ApiError'
import { require_auth_user } from '@server/services/auth-guards.service'
import { attachment_read_query, attachment_redirect } from '@server/services/content/attachments/attachment-access.service'
import { createError, defineEventHandler, getHeader, getMethod, getQuery, getRouterParam, sendRedirect, setResponseHeader } from 'h3'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  setResponseHeader(event, 'Vary', 'Cookie, Accept')
  const method = getMethod(event)
  if (method !== 'GET' && method !== 'HEAD') {
    setResponseHeader(event, 'Allow', 'GET, HEAD')
    throw createError({ statusCode: 405, statusMessage: 'Method Not Allowed' })
  }
  const id = Number(getRouterParam(event, 'id'))
  if (! Number.isSafeInteger(id) || id <= 0)
    throw createError({ statusCode: 404, statusMessage: 'Not Found' })
  const query = attachment_read_query.safeParse(getQuery(event))
  if (! query.success)
    throw createError({ statusCode: 400, statusMessage: 'Invalid attachment query' })
  const { version, role, policy_version } = query.data
  let viewer = null
  try {
    viewer = await require_auth_user(event)
  }
  catch (error) {
    if (! (error instanceof ApiError) || error.statusCode !== 401)
      throw error
  }
  const delivery = await attachment_redirect(id, version, viewer, method, role, getHeader(event, 'accept') ?? '', policy_version)
  return sendRedirect(event, delivery, 302)
})
