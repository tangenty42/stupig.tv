-- Maintenance only. Keep action logs and all other access records intact.
DELETE FROM action_access_audit WHERE access_type='detail';

ALTER TABLE action_access_audit
  DROP CHECK action_audit_access_kind,
  ADD CONSTRAINT action_audit_read_kind CHECK (
    (access_type='session_query' AND action_log_id IS NULL AND match_count IS NULL
      AND target_user_id IS NOT NULL AND target_user_id>0 AND actor_user_id>0 AND target_user_id<>actor_user_id)
    OR (access_type IN ('user_query','decision_query') AND action_log_id IS NULL
      AND target_user_id IS NOT NULL AND target_user_id>0 AND match_count IS NOT NULL)
    OR (access_type='search_query' AND action_log_id IS NULL AND target_user_id IS NULL AND match_count IS NOT NULL)
    OR (access_type IN ('search','inspect','resource') AND action_log_id IS NOT NULL
      AND target_user_id IS NULL AND match_count IS NULL)
  );
