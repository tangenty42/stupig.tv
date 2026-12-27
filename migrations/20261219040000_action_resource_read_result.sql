-- NULL denotes an older audit or a different access type. Each new read gets its own UUID.
ALTER TABLE action_access_audit
  ADD COLUMN resource_read_id BINARY(16) NULL,
  ADD COLUMN resource_result VARCHAR(16) NULL,
  ADD UNIQUE KEY by_resource_read (resource_read_id),
  ADD CONSTRAINT action_resource_read_result CHECK (
    (resource_read_id IS NULL AND resource_result IS NULL)
    OR (access_type='resource' AND resource_read_id IS NOT NULL AND resource_result IS NOT NULL
      AND resource_result IN ('pending','resolved','forbidden','missing','unsupported','failed'))
  );
