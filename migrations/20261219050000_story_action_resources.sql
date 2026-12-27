-- Story publications replace their predecessor. Keep only the entry and the
-- edition number confirmed by a successful publish, even after deletion.
ALTER TABLE action_logs
  DROP CHECK action_resource,
  DROP CHECK action_resource_relation,
  ADD COLUMN resource_version INT UNSIGNED NULL,
  ADD CONSTRAINT action_resource_link CHECK (
    (resource_type IS NULL AND resource_id IS NULL)
    OR (resource_type IS NOT NULL AND resource_id IS NOT NULL AND resource_id > 0
        AND status='succeeded' AND resource_type IN ('policy_decision', 'content_version', 'story_entry'))
  ),
  ADD CONSTRAINT action_resource_kind CHECK (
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
          (action='policy.respond' AND resource_type='policy_decision' AND resource_relation IN ('created','reused','replayed'))
          OR (action='policy.publish' AND resource_type='content_version' AND resource_relation IN ('created','replayed'))
          OR (action='policy.cancel_schedule' AND resource_type='content_version' AND resource_relation='target')
          OR (action='policy.restore_draft' AND resource_type='content_version' AND resource_relation='source')
        ))
    ))
  );
