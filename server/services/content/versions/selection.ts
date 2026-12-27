export function effective_content_version(alias: string, time = 'UTC_TIMESTAMP(6)') {
  return `${alias}.version IS NOT NULL AND ${alias}.cancelled_at IS NULL AND ${alias}.effective_at<=${time}`
}

/** This fragment accepts SQL identifiers supplied by callers, never input values. */
export function current_content_version(entry_id: string, time = 'UTC_TIMESTAMP(6)') {
  return `(SELECT cv.id FROM content_versions cv WHERE cv.entry_id=${entry_id} AND ${effective_content_version('cv', time)}
    ORDER BY cv.effective_at DESC,cv.version DESC LIMIT 1)`
}
