CREATE TABLE content_story_visits (
  story_id BIGINT UNSIGNED NOT NULL,
  visitor_key BINARY(32) NOT NULL,
  user_id BIGINT UNSIGNED NULL,
  last_viewed_at DATETIME(6) NOT NULL,
  PRIMARY KEY (story_id, visitor_key),
  KEY ix_content_story_visits_user (user_id),
  CONSTRAINT fk_content_story_visits_story FOREIGN KEY (story_id) REFERENCES content_stories (id) ON DELETE CASCADE,
  CONSTRAINT fk_content_story_visits_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB;
