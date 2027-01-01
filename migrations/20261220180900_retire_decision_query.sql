-- Retire only the separate account-wide decision lookup. Keep per-action reads.
DELETE FROM action_access_audit WHERE access_type='decision_query';

ALTER TABLE action_access_audit
  DROP CHECK action_audit_read_kind,
  ADD CONSTRAINT action_audit_lookup_kind CHECK (
    (access_type='session_query' AND action_log_id IS NULL AND match_count IS NULL
      AND target_user_id IS NOT NULL AND target_user_id>0 AND actor_user_id>0 AND target_user_id<>actor_user_id)
    OR (access_type='user_query' AND action_log_id IS NULL
      AND target_user_id IS NOT NULL AND target_user_id>0 AND match_count IS NOT NULL)
    OR (access_type='search_query' AND action_log_id IS NULL AND target_user_id IS NULL AND match_count IS NOT NULL)
    OR (access_type IN ('search','inspect','resource') AND action_log_id IS NOT NULL
      AND target_user_id IS NULL AND match_count IS NULL)
  ),
  -- Clearing the start field leaves only the effective upper bound. Legacy rows have neither.
  DROP CHECK audit_query_range,
  ADD CONSTRAINT audit_search_range CHECK (
    (query_from IS NULL AND query_to IS NULL)
    OR (access_type='search_query' AND query_to IS NOT NULL AND (query_from IS NULL OR query_from<query_to))
  );
