import type { RowDataPacket } from 'mysql2/promise'

/** Only a multi-frame upload may publish its input after processing is cancelled. */
export const animated_image_error_code = 'image_animated_plain'
export function plain_fallback(job: RowDataPacket) {
  return job.status === 'cancelled' && job.error_code === animated_image_error_code
}

// Recheck the scan conditions when recording a failure. A completed upload
// keeps its animated job cancelled, and an expired lease may already be renewed.
export const pending_image_upload = `s.operation = 'upload' AND s.status = 'verifying' AND s.expires_at > CURRENT_TIMESTAMP(3)
  AND s.actor_id = j.actor_id AND s.scope_id = j.scope_id
  AND (j.status IN ('queued', 'ready')
    OR (j.status = 'cancelled' AND j.error_code = '${animated_image_error_code}')
    OR (j.status = 'processing' AND j.lease_until <= CURRENT_TIMESTAMP(3)))`
