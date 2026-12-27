ALTER TABLE action_access_audit
  MODIFY COLUMN action_log_id BIGINT UNSIGNED NULL,
  ADD COLUMN match_count BIGINT UNSIGNED NULL,
  ADD CONSTRAINT action_audit_target CHECK (
    (access_type='search_query' AND action_log_id IS NULL AND match_count IS NOT NULL)
    OR (access_type IN ('search','inspect','detail') AND action_log_id IS NOT NULL AND match_count IS NULL)
  );
