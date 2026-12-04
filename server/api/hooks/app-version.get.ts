import { completed_migrations } from '@server/lib/readiness'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const id = useRuntimeConfig(event).app.buildId
  if (! id) {
    setResponseStatus(event, 503)
    return { status: 'unavailable' }
  }

  // Routine polls for the running build need no database access. An unfamiliar
  // build must pass the same readiness check as the container probe.
  if (getQuery(event).current !== id) {
    try {
      await completed_migrations()
    }
    catch {
      setResponseStatus(event, 503)
      return { status: 'unavailable' }
    }
  }
  return { id }
})
