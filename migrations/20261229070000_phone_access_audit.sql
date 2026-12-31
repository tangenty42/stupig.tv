-- Extend the audit kinds in place. A console card can also be the administrator's own.
ALTER TABLE action_access_audit
  DROP CHECK action_audit_lookup_kind,
  ADD CONSTRAINT action_audit_phone_lookup_kind CHECK (
    (access_type='session_query' AND action_log_id IS NULL AND match_count IS NULL
      AND target_user_id IS NOT NULL AND target_user_id>0 AND actor_user_id>0 AND target_user_id<>actor_user_id)
    OR (access_type='phone_view' AND action_log_id IS NULL AND match_count IS NULL
      AND target_user_id IS NOT NULL AND target_user_id>0 AND actor_user_id>0)
    OR (access_type='phone_filter' AND action_log_id IS NULL AND target_user_id IS NULL
      AND match_count IS NOT NULL AND actor_user_id>0)
    OR (access_type='user_query' AND action_log_id IS NULL
      AND target_user_id IS NOT NULL AND target_user_id>0 AND match_count IS NOT NULL)
    OR (access_type='search_query' AND action_log_id IS NULL AND target_user_id IS NULL AND match_count IS NOT NULL)
    OR (access_type IN ('search','inspect','resource') AND action_log_id IS NOT NULL
      AND target_user_id IS NULL AND match_count IS NULL)
  );
