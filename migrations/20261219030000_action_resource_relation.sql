-- Existing links predate the distinction between a new write and a receipt replay.
ALTER TABLE action_logs
  ADD COLUMN resource_relation VARCHAR(16) NULL,
  ADD CONSTRAINT action_resource_relation CHECK (
    resource_relation IS NULL OR (
      resource_type IS NOT NULL AND (
        (action='policy.respond' AND resource_type='policy_decision' AND resource_relation IN ('created','reused','replayed'))
        OR (action='policy.publish' AND resource_type='content_version' AND resource_relation IN ('created','replayed'))
        OR (action='policy.cancel_schedule' AND resource_type='content_version' AND resource_relation='target')
        OR (action='policy.restore_draft' AND resource_type='content_version' AND resource_relation='source')
      )
    )
  );
