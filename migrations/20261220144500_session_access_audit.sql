-- Maintenance only. A session read records the two accounts, never the device list or its size.
ALTER TABLE action_access_audit
  DROP CHECK action_audit_target_kind,
  ADD CONSTRAINT action_audit_access_kind CHECK (
    (access_type='session_query' AND action_log_id IS NULL AND match_count IS NULL
      AND target_user_id IS NOT NULL AND target_user_id>0 AND actor_user_id>0 AND target_user_id<>actor_user_id)
    OR (access_type IN ('user_query','decision_query') AND action_log_id IS NULL
      AND target_user_id IS NOT NULL AND target_user_id>0 AND match_count IS NOT NULL)
    OR (access_type='search_query' AND action_log_id IS NULL AND target_user_id IS NULL AND match_count IS NOT NULL)
    OR (access_type IN ('search','inspect','detail','resource') AND action_log_id IS NOT NULL
      AND target_user_id IS NULL AND match_count IS NULL)
  );
