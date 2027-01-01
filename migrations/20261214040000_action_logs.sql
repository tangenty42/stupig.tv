CREATE TABLE action_logs (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  request_id BINARY(16) NOT NULL UNIQUE,
  action VARCHAR(64) NOT NULL,
  purpose VARCHAR(32),
  identification VARCHAR(32) NOT NULL,
  policy_version VARCHAR(32) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  admitted TINYINT(1) NOT NULL,
  status VARCHAR(24) NOT NULL,
  result_code VARCHAR(48),
  denied_by VARCHAR(64),
  cooldown_until DATETIME(3),
  retry_at DATETIME(3),
  completed_at DATETIME(3),
  expires_at DATETIME(3) NOT NULL,
  CHECK ((admitted=0 AND status='rate_limited' AND denied_by IS NOT NULL AND retry_at IS NOT NULL AND cooldown_until IS NULL)
      OR (admitted=1 AND status IN ('pending','succeeded','failed','unknown') AND denied_by IS NULL AND retry_at IS NULL)),
  CHECK ((status='pending') = (completed_at IS NULL)),
  CHECK (expires_at > created_at AND (cooldown_until IS NULL OR expires_at >= cooldown_until)),
  KEY by_time (created_at,id),
  KEY by_action (action,created_at,id),
  KEY by_status (status,created_at,id),
  KEY by_expiry (expires_at,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE action_log_subjects (
  action_log_id BIGINT UNSIGNED NOT NULL,
  subject_type VARCHAR(32) NOT NULL,
  thirdsword_identity_id BINARY(16),
  thirdsword_app_id VARCHAR(128),
  key_version SMALLINT UNSIGNED,
  subject_hash BINARY(32),
  created_at DATETIME(3) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  PRIMARY KEY (action_log_id,subject_type),
  FOREIGN KEY (action_log_id) REFERENCES action_logs(id) ON DELETE CASCADE,
  CHECK ((subject_type='thirdsword_identity' AND thirdsword_app_id IS NOT NULL AND thirdsword_app_id<>''
      AND thirdsword_identity_id IS NOT NULL AND key_version IS NULL AND subject_hash IS NULL)
    OR (subject_type IN ('device','phone','actor_user','result_user') AND thirdsword_app_id IS NULL
      AND thirdsword_identity_id IS NULL AND key_version IS NOT NULL AND subject_hash IS NOT NULL)),
  KEY by_identity (thirdsword_app_id,thirdsword_identity_id,created_at,action_log_id),
  KEY by_digest (subject_type,key_version,subject_hash,created_at,action_log_id),
  KEY by_expiry (expires_at,action_log_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE auth_challenge_redemptions (
  nonce BINARY(16) PRIMARY KEY,
  expires_at DATETIME(3) NOT NULL,
  KEY by_expiry (expires_at)
) ENGINE=InnoDB;

CREATE TABLE action_access_audit (
  actor_user_id BIGINT UNSIGNED NOT NULL,
  action_log_id BIGINT UNSIGNED NOT NULL,
  access_type VARCHAR(24) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  KEY by_target (action_log_id,created_at),
  KEY by_expiry (expires_at)
) ENGINE=InnoDB;

ALTER TABLE user_login_sessions RENAME COLUMN identity_token TO device_id;
