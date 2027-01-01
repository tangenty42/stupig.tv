ALTER TABLE account_policy_decisions
  MODIFY COLUMN decision ENUM('accepted','declined','acknowledged','withdrawn','deferred') NOT NULL;
