-- Maintenance only. Existing logs have no recorded management target.
ALTER TABLE action_logs
  ADD COLUMN target_user_id BIGINT UNSIGNED NULL,
  ADD KEY by_action_target (target_user_id,created_at,id),
  DROP CHECK action_actor_user,
  ADD CONSTRAINT action_user_roles CHECK (
    CASE WHEN action IN (
      'admin.reset_password','admin.change_phone','admin.update_birthday',
      'admin.upload_avatar','admin.delete_avatar','admin.force_logout_session',
      'admin.ban','admin.unban','admin.force_logout',
      'admin.set_verification','admin.remove_verification',
      'admin.grant_admin','admin.revoke_admin','admin.set_permissions'
    ) THEN
      actor_user_id IS NOT NULL AND actor_user_id>0
      AND target_user_id IS NOT NULL AND target_user_id>0
      AND identification='not_required' AND admitted=1 AND purpose IS NULL AND resource_type IS NULL
    ELSE
      target_user_id IS NULL AND (
        actor_user_id IS NULL OR (actor_user_id>0 AND (action='legal.respond'
          OR (action='sms.send' AND purpose IS NOT NULL AND purpose IN ('change_password','verify_old_phone','change_phone'))))
      )
    END IS TRUE
  );
