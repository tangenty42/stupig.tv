-- Maintenance only. Keep writers stopped until the new check is enforced.
-- The resource ID, success and type checks remain active throughout.
ALTER TABLE action_logs ALTER CHECK action_resource_kind NOT ENFORCED;

UPDATE action_logs
SET action = CONCAT('legal.', SUBSTRING(action, 8))
WHERE action IN ('policy.publish','policy.cancel_schedule','policy.restore_draft','policy.respond');

ALTER TABLE action_logs
  DROP CHECK action_resource_kind,
  ADD CONSTRAINT action_resource_kind CHECK (
    action NOT IN ('policy.publish','policy.cancel_schedule','policy.restore_draft','policy.respond') AND (
      (resource_type='story_entry' AND resource_type IS NOT NULL AND resource_relation IS NOT NULL AND (
        (action='story.publish' AND resource_relation IN ('published','replayed') AND resource_version IS NOT NULL AND resource_version > 0)
        OR (resource_version IS NULL AND (
          (action='story.create_draft' AND resource_relation IN ('created','replayed'))
          OR (action='story.discard_draft' AND resource_relation IN ('discarded','replayed'))
          OR (action='story.delete' AND resource_relation='deleted')
        ))
      ))
      OR (resource_version IS NULL AND (
        (resource_type IS NULL AND resource_relation IS NULL)
        OR (resource_type IS NOT NULL AND resource_type<>'story_entry'
          AND action NOT IN ('story.create_draft','story.publish','story.discard_draft','story.delete')
          AND (resource_relation IS NULL OR
            (action='legal.respond' AND resource_type='policy_decision' AND resource_relation IN ('created','reused','replayed'))
            OR (action='legal.publish' AND resource_type='content_version' AND resource_relation IN ('created','replayed'))
            OR (action='legal.cancel_schedule' AND resource_type='content_version' AND resource_relation='target')
            OR (action='legal.restore_draft' AND resource_type='content_version' AND resource_relation='source')
          ))
      ))
    )
  );
