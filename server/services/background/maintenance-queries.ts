import { epoch } from '../policy-epochs'

// The status snapshot and the workers must agree on which rows need work.
export const expired = 'expires_at<=UTC_TIMESTAMP(3)'
const finished = 'status<>\'pending\' AND (cooldown_until IS NULL OR cooldown_until<=UTC_TIMESTAMP(3))'
export const action_deletions = [
  ['action_log_subjects', `EXISTS (SELECT 1 FROM action_logs WHERE id=action_log_id AND ${finished})`, 'expires_at,action_log_id,subject_type'],
  ['action_logs', `${finished} AND NOT EXISTS (SELECT 1 FROM action_log_subjects WHERE action_log_id=action_logs.id)`, 'expires_at,id'],
  ['auth_challenge_redemptions', 'TRUE', 'expires_at,nonce'],
  ['action_search_subjects', 'TRUE', 'expires_at,query_audit_id'],
  ['action_access_audit', 'TRUE', 'expires_at'],
] as const

export function overdue_actions(pendingSeconds: number) {
  return `status='pending' AND created_at<=TIMESTAMPADD(SECOND,-${pendingSeconds},UTC_TIMESTAMP(3))`
}

export const pending_erasure = 'app_id=? AND withdrawn_at IS NOT NULL AND erased_at IS NULL AND expires_at>UTC_TIMESTAMP(3)'
export const pending_policy_notifications = `policy_version_settings s JOIN content_versions v ON v.id=s.version_id
    WHERE s.notified_at IS NULL AND v.cancelled_at IS NULL AND v.effective_at<=UTC_TIMESTAMP(6)`
export const stale_visit = `visits_epoch IS NULL OR visits_epoch<${epoch('story_visits')}`
