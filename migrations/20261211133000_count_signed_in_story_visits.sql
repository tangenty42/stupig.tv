ALTER TABLE content_story_visits
  ADD COLUMN visit_count BIGINT UNSIGNED NOT NULL DEFAULT 1,
  ADD UNIQUE KEY uq_content_story_visits_account (story_id, user_id),
  ALGORITHM=INPLACE,
  LOCK=NONE;
