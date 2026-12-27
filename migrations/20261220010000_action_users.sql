-- Maintenance only. Preserve legacy event and audit rows until their own expiry.
ALTER TABLE action_logs
  ADD COLUMN actor_user_id BIGINT UNSIGNED NULL,
  ADD COLUMN result_user_id BIGINT UNSIGNED NULL,
  ADD KEY by_action_actor (actor_user_id,created_at,id),
  ADD KEY by_action_result (result_user_id,created_at,id),
  ADD CONSTRAINT action_actor_user CHECK (
    actor_user_id IS NULL OR (actor_user_id>0 AND (action='legal.respond'
      OR (action='sms.send' AND purpose IS NOT NULL AND purpose IN ('change_password','verify_old_phone','change_phone'))))
  ),
  ADD CONSTRAINT action_result_user CHECK (
    result_user_id IS NULL OR (result_user_id>0 AND status='succeeded'
      AND action IN ('auth.login.password','auth.login.phone','auth.register'))
  );

-- A linked decision is authoritative even for a replay. Never infer a login
-- from an identifier submitted by a client, a device or a phone alias.
UPDATE action_logs l JOIN account_policy_decisions d ON d.id=l.resource_id
SET l.actor_user_id=d.user_id
WHERE l.action='legal.respond' AND l.status='succeeded' AND l.resource_type='policy_decision';

ALTER TABLE account_policy_decisions ADD KEY by_user_decision (user_id,id);

ALTER TABLE action_access_audit
  DROP CHECK action_audit_resource_target,
  ADD COLUMN target_user_id BIGINT UNSIGNED NULL,
  ADD CONSTRAINT action_audit_target_kind CHECK (
    (access_type IN ('user_query','decision_query') AND action_log_id IS NULL
      AND target_user_id IS NOT NULL AND target_user_id>0 AND match_count IS NOT NULL)
    OR (access_type='search_query' AND action_log_id IS NULL AND target_user_id IS NULL AND match_count IS NOT NULL)
    OR (access_type IN ('search','inspect','detail','resource') AND action_log_id IS NOT NULL
      AND target_user_id IS NULL AND match_count IS NULL)
  );
