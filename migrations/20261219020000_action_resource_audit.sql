ALTER TABLE action_access_audit
  DROP CHECK action_audit_target,
  ADD CONSTRAINT action_audit_resource_target CHECK (
    (access_type='search_query' AND action_log_id IS NULL AND match_count IS NOT NULL)
    OR (access_type IN ('search','inspect','detail','resource') AND action_log_id IS NOT NULL AND match_count IS NULL)
  );
