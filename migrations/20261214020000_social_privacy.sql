-- NULL (including a missing row) means the account has made no choice.
CREATE TABLE account_social_privacy (
  user_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  visits TINYINT(1) NULL,
  visits_changed_at DATETIME(6) NULL,
  presence TINYINT(1) NULL,
  presence_changed_at DATETIME(6) NULL,
  CONSTRAINT fk_social_privacy_account FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Public totals have no relationship to the readers who opt into sharing.
CREATE TABLE content_story_views (
  story_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  total BIGINT UNSIGNED NOT NULL,
  CONSTRAINT fk_story_views_story FOREIGN KEY (story_id) REFERENCES content_stories (id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Never import pre-consent visits from content_story_visits.
CREATE TABLE content_story_readers (
  story_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  last_viewed_at DATETIME(6) NOT NULL,
  PRIMARY KEY (story_id, user_id),
  KEY reader_latest (story_id, last_viewed_at, user_id),
  KEY reader_withdrawal (user_id, story_id),
  CONSTRAINT fk_story_readers_story FOREIGN KEY (story_id) REFERENCES content_stories (id) ON DELETE CASCADE,
  CONSTRAINT fk_story_readers_account FOREIGN KEY (user_id) REFERENCES account_social_privacy (user_id) ON DELETE CASCADE
) ENGINE=InnoDB;
