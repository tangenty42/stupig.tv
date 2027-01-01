CREATE TABLE auth_device_windows (
  bucket BINARY(32) NOT NULL PRIMARY KEY,
  hits JSON NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  KEY ix_auth_device_windows_expiry (expires_at)
) ENGINE=InnoDB;

CREATE TABLE auth_device_uses (
  nonce BINARY(16) NOT NULL PRIMARY KEY,
  expires_at DATETIME(3) NOT NULL,
  sms_device BINARY(16) NULL,
  sms_key BINARY(32) NULL,
  KEY ix_auth_device_uses_expiry (expires_at),
  KEY ix_auth_device_sms (sms_device, expires_at)
) ENGINE=InnoDB;

ALTER TABLE otp_send_logs
  ADD COLUMN thirdsword_key BINARY(32) NULL,
  ADD KEY ix_otp_thirdsword (thirdsword_key, requested_at);
