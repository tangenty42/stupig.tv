-- Maintenance only. Keep existing levels and unrelated grants unchanged.
UPDATE users
SET permissions = CAST(REPLACE(CAST(permissions AS CHAR CHARACTER SET utf8mb4), '"content_access"', '"story_access"') AS JSON)
WHERE JSON_CONTAINS(permissions, JSON_OBJECT('field', 'content_access'));
