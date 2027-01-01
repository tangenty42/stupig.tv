-- One explicit, time-limited choice per login. No device UUID or raw signals.
CREATE TABLE IF NOT EXISTS device_observation_consents (
  request_id BINARY(16) NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  app_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  policy_version VARCHAR(48) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  purpose ENUM('login','register') NOT NULL,
  accepted_at DATETIME(3) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  withdrawn_at DATETIME(3) NULL,
  erased_at DATETIME(3) NULL,
  attempt_id BINARY(16) NULL,
  identity_id BINARY(16) NULL,
  match_kind ENUM('new','reused','ambiguous','insufficient') NULL,
  match_score TINYINT UNSIGNED NULL,
  PRIMARY KEY (request_id),
  UNIQUE KEY observation_attempt (app_id, attempt_id),
  KEY observation_account (user_id, app_id, expires_at),
  KEY observation_erasure (app_id, erased_at, withdrawn_at),
  KEY observation_expiry (expires_at)
) ENGINE=InnoDB;
