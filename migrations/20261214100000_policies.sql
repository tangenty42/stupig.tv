CREATE TABLE policies (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  policy_key VARCHAR(48) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
  kind ENUM('agreement','notice','document','sharing') NOT NULL,
  sort_order INT UNSIGNED NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

INSERT INTO policies(policy_key,kind,sort_order) VALUES
  ('terms','agreement',10),('privacy','notice',20),('cookies','document',30),
  ('story_visits','sharing',50),('presence','sharing',60);

CREATE TABLE policy_versions (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  policy_id BIGINT UNSIGNED NOT NULL,
  version INT UNSIGNED NULL,
  confirmation_epoch INT UNSIGNED NULL,
  base_version_id BIGINT UNSIGNED NULL,
  restored_from BIGINT UNSIGNED NULL,
  draft_revision INT UNSIGNED NOT NULL,
  draft_slot TINYINT GENERATED ALWAYS AS (IF(version IS NULL,1,NULL)) STORED,
  title VARCHAR(120) NOT NULL,
  summary TEXT NOT NULL,
  source MEDIUMTEXT NOT NULL,
  change_summary TEXT NOT NULL,
  scope JSON NOT NULL,
  answer_options JSON NOT NULL,
  format_version SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  body_tree JSON NULL,
  content_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  confirmation_reason TEXT NULL,
  updated_by BIGINT UNSIGNED NOT NULL,
  published_by BIGINT UNSIGNED NULL,
  published_at DATETIME(3) NULL,
  effective_at DATETIME(3) NULL,
  cancelled_by BIGINT UNSIGNED NULL,
  cancelled_at DATETIME(3) NULL,
  notified_at DATETIME(3) NULL,
  publish_id BINARY(16) NULL,
  publish_hash BINARY(32) NULL,
  UNIQUE KEY one_draft(policy_id,draft_slot),
  UNIQUE KEY numbered(policy_id,version),
  UNIQUE KEY version_owner(policy_id,id),
  UNIQUE KEY publication(published_by,publish_id),
  KEY effective(policy_id,effective_at,version),
  KEY notifications(notified_at,cancelled_at,effective_at),
  FOREIGN KEY (policy_id) REFERENCES policies(id),
  FOREIGN KEY (policy_id,base_version_id) REFERENCES policy_versions(policy_id,id),
  FOREIGN KEY (policy_id,restored_from) REFERENCES policy_versions(policy_id,id),
  CHECK ((version IS NULL AND published_at IS NULL AND effective_at IS NULL)
    OR (version IS NOT NULL AND published_at IS NOT NULL AND effective_at IS NOT NULL
      AND content_hash IS NOT NULL AND body_tree IS NOT NULL AND published_by IS NOT NULL)),
  CHECK (cancelled_at IS NULL OR (cancelled_by IS NOT NULL AND cancelled_at < effective_at))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE account_policy_decisions (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  policy_id BIGINT UNSIGNED NOT NULL,
  policy_version_id BIGINT UNSIGNED NOT NULL,
  decision ENUM('accepted','declined','acknowledged','withdrawn') NOT NULL,
  source ENUM('registration','prompt','settings') NOT NULL,
  decided_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  submission_id BINARY(16) NOT NULL,
  UNIQUE KEY user_submission(user_id,submission_id),
  KEY latest(user_id,policy_id,id),
  KEY statistics(policy_version_id,decision,user_id),
  FOREIGN KEY (policy_id,policy_version_id) REFERENCES policy_versions(policy_id,id)
) ENGINE=InnoDB;

-- A new submission that repeats an effective choice gets a receipt but no new decision.
CREATE TABLE account_policy_receipts (
  user_id BIGINT UNSIGNED NOT NULL,
  submission_id BINARY(16) NOT NULL,
  payload_hash BINARY(32) NOT NULL,
  decision_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (user_id,submission_id),
  FOREIGN KEY (decision_id) REFERENCES account_policy_decisions(id)
) ENGINE=InnoDB;

ALTER TABLE account_social_privacy
  ADD visits_epoch INT UNSIGNED NULL,
  ADD presence_epoch INT UNSIGNED NULL;
ALTER TABLE content_story_readers
  ADD visits_epoch INT UNSIGNED NULL,
  ADD KEY reader_epoch(visits_epoch,story_id,user_id);
