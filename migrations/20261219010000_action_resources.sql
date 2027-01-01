ALTER TABLE action_logs
  ADD COLUMN resource_type VARCHAR(32) NULL,
  ADD COLUMN resource_id BIGINT UNSIGNED NULL,
  ADD CONSTRAINT action_resource CHECK (
    (resource_type IS NULL AND resource_id IS NULL)
    OR (resource_type IS NOT NULL AND resource_id IS NOT NULL AND resource_id > 0
        AND status = 'succeeded' AND resource_type IN ('policy_decision', 'content_version'))
  );
