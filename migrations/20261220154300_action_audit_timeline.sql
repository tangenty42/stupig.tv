-- A single lookup may audit several rows in the same millisecond.
ALTER TABLE action_access_audit
  ADD COLUMN id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY FIRST,
  ADD KEY by_time (created_at, id);
